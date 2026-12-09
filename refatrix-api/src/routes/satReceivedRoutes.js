// =====================================================================
// Refatrix ERP · satReceivedRoutes.js — 받은 CFDI(구매 인보이스) 조회 · SAT 자동 수집 관리 (2026-12-09 · 0373)
//   화면 권한 키 cfdi_received (사용자·권한 관리 › 재무 › 「받은 인보이스」) · 디렉터는 항상
//   e.firma 등록·삭제 · 수동 기간 요청 · 지금 실행 · 자동 켜기/끄기 = 디렉터만
// =====================================================================
import { query } from '../db.js';
import { authGuard, requirePageAny, requireDirector } from '../middleware/authGuard.js';
import { logEvent } from '../audit.js';
import { fielStatus, saveFiel, deleteFiel, createRequests, runCycle } from '../satDownload.js';
import { parseCfdiXml, buildCfdiPdf } from '../cfdiPdf.js';

const VIEW = requirePageAny(['cfdi_received']);
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const n2 = (v) => (v == null ? null : Math.round(Number(v) * 100) / 100);

function listWhere(q) {
  const w = [], a = [];
  const add = (sql, v) => { a.push(v); w.push(sql.replace('?', '$' + a.length)); };
  if (DATE_RE.test(String(q.from || ''))) add(`r.fecha >= ?::date`, q.from);
  if (DATE_RE.test(String(q.to || ''))) add(`r.fecha < (?::date + 1)`, q.to);
  if (q.tipo && /^[IEPTN]$/.test(q.tipo)) add(`r.tipo = ?`, q.tipo);
  if (q.status === 'vigente' || q.status === 'cancelado') add(`r.sat_status = ?`, q.status);
  if (q.issuer) add(`r.issuer_rfc = ?`, String(q.issuer).toUpperCase());
  if (q.q) {
    const s = '%' + String(q.q).trim().replace(/[%_]/g, '') + '%';
    a.push(s); const i = '$' + a.length;
    w.push(`(r.issuer_name ILIKE ${i} OR r.issuer_rfc ILIKE ${i} OR r.uuid ILIKE ${i} OR COALESCE(r.serie,'') || '-' || COALESCE(r.folio,'') ILIKE ${i} OR r.concept_summary ILIKE ${i})`);
  }
  return { where: w.length ? 'WHERE ' + w.join(' AND ') : '', args: a };
}

