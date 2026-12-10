// =====================================================================
// Refatrix ERP · satReceivedRoutes.js — 받은 CFDI(구매 인보이스) 조회 · SAT 자동 수집 관리 (2026-12-09 · 0373)
//   화면 권한 키 cfdi_received (사용자·권한 관리 › 인보이스 (SAT) › 「인보이스 내역 (SAT)」(예전 이름 받은 인보이스」) · 디렉터는 항상
//   e.firma 등록·삭제 · 수동 기간 요청 · 지금 실행 · 자동 켜기/끄기 = 디렉터만
// =====================================================================
import { query } from '../db.js';
import { pageAllowed } from '../permissions.js';
import { authGuard, requirePageAny, requireDirector } from '../middleware/authGuard.js';
import { logEvent } from '../audit.js';
import { fielStatus, saveFiel, deleteFiel, createRequests, runCycle, resolveUnmatched, unmatchedOptions, unlinkIssued, ensureUnmatched, rematchOpen } from '../satDownload.js';
import { parseCfdiXml, buildCfdiPdf } from '../cfdiPdf.js';
import { getFile } from '../cfdiService.js';

const VIEW = requirePageAny(['cfdi_received']);
// 발행분 연결·연결 취소·무시 — 디렉터 또는 「인보이스 내역 (SAT)」 수정 권한 (2026-12-10 사용자별)
const canLink = (req) => {
  const p = req.ctx.perm;
  if (p.role === 'director') return true;
  return pageAllowed(p, 'cfdi_received', req.ctx.isRegistered) && ((p.pageAccess && p.pageAccess.cfdi_received) || 'edit') === 'edit';
};
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const n2 = (v) => (v == null ? null : Math.round(Number(v) * 100) / 100);

// dir=issued → 발행한 인보이스(상대방 = 수신자/고객) · 그 밖 → 받은 인보이스(상대방 = 발행자/공급업체)
const isIssued = (q) => String((q && q.dir) || '') === 'issued';
const party = (q) => isIssued(q) ? { rfc: 'r.receiver_rfc', name: 'r.receiver_name' } : { rfc: 'r.issuer_rfc', name: 'r.issuer_name' };
function listWhere(q) {
  const w = [], a = [];
  const add = (sql, v) => { a.push(v); w.push(sql.replace('?', '$' + a.length)); };
  const P = party(q);
  add(`r.direction = ?`, isIssued(q) ? 'issued' : 'received');
  if (DATE_RE.test(String(q.from || ''))) add(`r.fecha >= ?::date`, q.from);
  if (DATE_RE.test(String(q.to || ''))) add(`r.fecha < (?::date + 1)`, q.to);
  if (q.tipo && /^[IEPTN]$/.test(q.tipo)) add(`r.tipo = ?`, q.tipo);
  if (q.status === 'vigente' || q.status === 'cancelado') add(`r.sat_status = ?`, q.status);
  if (q.issuer) add(`${P.rfc} = ?`, String(q.issuer).toUpperCase());
  if (isIssued(q) && q.link === 'linked') w.push(`EXISTS (SELECT 1 FROM cfdi_documents d WHERE upper(d.uuid)=r.uuid)`);
  if (isIssued(q) && q.link === 'unmatched') w.push(`EXISTS (SELECT 1 FROM cfdi_issued_unmatched u WHERE u.uuid=r.uuid AND u.resolved_invoice_id IS NULL AND NOT u.ignored)`);
  if (q.q) {
    const s = '%' + String(q.q).trim().replace(/[%_]/g, '') + '%';
    a.push(s); const i = '$' + a.length;
    w.push(`(${P.name} ILIKE ${i} OR ${P.rfc} ILIKE ${i} OR r.uuid ILIKE ${i} OR COALESCE(r.serie,'') || '-' || COALESCE(r.folio,'') ILIKE ${i} OR r.concept_summary ILIKE ${i})`);
  }
  return { where: w.length ? 'WHERE ' + w.join(' AND ') : '', args: a };
}

