// =====================================================================
// Refatrix ERP · satDownload.js — 받은 CFDI(구매 인보이스) 자동 수집 (2026-12-09 · 0373)
//
//   SAT 공식 「Servicio Web de Descarga Masiva」 v1.5 를 @nodecfdi/sat-ws-descarga-masiva 로 호출.
//   Refatrix 의 e.firma(FIEL)로 서명 → 요청(query) → 확인(verify) → 패키지(zip) 받기(download) → XML 저장.
//
//   자동(매일): 최근 4일(어제까지) 받은 CFDI XML 요청 — 공급업체가 며칠 늦게 발행해도 잡도록 겹쳐서 요청, UUID 로 중복 제거
//   자동(주 1회): 최근 90일 메타데이터 요청 — 나중에 취소된 인보이스를 「cancelado」로 바꿈
//   수동(디렉터): 기간을 골라 요청(과거분 채우기) — 한 달 단위로 나눠 요청
//
//   FIEL 의 .key·비밀번호는 APP_SECRET_KEY 로 암호화해 DB 에 둔다(secrets.js encryptValue). 화면·로그에 내지 않는다.
// =====================================================================
import * as SW from '@nodecfdi/sat-ws-descarga-masiva';
import { query } from './db.js';
import { encryptValue, decryptValue, masterKeyReady } from './secrets.js';
import { parseCfdiXml } from './cfdiPdf.js';

// ── 테스트 주입: SAT 대신 가짜 서비스 ─────────────────────────────────────
//   { query(params) → {accepted, message, requestId}, verify(id) → {accepted, message, state, packageIds},
//     download(pkg) → {accepted, message, content(Buffer zip)} }
let serviceFactory = null;
export function _setServiceFactory(fn) { serviceFactory = fn; }