export default async function satReceivedRoutes(app) {
  app.get('/api/sat-received/meta', { preHandler: [authGuard, VIEW] }, async (req) => {
    const fiel = await fielStatus();
    const reqs = (await query(
      `SELECT id, request_type, origin, status, to_char(period_from,'YYYY-MM-DD') AS from_d, to_char(period_to,'YYYY-MM-DD') AS to_d,
              message, cfdi_count, imported, new_count, array_length(package_ids,1) AS pkgs,
              to_char(created_at AT TIME ZONE 'America/Mexico_City','YYYY-MM-DD HH24:MI') AS created,
              to_char(updated_at AT TIME ZONE 'America/Mexico_City','YYYY-MM-DD HH24:MI') AS updated
         FROM sat_dl_requests ORDER BY id DESC LIMIT 30`)).rows;
    const c = (await query(`SELECT COUNT(*)::int AS n, MAX(fecha) AS last_fecha, MAX(imported_at) AS last_import FROM cfdi_received`)).rows[0];
    const own = (await query(`SELECT issuer_rfc FROM cfdi_settings WHERE id=1`).catch(() => ({ rows: [] }))).rows[0];
    return { fiel, requests: reqs, total: c.n, last_fecha: c.last_fecha, last_import: c.last_import,
      is_director: req.ctx.perm.role === 'director', company_rfc: own ? own.issuer_rfc : null };
  });

  app.get('/api/sat-received/list', { preHandler: [authGuard, VIEW] }, async (req) => {
    const q = req.query || {};
    const { where, args } = listWhere(q);
    const limit = Math.min(Math.max(Number(q.limit) || 300, 1), 2000);
    const items = (await query(
      `SELECT r.id, r.uuid, r.issuer_rfc, r.issuer_name, r.tipo, r.serie, r.folio, to_char(r.fecha,'YYYY-MM-DD HH24:MI') AS fecha,
              r.moneda, r.tipo_cambio, r.subtotal, r.descuento, r.traslados, r.retenciones, r.total, r.metodo_pago, r.forma_pago, r.uso_cfdi,
              r.n_items, r.concept_summary, r.sat_status, to_char(r.cancelled_at,'YYYY-MM-DD') AS cancelled_at,
              to_char(r.imported_at AT TIME ZONE 'America/Mexico_City','YYYY-MM-DD') AS imported
         FROM cfdi_received r ${where} ORDER BY r.fecha DESC NULLS LAST, r.id DESC LIMIT ${limit}`, args)).rows;
    // 합계: MXN 환산(USD 등은 TipoCambio) · Egreso(NC)는 빼고 · 취소 제외
    const t = (await query(
      `SELECT COUNT(*)::int AS n,
              SUM(CASE WHEN r.sat_status='vigente' AND r.tipo='I' THEN r.subtotal * COALESCE(NULLIF(r.tipo_cambio,0),1) ELSE 0 END) AS sub_i,
              SUM(CASE WHEN r.sat_status='vigente' AND r.tipo='I' THEN r.traslados * COALESCE(NULLIF(r.tipo_cambio,0),1) ELSE 0 END) AS iva_i,
              SUM(CASE WHEN r.sat_status='vigente' AND r.tipo='I' THEN r.total * COALESCE(NULLIF(r.tipo_cambio,0),1) ELSE 0 END) AS tot_i,
              SUM(CASE WHEN r.sat_status='vigente' AND r.tipo='E' THEN r.total * COALESCE(NULLIF(r.tipo_cambio,0),1) ELSE 0 END) AS tot_e,
              SUM(CASE WHEN r.sat_status='cancelado' THEN 1 ELSE 0 END)::int AS n_cancel
         FROM cfdi_received r ${where}`, args)).rows[0];
    return {
      items: items.map((x) => ({ ...x, subtotal: n2(x.subtotal), descuento: n2(x.descuento), traslados: n2(x.traslados), retenciones: n2(x.retenciones), total: n2(x.total), tipo_cambio: x.tipo_cambio == null ? null : Number(x.tipo_cambio) })),
      totals: { n: t.n, subtotal_i: n2(t.sub_i) || 0, iva_i: n2(t.iva_i) || 0, total_i: n2(t.tot_i) || 0, total_e: n2(t.tot_e) || 0, n_cancel: t.n_cancel || 0 },
      truncated: t.n > items.length,
    };
  });

  app.get('/api/sat-received/suppliers', { preHandler: [authGuard, VIEW] }, async (req) => {
    const { where, args } = listWhere({ ...(req.query || {}), issuer: null });
    const rows = (await query(
      `SELECT r.issuer_rfc, MAX(r.issuer_name) AS issuer_name, COUNT(*)::int AS n,
              SUM(CASE WHEN r.sat_status='vigente' AND r.tipo='I' THEN r.total * COALESCE(NULLIF(r.tipo_cambio,0),1) ELSE 0 END) AS total_i
         FROM cfdi_received r ${where} GROUP BY r.issuer_rfc ORDER BY total_i DESC NULLS LAST LIMIT 300`, args)).rows;
    return { items: rows.map((x) => ({ ...x, total_i: n2(x.total_i) || 0 })) };
  });

  app.get('/api/sat-received/:id/xml', { preHandler: [authGuard, VIEW] }, async (req, reply) => {
    const r = (await query(`SELECT uuid, issuer_rfc, serie, folio, xml FROM cfdi_received WHERE id=$1`, [Number(req.params.id)])).rows[0];
    if (!r || !r.xml) return reply.code(404).send({ error: 'not_found' });
    const name = `${r.issuer_rfc}_${[r.serie, r.folio].filter(Boolean).join('-') || r.uuid}.xml`.replace(/[^A-Za-z0-9._-]/g, '_');
    return { ok: true, file_name: name, data: 'data:application/xml;base64,' + Buffer.from(r.xml, 'utf8').toString('base64') };
  });

  app.get('/api/sat-received/:id/pdf', { preHandler: [authGuard, VIEW] }, async (req, reply) => {
    const r = (await query(`SELECT uuid, issuer_rfc, serie, folio, xml FROM cfdi_received WHERE id=$1`, [Number(req.params.id)])).rows[0];
    if (!r || !r.xml) return reply.code(404).send({ error: 'not_found' });
    const cfdi = parseCfdiXml(r.xml);
    if (!cfdi || !cfdi.tfd.uuid) return reply.code(409).send({ error: 'bad_xml', note: 'XML 을 읽지 못했습니다' });
    const buf = await buildCfdiPdf({ cfdi, erp: { generic: true, items: {} }, settings: {} });
    const name = `${r.issuer_rfc}_${[r.serie, r.folio].filter(Boolean).join('-') || r.uuid}.pdf`.replace(/[^A-Za-z0-9._-]/g, '_');
    return { ok: true, file_name: name, data: 'data:application/pdf;base64,' + buf.toString('base64') };
  });

  // ── 디렉터: e.firma · 수집 ────────────────────────────────────────────
  app.post('/api/sat-received/fiel', { preHandler: [authGuard, requireDirector], bodyLimit: 2 * 1024 * 1024 }, async (req, reply) => {
    const b = req.body || {};
    const own = (await query(`SELECT issuer_rfc FROM cfdi_settings WHERE id=1`).catch(() => ({ rows: [] }))).rows[0];
    const r = await saveFiel({ cerB64: b.cer_b64, keyB64: b.key_b64, password: b.password }, { userId: req.ctx.perm.userId }, { expectRfc: own && own.issuer_rfc ? own.issuer_rfc : null });
    if (r.error) return reply.code(400).send(r);
    await logEvent({ userId: req.ctx.perm.userId, action: 'update', target: 'sat_fiel', detail: { rfc: r.rfc, valid_to: r.valid_to } });
    return { ok: true, fiel: await fielStatus() };
  });
  app.delete('/api/sat-received/fiel', { preHandler: [authGuard, requireDirector] }, async (req) => {
    await deleteFiel();
    await logEvent({ userId: req.ctx.perm.userId, action: 'delete', target: 'sat_fiel', detail: {} });
    return { ok: true, fiel: await fielStatus() };
  });
  app.put('/api/sat-received/settings', { preHandler: [authGuard, requireDirector] }, async (req) => {
    const on = !!(req.body && req.body.auto_enabled);
    await query(`UPDATE sat_fiel SET auto_enabled=$1 WHERE id=1`, [on]);
    return { ok: true, fiel: await fielStatus() };
  });
  app.post('/api/sat-received/requests', { preHandler: [authGuard, requireDirector] }, async (req, reply) => {
    const b = req.body || {};
    const r = await createRequests({ from: b.from, to: b.to, requestType: b.type === 'metadata' ? 'metadata' : 'xml', origin: 'manual' }, { userId: req.ctx.perm.userId });
    if (r.error) return reply.code(400).send(r);
    await logEvent({ userId: req.ctx.perm.userId, action: 'create', target: 'sat_dl_requests', detail: { from: b.from, to: b.to, n: r.chunks } });
    runCycle({ auto: false }).catch(() => {});   // 바로 SAT 에 요청(결과는 몇 분~몇 시간 뒤)
    return r;
  });
  app.post('/api/sat-received/run', { preHandler: [authGuard, requireDirector] }, async (req, reply) => {
    const r = await runCycle({ auto: true });
    if (r.error) return reply.code(409).send(r);
    return r;
  });
}