export default async function satReceivedRoutes(app) {
  app.get('/api/sat-received/meta', { preHandler: [authGuard, VIEW] }, async (req) => {
    const fiel = await fielStatus();
    const reqs = (await query(
      `SELECT id, request_type, download_type, origin, status, to_char(period_from,'YYYY-MM-DD') AS from_d, to_char(period_to,'YYYY-MM-DD') AS to_d,
              message, cfdi_count, imported, new_count, array_length(package_ids,1) AS pkgs,
              to_char(created_at AT TIME ZONE 'America/Mexico_City','YYYY-MM-DD HH24:MI') AS created,
              to_char(updated_at AT TIME ZONE 'America/Mexico_City','YYYY-MM-DD HH24:MI') AS updated
         FROM sat_dl_requests ORDER BY id DESC LIMIT 30`)).rows;
    const un = (await query(`SELECT COUNT(*)::int AS n FROM cfdi_issued_unmatched WHERE resolved_invoice_id IS NULL AND NOT ignored`)).rows[0];
    const linked = (await query(`SELECT COUNT(*)::int AS n FROM cfdi_documents WHERE source='sat'`)).rows[0];
    const c = (await query(`SELECT COUNT(*)::int AS n, MAX(fecha) AS last_fecha, MAX(imported_at) AS last_import FROM cfdi_received WHERE direction='received'`)).rows[0];
    const ci = (await query(`SELECT COUNT(*)::int AS n, MAX(fecha) AS last_fecha FROM cfdi_received WHERE direction='issued'`)).rows[0];
    const own = (await query(`SELECT issuer_rfc FROM cfdi_settings WHERE id=1`).catch(() => ({ rows: [] }))).rows[0];
    return { fiel, requests: reqs, total: c.n, issued_total: ci.n, issued_last_fecha: ci.last_fecha, issued_unmatched: un.n, issued_linked: linked.n, can_link: canLink(req), last_fecha: c.last_fecha, last_import: c.last_import,
      is_director: req.ctx.perm.role === 'director', company_rfc: own ? own.issuer_rfc : null };
  });

  app.get('/api/sat-received/list', { preHandler: [authGuard, VIEW] }, async (req) => {
    const q = req.query || {};
    const { where, args } = listWhere(q);
    const limit = Math.min(Math.max(Number(q.limit) || 300, 1), 2000);
    const items = (await query(
      `SELECT r.id, r.uuid, r.issuer_rfc, r.issuer_name, r.receiver_rfc, r.receiver_name, r.direction, r.tipo, r.serie, r.folio, to_char(r.fecha,'YYYY-MM-DD HH24:MI') AS fecha,
              r.moneda, r.tipo_cambio, r.subtotal, r.descuento, r.traslados, r.retenciones, r.total, r.metodo_pago, r.forma_pago, r.uso_cfdi,
              r.n_items, r.concept_summary, r.sat_status, to_char(r.cancelled_at,'YYYY-MM-DD') AS cancelled_at,
              to_char(r.imported_at AT TIME ZONE 'America/Mexico_City','YYYY-MM-DD') AS imported,
              lk.invoice_id, lk.doc_source, lk.sat_no AS invoice_sat_no, lk.quote_no, lk.n_invoices, lk.total_mismatch,
              (SELECT u.id FROM cfdi_issued_unmatched u WHERE u.uuid=r.uuid AND u.resolved_invoice_id IS NULL AND NOT u.ignored) AS unmatched_id
         FROM cfdi_received r
         LEFT JOIN LATERAL (SELECT d.sales_invoice_id AS invoice_id, d.source AS doc_source, s.sat_no,
                                   COALESCE(d.quote_no, (SELECT quote_no FROM quotes qq WHERE qq.invoice_id=d.sales_invoice_id AND qq.deleted_at IS NULL ORDER BY qq.id DESC LIMIT 1)) AS quote_no,
                                   (SELECT COUNT(*)::int FROM cfdi_doc_invoices x WHERE x.cfdi_id=d.id) AS n_invoices, d.total_mismatch
                              FROM cfdi_documents d LEFT JOIN sales_invoices s ON s.id=d.sales_invoice_id
                             WHERE r.direction='issued' AND upper(d.uuid)=r.uuid ORDER BY d.id DESC LIMIT 1) lk ON TRUE
         ${where} ORDER BY r.fecha DESC NULLS LAST, r.id DESC LIMIT ${limit}`, args)).rows;
    // 합계: MXN 환산(USD 등은 TipoCambio) · Egreso(NC)는 빼고 · 취소 제외
    const t = (await query(
      `SELECT COUNT(*)::int AS n,
              SUM(CASE WHEN r.sat_status='vigente' AND r.tipo='I' THEN r.subtotal * COALESCE(NULLIF(r.tipo_cambio,0),1) ELSE 0 END) AS sub_i,
              SUM(CASE WHEN r.sat_status='vigente' AND r.tipo='I' THEN r.traslados * COALESCE(NULLIF(r.tipo_cambio,0),1) ELSE 0 END) AS iva_i,
              SUM(CASE WHEN r.sat_status='vigente' AND r.tipo='I' THEN r.total * COALESCE(NULLIF(r.tipo_cambio,0),1) ELSE 0 END) AS tot_i,
              SUM(CASE WHEN r.sat_status='vigente' AND r.tipo='E' THEN r.total * COALESCE(NULLIF(r.tipo_cambio,0),1) ELSE 0 END) AS tot_e,
              SUM(CASE WHEN r.sat_status='cancelado' THEN 1 ELSE 0 END)::int AS n_cancel,
              SUM(CASE WHEN r.direction='issued' AND EXISTS (SELECT 1 FROM cfdi_issued_unmatched u WHERE u.uuid=r.uuid AND u.resolved_invoice_id IS NULL AND NOT u.ignored) THEN 1 ELSE 0 END)::int AS n_unmatched
         FROM cfdi_received r ${where}`, args)).rows[0];
    return {
      items: items.map((x) => ({ ...x, invoice_id: x.invoice_id == null ? null : Number(x.invoice_id), unmatched_id: x.unmatched_id == null ? null : Number(x.unmatched_id), subtotal: n2(x.subtotal), descuento: n2(x.descuento), traslados: n2(x.traslados), retenciones: n2(x.retenciones), total: n2(x.total), tipo_cambio: x.tipo_cambio == null ? null : Number(x.tipo_cambio) })),
      totals: { n: t.n, subtotal_i: n2(t.sub_i) || 0, iva_i: n2(t.iva_i) || 0, total_i: n2(t.tot_i) || 0, total_e: n2(t.tot_e) || 0, n_cancel: t.n_cancel || 0, n_unmatched: t.n_unmatched || 0 },
      truncated: t.n > items.length,
    };
  });

  app.get('/api/sat-received/suppliers', { preHandler: [authGuard, VIEW] }, async (req) => {
    const q = req.query || {};
    const { where, args } = listWhere({ ...q, issuer: null });
    const P = party(q);
    const rows = (await query(
      `SELECT ${P.rfc} AS issuer_rfc, MAX(${P.name}) AS issuer_name, COUNT(*)::int AS n,
              SUM(CASE WHEN r.sat_status='vigente' AND r.tipo='I' THEN r.total * COALESCE(NULLIF(r.tipo_cambio,0),1) ELSE 0 END) AS total_i
         FROM cfdi_received r ${where} GROUP BY ${P.rfc} ORDER BY total_i DESC NULLS LAST LIMIT 300`, args)).rows;
    return { items: rows.map((x) => ({ ...x, total_i: n2(x.total_i) || 0 })) };
  });

  app.get('/api/sat-received/:id/xml', { preHandler: [authGuard, VIEW] }, async (req, reply) => {
    const r = (await query(`SELECT uuid, issuer_rfc, receiver_rfc, direction, serie, folio, xml FROM cfdi_received WHERE id=$1`, [Number(req.params.id)])).rows[0];
    if (!r || !r.xml) return reply.code(404).send({ error: 'not_found' });
    const name = `${r.direction === 'issued' ? r.receiver_rfc : r.issuer_rfc}_${[r.serie, r.folio].filter(Boolean).join('-') || r.uuid}.xml`.replace(/[^A-Za-z0-9._-]/g, '_');
    return { ok: true, file_name: name, data: 'data:application/xml;base64,' + Buffer.from(r.xml, 'utf8').toString('base64') };
  });

  app.get('/api/sat-received/:id/pdf', { preHandler: [authGuard, VIEW] }, async (req, reply) => {
    const r = (await query(`SELECT uuid, issuer_rfc, receiver_rfc, direction, serie, folio, xml FROM cfdi_received WHERE id=$1`, [Number(req.params.id)])).rows[0];
    if (!r || !r.xml) return reply.code(404).send({ error: 'not_found' });
    if (r.direction === 'issued') {
      // 매출에 연결된 발행분은 ERP 양식(인보이스 출력과 같은 PDF)
      const d = (await query(`SELECT id FROM cfdi_documents WHERE upper(uuid)=$1 AND kind='I' ORDER BY id DESC LIMIT 1`, [r.uuid])).rows[0];
      if (d) { const g = await getFile(Number(d.id), 'pdf').catch(() => null); if (g && g.data) return { ok: true, file_name: g.file_name, data: g.data, erp: true }; }
    }
    const cfdi = parseCfdiXml(r.xml);
    if (!cfdi || !cfdi.tfd.uuid) return reply.code(409).send({ error: 'bad_xml', note: 'XML 을 읽지 못했습니다' });
    const buf = await buildCfdiPdf({ cfdi, erp: { generic: true, items: {} }, settings: {} });
    const name = `${r.direction === 'issued' ? r.receiver_rfc : r.issuer_rfc}_${[r.serie, r.folio].filter(Boolean).join('-') || r.uuid}.pdf`.replace(/[^A-Za-z0-9._-]/g, '_');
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
    const b = req.body || {};
    if (b.auto_enabled !== undefined) await query(`UPDATE sat_fiel SET auto_enabled=$1 WHERE id=1`, [!!b.auto_enabled]);
    if (b.issued_enabled !== undefined) await query(`UPDATE sat_fiel SET issued_enabled=$1 WHERE id=1`, [!!b.issued_enabled]);
    return { ok: true, fiel: await fielStatus() };
  });
  app.post('/api/sat-received/requests', { preHandler: [authGuard, requireDirector] }, async (req, reply) => {
    const b = req.body || {};
    const r = await createRequests({ from: b.from, to: b.to, requestType: b.type === 'metadata' ? 'metadata' : 'xml', origin: 'manual', downloadType: b.download_type === 'issued' ? 'issued' : 'received' }, { userId: req.ctx.perm.userId });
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

  // ── 발행분(다른 프로그램) 미연결 ─────────────────────────────────────
  app.get('/api/sat-received/unmatched', { preHandler: [authGuard, VIEW] }, async (req) => {
    const all = req.query && req.query.all === '1';
    const rows = (await query(
      `SELECT u.id, u.uuid, u.receiver_rfc, u.receiver_name, u.serie, u.folio, to_char(u.fecha,'YYYY-MM-DD') AS fecha, u.total, u.moneda, u.metodo_pago,
              u.reason, u.candidates, u.resolved_invoice_id, u.ignored, to_char(u.created_at AT TIME ZONE 'America/Mexico_City','YYYY-MM-DD') AS created
         FROM cfdi_issued_unmatched u ${all ? '' : 'WHERE u.resolved_invoice_id IS NULL AND NOT u.ignored'}
        ORDER BY u.fecha DESC NULLS LAST, u.id DESC LIMIT 500`)).rows;
    const ids = [...new Set(rows.flatMap((r) => (r.candidates || []).map(Number)))];
    const cand = {};
    if (ids.length) {
      for (const x of (await query(
        `SELECT s.id, s.sat_no, to_char(s.inv_date,'YYYY-MM-DD') AS inv_date, s.total_mxn, c.code, c.name,
                (SELECT quote_no FROM quotes WHERE invoice_id=s.id AND deleted_at IS NULL ORDER BY id DESC LIMIT 1) AS quote_no
           FROM sales_invoices s LEFT JOIN customers c ON c.id=s.customer_id WHERE s.id = ANY($1::bigint[])`, [ids])).rows) cand[x.id] = { ...x, id: Number(x.id), total_mxn: n2(x.total_mxn) };
    }
    return { items: rows.map((r) => ({ ...r, total: n2(r.total), candidates: (r.candidates || []).map((i) => cand[Number(i)]).filter(Boolean) })), can_link: canLink(req) };
  });
  app.post('/api/sat-received/unmatched/:id/link', { preHandler: [authGuard, VIEW] }, async (req, reply) => {
    if (!canLink(req)) return reply.code(403).send({ error: 'forbidden', note: '연결 권한이 없습니다' });
    const b = req.body || {};
    const ids = (Array.isArray(b.invoice_ids) ? b.invoice_ids : [b.invoice_id]).map(Number).filter((x) => x > 0);
    if (!ids.length) return reply.code(400).send({ error: 'invoice_required', note: '매출을 고르세요' });
    const force = !!b.force;
    const r = await resolveUnmatched(Number(req.params.id), ids, { userId: req.ctx.perm.userId }, { force });
    if (r.error) return reply.code(r.error === 'not_found' ? 404 : 409).send(r);
    await logEvent({ userId: req.ctx.perm.userId, action: 'update', target: `cfdi_issued_unmatched:${req.params.id}`, detail: { invoice_ids: ids, cfdi_id: r.cfdi_id, force } });
    return { ...r, invoice_id: ids[0] };
  });
  app.get('/api/sat-received/unmatched/:id/options', { preHandler: [authGuard, VIEW] }, async (req, reply) => {
    const r = await unmatchedOptions(Number(req.params.id), (req.query && req.query.q) || '');
    if (r.error) return reply.code(404).send(r);
    return { ...r, can_link: canLink(req) };
  });
  // UUID 로 인보이스 PDF — 매출에 연결된 발행분은 ERP 양식, 아니면 XML 로 만든 일반 양식
  app.get('/api/sat-received/by-uuid/:uuid/pdf', { preHandler: [authGuard, VIEW] }, async (req, reply) => {
    const uuid = String(req.params.uuid || '').toUpperCase();
    const d = (await query(`SELECT id FROM cfdi_documents WHERE upper(uuid)=$1 AND kind='I' ORDER BY id DESC LIMIT 1`, [uuid])).rows[0];
    if (d) { const g = await getFile(Number(d.id), 'pdf').catch(() => null); if (g && g.data) return { ok: true, file_name: g.file_name, data: g.data, erp: true }; }
    const r = (await query(`SELECT xml, receiver_rfc, serie, folio FROM cfdi_received WHERE uuid=$1 UNION ALL SELECT xml, receiver_rfc, serie, folio FROM cfdi_issued_unmatched WHERE uuid=$1 LIMIT 1`, [uuid])).rows[0];
    if (!r || !r.xml) return reply.code(404).send({ error: 'not_found', note: '인보이스를 찾지 못했습니다' });
    const cfdi = parseCfdiXml(r.xml);
    if (!cfdi || !cfdi.tfd.uuid) return reply.code(409).send({ error: 'bad_xml' });
    const buf = await buildCfdiPdf({ cfdi, erp: { generic: true, items: {} }, settings: {} });
    return { ok: true, file_name: `${r.receiver_rfc}_${[r.serie, r.folio].filter(Boolean).join('-') || uuid}.pdf`.replace(/[^A-Za-z0-9._-]/g, '_'), data: 'data:application/pdf;base64,' + buf.toString('base64') };
  });
  // ── 발행분 연결 탭: 발행한 Ingreso 전체 + 연결 상태 (2026-12-09) ─────────────────
  //   status = all | linked | unmatched | ignored · q = 고객·RFC·Serie-Folio·UUID·견적번호 · from/to
  app.get('/api/sat-received/issued-links', { preHandler: [authGuard, VIEW] }, async (req) => {
    const q = req.query || {};
    const w = [`r.direction='issued'`, `r.tipo='I'`], a = [];
    const add = (sql, v) => { a.push(v); w.push(sql.replace('?', '$' + a.length)); };
    if (DATE_RE.test(String(q.from || ''))) add(`r.fecha >= ?::date`, q.from);
    if (DATE_RE.test(String(q.to || ''))) add(`r.fecha < (?::date + 1)`, q.to);
    if (q.q) {
      a.push('%' + String(q.q).trim().replace(/[%_]/g, '') + '%'); const i = '$' + a.length;
      w.push(`(r.receiver_name ILIKE ${i} OR r.receiver_rfc ILIKE ${i} OR r.uuid ILIKE ${i} OR COALESCE(r.serie,'') || '-' || COALESCE(r.folio,'') ILIKE ${i} OR COALESCE(r.folio,'') ILIKE ${i} OR COALESCE(lk.quote_no,'') ILIKE ${i})`);
    }
    const STATUS_SQL = `CASE WHEN lk.cfdi_id IS NOT NULL THEN 'linked' WHEN u.ignored THEN 'ignored' ELSE 'unmatched' END`;
    const base = `FROM cfdi_received r
         LEFT JOIN LATERAL (SELECT d.id AS cfdi_id, d.source, d.sales_invoice_id, d.total_mismatch, d.status AS doc_status,
                                   COALESCE(d.quote_no, (SELECT quote_no FROM quotes qq WHERE qq.invoice_id=d.sales_invoice_id AND qq.deleted_at IS NULL ORDER BY qq.id DESC LIMIT 1)) AS quote_no,
                                   GREATEST((SELECT COUNT(*)::int FROM cfdi_doc_invoices x WHERE x.cfdi_id=d.id), 1) AS n_invoices,
                                   COALESCE((SELECT SUM(s.total_mxn) FROM cfdi_doc_invoices x JOIN sales_invoices s ON s.id=x.sales_invoice_id WHERE x.cfdi_id=d.id),
                                            (SELECT s.total_mxn FROM sales_invoices s WHERE s.id=d.sales_invoice_id)) AS erp_total
                              FROM cfdi_documents d WHERE upper(d.uuid)=r.uuid AND d.kind='I' ORDER BY d.id DESC LIMIT 1) lk ON TRUE
         LEFT JOIN cfdi_issued_unmatched u ON u.uuid=r.uuid
        WHERE ${w.join(' AND ')}`;
    const counts = (await query(`SELECT ${STATUS_SQL} AS st, COUNT(*)::int AS n ${base} GROUP BY 1`, a)).rows;
    const cnt = { all: 0, linked: 0, unmatched: 0, ignored: 0 };
    for (const c of counts) { cnt[c.st] = c.n; cnt.all += c.n; }
    const st = ['linked', 'unmatched', 'ignored'].includes(q.status) ? q.status : null;
    const rows = (await query(
      `SELECT r.id, r.uuid, r.serie, r.folio, to_char(r.fecha,'YYYY-MM-DD') AS fecha, r.receiver_rfc, r.receiver_name, r.total, r.moneda, r.metodo_pago, r.sat_status,
              ${STATUS_SQL} AS link_status, lk.cfdi_id, lk.source AS doc_source, lk.sales_invoice_id AS invoice_id, lk.quote_no, lk.n_invoices, lk.total_mismatch, lk.erp_total,
              u.id AS unmatched_id, u.candidates, u.no_auto
         ${base} ${st ? `AND ${STATUS_SQL} = '${st}'` : ''}
        ORDER BY r.fecha DESC NULLS LAST, r.id DESC LIMIT 500`, a)).rows;
    const ids = [...new Set(rows.filter((r) => r.link_status === 'unmatched').flatMap((r) => (r.candidates || []).map(Number)))];
    const cand = {};
    if (ids.length) {
      for (const x of (await query(
        `SELECT s.id, s.sat_no, s.folio_no, to_char(s.inv_date,'YYYY-MM-DD') AS inv_date, s.total_mxn, c.code, c.name,
                (SELECT quote_no FROM quotes WHERE invoice_id=s.id AND deleted_at IS NULL ORDER BY id DESC LIMIT 1) AS quote_no
           FROM sales_invoices s LEFT JOIN customers c ON c.id=s.customer_id
          WHERE s.id = ANY($1::bigint[]) AND s.deleted_at IS NULL
            AND NOT EXISTS (SELECT 1 FROM cfdi_documents d WHERE d.kind='I' AND d.status IN ('pending','stamped','cancel_requested') AND d.env <> 'test'
                              AND (d.sales_invoice_id=s.id OR EXISTS (SELECT 1 FROM cfdi_doc_invoices x WHERE x.cfdi_id=d.id AND x.sales_invoice_id=s.id)))`, [ids])).rows) cand[x.id] = { ...x, id: Number(x.id), total_mxn: n2(x.total_mxn) };
    }
    return {
      counts: cnt, can_link: canLink(req), truncated: rows.length >= 500,
      items: rows.map((r) => ({
        id: Number(r.id), uuid: r.uuid, serie: r.serie, folio: r.folio, fecha: r.fecha, receiver_rfc: r.receiver_rfc, receiver_name: r.receiver_name,
        total: n2(r.total), moneda: r.moneda, metodo_pago: r.metodo_pago, sat_status: r.sat_status, link_status: r.link_status,
        cfdi_id: r.cfdi_id == null ? null : Number(r.cfdi_id), doc_source: r.doc_source, invoice_id: r.invoice_id == null ? null : Number(r.invoice_id),
        quote_no: r.quote_no, n_invoices: r.n_invoices == null ? null : Number(r.n_invoices), total_mismatch: !!r.total_mismatch, erp_total: n2(r.erp_total),
        unmatched_id: r.unmatched_id == null ? null : Number(r.unmatched_id), no_auto: !!r.no_auto,
        candidates: r.link_status === 'unmatched' ? (r.candidates || []).map((i) => cand[Number(i)]).filter(Boolean) : [],
      })),
    };
  });

  // 미연결을 지금 규칙(UUID · No. de Folio · 금액 · RFC)으로 다시 자동 연결
  app.post('/api/sat-received/unmatched/rematch', { preHandler: [authGuard, VIEW] }, async (req, reply) => {
    if (!canLink(req)) return reply.code(403).send({ error: 'forbidden' });
    const r = await rematchOpen(2000);
    await logEvent({ userId: req.ctx.perm.userId, action: 'update', target: 'cfdi_issued_rematch', detail: r });
    return { ok: true, ...r };
  });
  app.post('/api/sat-received/issued/:uuid/prepare', { preHandler: [authGuard, VIEW] }, async (req, reply) => {
    if (!canLink(req)) return reply.code(403).send({ error: 'forbidden' });
    const r = await ensureUnmatched(req.params.uuid);
    if (r.error) return reply.code(404).send(r);
    return r;
  });
  // 연결 취소 (SAT 에서 가져온 발행분만) → 미연결로 돌아가고 자동 연결 안 함
  app.post('/api/sat-received/issued/:uuid/unlink', { preHandler: [authGuard, VIEW] }, async (req, reply) => {
    if (!canLink(req)) return reply.code(403).send({ error: 'forbidden', note: '연결 취소 권한이 없습니다' });
    const r = await unlinkIssued(req.params.uuid);
    if (r.error) return reply.code(r.error === 'not_linked' ? 404 : 409).send(r);
    await logEvent({ userId: req.ctx.perm.userId, action: 'update', target: `cfdi_unlink:${r.uuid}`, detail: { invoice_ids: r.invoice_ids } });
    return r;
  });
  app.post('/api/sat-received/unmatched/:id/ignore', { preHandler: [authGuard, VIEW] }, async (req, reply) => {
    if (!canLink(req)) return reply.code(403).send({ error: 'forbidden' });
    await query(`UPDATE cfdi_issued_unmatched SET ignored=$2 WHERE id=$1`, [Number(req.params.id), !(req.body && req.body.undo)]);
    return { ok: true };
  });
}