const MX_OFFSET_MIN = -360;   // 멕시코 중부(고정 UTC−6)
export function mxNow(d = new Date()) { return new Date(d.getTime() + MX_OFFSET_MIN * 60000); }
export function ymd(d) { return d.toISOString().slice(0, 10); }
export function addDays(s, n) { const d = new Date(s + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return ymd(d); }

// ── FIEL ───────────────────────────────────────────────────────────────
export function inspectFiel(cerBuf, keyBuf, pass) {
  let fiel;
  try { fiel = SW.Fiel.create(cerBuf.toString('binary'), keyBuf.toString('binary'), String(pass || '')); }
  catch (e) {
    const m = String((e && e.message) || e);
    if (/pass|decrypt|bad decrypt|unable|private key/i.test(m)) return { ok: false, error: 'bad_key', note: '개인키(.key)를 열지 못했습니다 — 비밀번호 또는 파일을 확인하세요' };
    return { ok: false, error: 'bad_files', note: `인증서(.cer)·개인키(.key)를 읽지 못했습니다 — ${m.slice(0, 160)}` };
  }
  const cred = fiel._credential;
  const cert = cred && cred.certificate ? cred.certificate() : null;
  let isFiel = null, validTo = null, validFrom = null, legalName = null;
  try { isFiel = cred.isFiel(); } catch (_) {}
  try { validTo = cert.validTo(); validFrom = cert.validFrom(); } catch (_) {}
  try { legalName = cert.legalName(); } catch (_) {}
  let rfc = null, serial = null;
  try { rfc = fiel.getRfc(); } catch (_) {}
  try { serial = fiel.getCertificateSerial(); } catch (_) {}
  const now = new Date();
  const notExpired = validTo ? validTo > now : null;
  return { ok: true, fiel, rfc: rfc ? String(rfc).toUpperCase() : null, serial, legalName, validFrom, validTo, isFiel, notExpired };
}

export async function fielStatus() {
  const f = (await query(`SELECT rfc, legal_name, serial, valid_from, valid_to, uploaded_at, auto_enabled, last_error, last_run_at,
                                 (key_enc IS NOT NULL) AS has_key, u.name AS uploaded_by_name
                            FROM sat_fiel LEFT JOIN users u ON u.id = sat_fiel.uploaded_by WHERE sat_fiel.id=1`)).rows[0] || {};
  const now = new Date();
  return {
    configured: !!f.has_key, rfc: f.rfc || null, legal_name: f.legal_name || null, serial: f.serial || null,
    valid_from: f.valid_from || null, valid_to: f.valid_to || null, expired: f.valid_to ? new Date(f.valid_to) <= now : null,
    days_left: f.valid_to ? Math.floor((new Date(f.valid_to) - now) / 86400000) : null,
    uploaded_at: f.uploaded_at || null, uploaded_by: f.uploaded_by_name || null,
    auto_enabled: f.auto_enabled !== false, last_error: f.last_error || null, last_run_at: f.last_run_at || null,
    master_key: masterKeyReady(),
  };
}

export async function saveFiel({ cerB64, keyB64, password }, user, { expectRfc = null } = {}) {
  if (!masterKeyReady()) return { error: 'no_master_key', note: 'APP_SECRET_KEY 가 없어 암호화 보관을 할 수 없습니다 — Railway 환경변수 확인' };
  const cer = Buffer.from(String(cerB64 || ''), 'base64'), key = Buffer.from(String(keyB64 || ''), 'base64');
  if (cer.length < 200 || key.length < 200) return { error: 'missing', note: '.cer 와 .key 파일을 모두 올려 주세요' };
  if (!password) return { error: 'missing', note: 'FIEL 비밀번호를 입력해 주세요' };
  const i = inspectFiel(cer, key, password);
  if (!i.ok) return i;
  if (i.isFiel === false) return { error: 'is_csd', note: '이 인증서는 CSD(인보이스 발행용 Sello)입니다. Descarga Masiva 에는 e.firma(FIEL)가 필요합니다' };
  if (i.notExpired === false) return { error: 'expired', note: `이 e.firma 는 ${i.validTo ? i.validTo.toISOString().slice(0, 10) : ''} 에 만료됐습니다 — SAT 에서 갱신 후 올려 주세요` };
  if (expectRfc && i.rfc && i.rfc !== String(expectRfc).toUpperCase()) return { error: 'other_rfc', note: `e.firma RFC ${i.rfc} 가 발행자 RFC ${expectRfc} 와 다릅니다` };
  await query(
    `UPDATE sat_fiel SET rfc=$1, legal_name=$2, serial=$3, valid_from=$4, valid_to=$5, cer_b64=$6, key_enc=$7, pass_enc=$8,
                         uploaded_by=$9, uploaded_at=now(), last_error=NULL WHERE id=1`,
    [i.rfc, i.legalName, i.serial, i.validFrom, i.validTo, cer.toString('base64'), encryptValue(key.toString('base64')), encryptValue(String(password)), user.userId]);
  return { ok: true, rfc: i.rfc, legal_name: i.legalName, valid_to: i.validTo };
}

export async function deleteFiel() {
  await query(`UPDATE sat_fiel SET cer_b64=NULL, key_enc=NULL, pass_enc=NULL, serial=NULL, valid_from=NULL, valid_to=NULL WHERE id=1`);
  return { ok: true };
}

async function loadFiel() {
  const f = (await query(`SELECT cer_b64, key_enc, pass_enc FROM sat_fiel WHERE id=1`)).rows[0];
  if (!f || !f.key_enc || !f.cer_b64) return { error: 'no_fiel', note: 'e.firma(FIEL)가 등록되지 않았습니다' };
  let keyB64, pass;
  try { keyB64 = decryptValue(f.key_enc); pass = decryptValue(f.pass_enc); } catch (_) { keyB64 = null; }
  if (!keyB64) return { error: 'decrypt', note: '저장된 e.firma 를 풀지 못했습니다(APP_SECRET_KEY 변경?) — 다시 올려 주세요' };
  const i = inspectFiel(Buffer.from(f.cer_b64, 'base64'), Buffer.from(keyB64, 'base64'), pass);
  if (!i.ok) return i;
  return { ok: true, fiel: i.fiel, rfc: i.rfc };
}

// ── SAT 서비스(라이브러리 감싸기) ─────────────────────────────────────────
async function getService() {
  if (serviceFactory) return { ok: true, svc: serviceFactory() };
  const f = await loadFiel();
  if (!f.ok) return f;
  const lib = new SW.Service(new SW.FielRequestBuilder(f.fiel), new SW.HttpsWebClient(), undefined, SW.ServiceEndpoints.cfdi());
  const svc = {
    async query({ from, to, requestType }) {
      let p = SW.QueryParameters.create()
        .withPeriod(SW.DateTimePeriod.createFromValues(from, to))
        .withDownloadType(new SW.DownloadType('received'))
        .withRequestType(new SW.RequestType(requestType === 'metadata' ? 'metadata' : 'xml'));
      if (requestType !== 'metadata') p = p.withDocumentStatus(new SW.DocumentStatus('active'));   // 받은 XML 은 Vigente 만 내려받을 수 있음
      const errs = p.validate();
      if (errs && errs.length) return { accepted: false, message: errs.join(' · ') };
      const r = await lib.query(p);
      return { accepted: r.getStatus().isAccepted(), message: `${r.getStatus().getCode()} ${r.getStatus().getMessage()}`, requestId: r.getRequestId() };
    },
    async verify(requestId) {
      const v = await lib.verify(requestId);
      const sr = v.getStatusRequest();
      const state = ['Accepted', 'InProgress', 'Finished', 'Failure', 'Rejected', 'Expired'].find((s) => sr.isTypeOf(s)) || 'Unknown';
      return { accepted: v.getStatus().isAccepted(), message: `${v.getStatus().getCode()} ${v.getStatus().getMessage()}`, state, packageIds: v.getPackageIds(),
        cfdiCount: typeof v.getNumberCfdis === 'function' ? v.getNumberCfdis() : null };
    },
    async download(packageId) {
      const d = await lib.download(packageId);
      return { accepted: d.getStatus().isAccepted(), message: `${d.getStatus().getCode()} ${d.getStatus().getMessage()}`, content: Buffer.from(d.getPackageContent() || '', 'base64') };
    },
  };
  return { ok: true, svc };
}

// ── 요청 만들기 ──────────────────────────────────────────────────────────
const PERIOD_RE = /^\d{4}-\d{2}-\d{2}$/;
// 수동: from~to(날짜) — 한 달씩 나눈다. 최대 24개월.
export async function createRequests({ from, to, requestType = 'xml', origin = 'manual' }, user) {
  if (!PERIOD_RE.test(String(from)) || !PERIOD_RE.test(String(to))) return { error: 'bad_period', note: '기간(YYYY-MM-DD)을 확인하세요' };
  if (from > to) return { error: 'bad_period', note: '시작일이 종료일보다 늦습니다' };
  const today = ymd(mxNow());
  if (to >= today) to = addDays(today, -1);
  if (from > to) return { error: 'bad_period', note: '오늘 이전 날짜만 요청할 수 있습니다(SAT 는 지난 날짜만)' };
  const chunks = [];
  let a = from;
  while (a <= to && chunks.length < 25) {
    const monthEnd = ymd(new Date(Date.UTC(Number(a.slice(0, 4)), Number(a.slice(5, 7)), 0)));
    const b = monthEnd < to ? monthEnd : to;
    chunks.push([a, b]); a = addDays(b, 1);
  }
  if (a <= to) return { error: 'too_long', note: '한 번에 24개월까지 요청할 수 있습니다' };
  const ids = [];
  for (const [x, y] of chunks) {
    const r = (await query(`INSERT INTO sat_dl_requests (request_type, period_from, period_to, origin, created_by) VALUES ($1,$2,$3,$4,$5) RETURNING id`,
      [requestType, `${x} 00:00:00`, `${y} 23:59:59`, origin, user ? user.userId : null])).rows[0];
    ids.push(Number(r.id));
  }
  return { ok: true, ids, chunks: chunks.length };
}

// 자동 예약: 하루 한 번 XML(최근 4일) · 7일마다 메타데이터(최근 90일)
export async function scheduleAuto(now = new Date()) {
  const today = ymd(mxNow(now));
  const made = [];
  const xmlToday = (await query(`SELECT 1 FROM sat_dl_requests WHERE origin='auto' AND request_type='xml' AND (created_at AT TIME ZONE 'UTC' - interval '6 hours')::date = $1::date LIMIT 1`, [today])).rows[0];
  if (!xmlToday) { const r = await createRequests({ from: addDays(today, -4), to: addDays(today, -1), requestType: 'xml', origin: 'auto' }, null); if (r.ok) made.push('xml'); }
  const metaRecent = (await query(`SELECT 1 FROM sat_dl_requests WHERE origin='auto' AND request_type='metadata' AND created_at > now() - interval '7 days' LIMIT 1`)).rows[0];
  if (!metaRecent) {
    // 메타데이터는 한 요청으로 90일
    const r = (await query(`INSERT INTO sat_dl_requests (request_type, period_from, period_to, origin) VALUES ('metadata',$1,$2,'auto') RETURNING id`,
      [`${addDays(today, -90)} 00:00:00`, `${addDays(today, -1)} 23:59:59`])).rows[0];
    if (r) made.push('metadata');
  }
  return made;
}

// ── 패키지 읽기 · 저장 ────────────────────────────────────────────────────
const r2 = (n) => (n == null || !Number.isFinite(Number(n)) ? null : Math.round(Number(n) * 100) / 100);
export function receivedRowFromXml(xml) {
  const c = parseCfdiXml(xml);
  if (!c || !c.tfd || !c.tfd.uuid) return null;
  const ret = (() => { const m = /<cfdi:Impuestos\b[^>]*TotalImpuestosRetenidos="([^"]*)"/.exec(xml); return m ? Number(m[1]) : 0; })();
  const first = c.conceptos[0];
  return {
    uuid: c.tfd.uuid.toUpperCase(), issuer_rfc: (c.emisor.Rfc || '').toUpperCase(), issuer_name: c.emisor.Nombre || null,
    receiver_rfc: (c.receptor.Rfc || '').toUpperCase(), receiver_name: c.receptor.Nombre || null,
    tipo: c.tipo || null, serie: c.serie || null, folio: c.folio || null,
    fecha: c.fecha ? c.fecha.replace('T', ' ') : null, fecha_timbrado: c.tfd.fecha ? c.tfd.fecha.replace('T', ' ') : null,
    moneda: c.moneda || null, tipo_cambio: c.tipoCambio ? Number(c.tipoCambio) : null,
    subtotal: r2(c.subTotal), descuento: r2(c.descuento), traslados: r2(c.iva), retenciones: r2(ret), total: r2(c.tipo === 'P' && c.pagos.length ? c.pagos.reduce((s, p) => s + p.monto, 0) : c.total),
    metodo_pago: c.metodoPago || null, forma_pago: c.formaPago || null, uso_cfdi: c.receptor.UsoCFDI || null,
    n_items: c.conceptos.length,
    concept_summary: first ? `${first.descripcion}`.slice(0, 160) + (c.conceptos.length > 1 ? ` (+${c.conceptos.length - 1})` : '') : null,
  };
}

export async function importXml(xml, requestId = null, source = 'sat') {
  const row = receivedRowFromXml(xml);
  if (!row) return { skipped: true };
  const r = (await query(
    `INSERT INTO cfdi_received (uuid, issuer_rfc, issuer_name, receiver_rfc, receiver_name, tipo, serie, folio, fecha, fecha_timbrado, moneda, tipo_cambio,
                                subtotal, descuento, traslados, retenciones, total, metodo_pago, forma_pago, uso_cfdi, n_items, concept_summary, xml, source, request_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25)
     ON CONFLICT (uuid) DO UPDATE SET xml=EXCLUDED.xml, updated_at=now()
     RETURNING (xmax = 0) AS inserted`,
    [row.uuid, row.issuer_rfc, row.issuer_name, row.receiver_rfc, row.receiver_name, row.tipo, row.serie, row.folio, row.fecha, row.fecha_timbrado,
      row.moneda, row.tipo_cambio, row.subtotal, row.descuento, row.traslados, row.retenciones, row.total, row.metodo_pago, row.forma_pago, row.uso_cfdi,
      row.n_items, row.concept_summary, xml, source, requestId])).rows[0];
  return { inserted: !!(r && r.inserted) };
}

// 메타데이터 한 줄 → 취소 반영(이미 받은 XML 만)
export async function applyMetadata(item) {
  const uuid = String(item.uuid || '').toUpperCase();
  if (!uuid) return 0;
  const cancelled = String(item.estatus || '') === '0';
  const r = await query(
    `UPDATE cfdi_received SET sat_status=$2, cancelled_at=$3, updated_at=now()
      WHERE uuid=$1 AND (sat_status IS DISTINCT FROM $2 OR cancelled_at IS DISTINCT FROM $3)`,
    [uuid, cancelled ? 'cancelado' : 'vigente', cancelled && item.fechaCancelacion ? String(item.fechaCancelacion).replace('T', ' ') : null]);
  return r.rowCount || 0;
}

async function readPackage(content, requestType) {
  const out = [];
  if (requestType === 'metadata') {
    const reader = await SW.MetadataPackageReader.createFromContents(content.toString('binary'));
    for await (const item of reader.metadata()) out.push({ uuid: item.get('uuid'), estatus: item.get('estatus'), fechaCancelacion: item.get('fechaCancelacion') });
  } else {
    const reader = await SW.CfdiPackageReader.createFromContents(content.toString('binary'));
    for await (const map of reader.cfdis()) for (const [, xml] of map) out.push(xml);
  }
  return out;
}
let packageReader = readPackage;
export function _setPackageReader(fn) { packageReader = fn || readPackage; }

// ── 한 요청 진행 ──────────────────────────────────────────────────────────
const STATE_MAP = { Accepted: 'accepted', InProgress: 'in_progress', Finished: 'finished', Failure: 'failed', Rejected: 'rejected', Expired: 'expired' };
const fmt = (d) => { const x = new Date(d); return `${x.getUTCFullYear()}-${String(x.getUTCMonth() + 1).padStart(2, '0')}-${String(x.getUTCDate()).padStart(2, '0')} ${String(x.getUTCHours()).padStart(2, '0')}:${String(x.getUTCMinutes()).padStart(2, '0')}:${String(x.getUTCSeconds()).padStart(2, '0')}`; };

export async function advanceRequest(req, svc) {
  const upd = (set, vals) => query(`UPDATE sat_dl_requests SET ${set}, updated_at=now() WHERE id=$1`, [req.id, ...vals]);
  try {
    if (req.status === 'new') {
      const r = await svc.query({ from: fmt(req.period_from), to: fmt(req.period_to), requestType: req.request_type });
      if (!r.accepted) {
        // 5002: 같은 기간 요청 한도 · 5004: 결과 없음 등 — 재시도해도 같으므로 닫는다
        await upd(`status='rejected', message=$2, tries=tries+1`, [String(r.message || '').slice(0, 500)]);
        return 'rejected';
      }
      await upd(`status='accepted', sat_request_id=$2, message=$3, tries=tries+1, last_checked_at=now()`, [r.requestId, String(r.message || '').slice(0, 500)]);
      return 'accepted';
    }
    if (req.status === 'accepted' || req.status === 'in_progress') {
      const v = await svc.verify(req.sat_request_id);
      if (!v.accepted) { await upd(`message=$2, last_checked_at=now(), tries=tries+1`, [String(v.message || '').slice(0, 500)]); return req.status; }
      const st = STATE_MAP[v.state] || req.status;
      if (st === 'finished') {
        await upd(`status='finished', package_ids=$2, cfdi_count=$3, message=$4, last_checked_at=now()`, [v.packageIds || [], v.cfdiCount, String(v.message || '').slice(0, 500)]);
        req = { ...req, status: 'finished', package_ids: v.packageIds || [], packages_done: req.packages_done || [] };
      } else {
        await upd(`status=$2, message=$3, last_checked_at=now()`, [st, String(v.message || '').slice(0, 500)]);
        return st;
      }
    }
    if (req.status === 'finished') {
      const done = new Set(req.packages_done || []);
      let imported = 0, inserted = 0;
      for (const pkg of req.package_ids || []) {
        if (done.has(pkg)) continue;
        const d = await svc.download(pkg);
        if (!d.accepted) { await upd(`message=$2, tries=tries+1`, [`패키지 ${pkg}: ${String(d.message || '').slice(0, 300)}`]); return 'finished'; }
        const items = await packageReader(d.content, req.request_type);
        if (req.request_type === 'metadata') { for (const it of items) imported += await applyMetadata(it); }
        else { for (const xml of items) { const x = await importXml(xml, req.id); if (!x.skipped) { imported++; if (x.inserted) inserted++; } } }
        done.add(pkg);
        await upd(`packages_done=$2, imported=imported+$3, new_count=new_count+$4`, [[...done], imported, inserted]);
        imported = 0; inserted = 0;
      }
      await upd(`status='downloaded'`, []);
      return 'downloaded';
    }
    return req.status;
  } catch (e) {
    await upd(`message=$2, tries=tries+1`, [`오류: ${String((e && e.message) || e).slice(0, 400)}`]).catch(() => {});
    return 'error';
  }
}

// ── 한 바퀴 ────────────────────────────────────────────────────────────
let running = false;
export async function runCycle({ auto = true, now = new Date() } = {}) {
  if (running) return { busy: true };
  running = true;
  try {
    const f = (await query(`SELECT (key_enc IS NOT NULL) AS has_key, auto_enabled, valid_to FROM sat_fiel WHERE id=1`)).rows[0];
    if (!f || !f.has_key) return { skipped: 'no_fiel' };
    if (auto && f.auto_enabled !== false) await scheduleAuto(now);
    const s = await getService();
    if (!s.ok) { await query(`UPDATE sat_fiel SET last_error=$1, last_run_at=now() WHERE id=1`, [s.note || s.error]); return { error: s.error, note: s.note }; }
    // 오래된 것은 손대지 않는다(요청 결과는 SAT 에서 72시간 후 만료)
    const reqs = (await query(
      `SELECT * FROM sat_dl_requests
        WHERE status IN ('new','accepted','in_progress','finished') AND created_at > now() - interval '6 days' AND tries < 60
        ORDER BY id LIMIT 12`)).rows;
    const out = [];
    for (const r of reqs) out.push([Number(r.id), await advanceRequest(r, s.svc)]);
    await query(`UPDATE sat_dl_requests SET status='expired', message=COALESCE(message,'') || ' · 6일 지나 정리', updated_at=now()
                  WHERE status IN ('new','accepted','in_progress','finished') AND created_at <= now() - interval '6 days'`);
    await query(`UPDATE sat_fiel SET last_error=NULL, last_run_at=now() WHERE id=1`);
    return { ok: true, advanced: out };
  } catch (e) {
    await query(`UPDATE sat_fiel SET last_error=$1, last_run_at=now() WHERE id=1`, [String((e && e.message) || e).slice(0, 400)]).catch(() => {});
    return { error: 'cycle_failed', note: String((e && e.message) || e) };
  } finally { running = false; }
}

export function startSatWorker() {
  const tick = () => runCycle({ auto: true }).catch(() => {});
  setTimeout(tick, 90 * 1000);
  return setInterval(tick, 20 * 60 * 1000);   // 20분마다: SAT 가 패키지를 만드는 데 몇 분~몇 시간
}
