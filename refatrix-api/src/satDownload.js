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
import { linkSatIssued, unlinkSatIssued, EXT_AMOUNT_TOL, fillAllLinkedSat } from './cfdiService.js';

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
  const f = (await query(`SELECT rfc, legal_name, serial, valid_from, valid_to, uploaded_at, auto_enabled, issued_enabled, last_error, last_run_at,
                                 (key_enc IS NOT NULL) AS has_key, u.name AS uploaded_by_name
                            FROM sat_fiel LEFT JOIN users u ON u.id = sat_fiel.uploaded_by WHERE sat_fiel.id=1`)).rows[0] || {};
  const now = new Date();
  return {
    configured: !!f.has_key, rfc: f.rfc || null, legal_name: f.legal_name || null, serial: f.serial || null,
    valid_from: f.valid_from || null, valid_to: f.valid_to || null, expired: f.valid_to ? new Date(f.valid_to) <= now : null,
    days_left: f.valid_to ? Math.floor((new Date(f.valid_to) - now) / 86400000) : null,
    uploaded_at: f.uploaded_at || null, uploaded_by: f.uploaded_by_name || null,
    auto_enabled: f.auto_enabled !== false, issued_enabled: f.issued_enabled !== false, last_error: f.last_error || null, last_run_at: f.last_run_at || null,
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
    async query({ from, to, requestType, downloadType = 'received' }) {
      let p = SW.QueryParameters.create()
        .withPeriod(SW.DateTimePeriod.createFromValues(from, to))
        .withDownloadType(new SW.DownloadType(downloadType === 'issued' ? 'issued' : 'received'))
        .withRequestType(new SW.RequestType(requestType === 'metadata' ? 'metadata' : 'xml'));
      if (requestType !== 'metadata' && downloadType !== 'issued') p = p.withDocumentStatus(new SW.DocumentStatus('active'));   // 받은 XML 은 Vigente 만 내려받을 수 있음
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
export async function createRequests({ from, to, requestType = 'xml', origin = 'manual', downloadType = 'received' }, user) {
  downloadType = downloadType === 'issued' ? 'issued' : 'received';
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
    const r = (await query(`INSERT INTO sat_dl_requests (request_type, period_from, period_to, origin, created_by, download_type) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
      [requestType, `${x} 00:00:00`, `${y} 23:59:59`, origin, user ? user.userId : null, downloadType])).rows[0];
    ids.push(Number(r.id));
  }
  return { ok: true, ids, chunks: chunks.length };
}

// 자동 예약: 하루 한 번 XML(최근 4일) · 7일마다 메타데이터(최근 90일)
export async function scheduleAuto(now = new Date()) {
  const today = ymd(mxNow(now));
  const made = [];
  const xmlToday = (await query(`SELECT 1 FROM sat_dl_requests WHERE origin='auto' AND request_type='xml' AND download_type='received' AND (created_at AT TIME ZONE 'UTC' - interval '6 hours')::date = $1::date LIMIT 1`, [today])).rows[0];
  if (!xmlToday) { const r = await createRequests({ from: addDays(today, -4), to: addDays(today, -1), requestType: 'xml', origin: 'auto' }, null); if (r.ok) made.push('xml'); }
  // 발행분(Contpaqi 등 다른 프로그램 포함) — 매일 최근 4일
  const iss = (await query(`SELECT issued_enabled FROM sat_fiel WHERE id=1`)).rows[0];
  if (iss && iss.issued_enabled !== false) {
    const issToday = (await query(`SELECT 1 FROM sat_dl_requests WHERE origin='auto' AND request_type='xml' AND download_type='issued' AND (created_at AT TIME ZONE 'UTC' - interval '6 hours')::date = $1::date LIMIT 1`, [today])).rows[0];
    if (!issToday) { const r = await createRequests({ from: addDays(today, -4), to: addDays(today, -1), requestType: 'xml', origin: 'auto', downloadType: 'issued' }, null); if (r.ok) made.push('issued'); }
  }
  // 메타데이터(취소 확인)는 한 요청으로 90일 — 받은 것, 그리고 발행분도 켜져 있으면 발행분
  for (const dt of (iss && iss.issued_enabled !== false) ? ['received', 'issued'] : ['received']) {
    const metaRecent = (await query(`SELECT 1 FROM sat_dl_requests WHERE origin='auto' AND request_type='metadata' AND download_type=$1 AND created_at > now() - interval '7 days' LIMIT 1`, [dt])).rows[0];
    if (metaRecent) continue;
    const r = (await query(`INSERT INTO sat_dl_requests (request_type, period_from, period_to, origin, download_type) VALUES ('metadata',$1,$2,'auto',$3) RETURNING id`,
      [`${addDays(today, -90)} 00:00:00`, `${addDays(today, -1)} 23:59:59`, dt])).rows[0];
    if (r) made.push(dt === 'issued' ? 'issued-metadata' : 'metadata');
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

export async function importXml(xml, requestId = null, source = 'sat', direction = 'received') {
  const row = receivedRowFromXml(xml);
  if (!row) return { skipped: true };
  const r = (await query(
    `INSERT INTO cfdi_received (uuid, issuer_rfc, issuer_name, receiver_rfc, receiver_name, tipo, serie, folio, fecha, fecha_timbrado, moneda, tipo_cambio,
                                subtotal, descuento, traslados, retenciones, total, metodo_pago, forma_pago, uso_cfdi, n_items, concept_summary, xml, source, request_id, direction)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26)
     ON CONFLICT (uuid) DO UPDATE SET xml=EXCLUDED.xml, updated_at=now()
     RETURNING (xmax = 0) AS inserted`,
    [row.uuid, row.issuer_rfc, row.issuer_name, row.receiver_rfc, row.receiver_name, row.tipo, row.serie, row.folio, row.fecha, row.fecha_timbrado,
      row.moneda, row.tipo_cambio, row.subtotal, row.descuento, row.traslados, row.retenciones, row.total, row.metodo_pago, row.forma_pago, row.uso_cfdi,
      row.n_items, row.concept_summary, xml, source, requestId, direction === 'issued' ? 'issued' : 'received'])).rows[0];
  return { inserted: !!(r && r.inserted) };
}

// ── 발행분(Refatrix 가 발행) 매출에 연결 ─────────────────────────────────────
//   ① 이미 ERP 에 그 UUID 의 CFDI 가 있으면 건너뜀  ② 매출 SAT 번호 = UUID 이면 연결
//   ③ 고객 RFC 같고 · 총액 ±0.01 · 발행일 ±5일 · CFDI 없는 매출이 딱 하나면 연결  ④ 아니면 「미연결」(후보와 함께)
const RFC_SQL = (col) => `upper(regexp_replace(coalesce(${col},''),'[^A-Za-z0-9&Ññ]','','g'))`;
// ── 매출 ↔ 발행분 맞추기 공통 ─────────────────────────────────────────────
//   번호 정규화: 대문자 · 영숫자만 · 문자 뒤 앞자리 0 제거  ('FPG-006' = 'FPG 6' = 'FPG6')
const NORM_SQL = (col) => `regexp_replace(upper(regexp_replace(COALESCE(${col},''),'[^A-Za-z0-9]','','g')),'^([A-Z]*)0+([0-9])','\\1\\2')`;
function normNo(x) { return String(x || '').toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/^([A-Z]*)0+([0-9])/, '$1$2'); }
// strong = Serie+Folio(시리즈 없으면 Folio) · weak = 시리즈가 있을 때 Folio 숫자만
function folioSets(serie, folio) {
  const f = normNo(folio), sr = normNo(serie);
  if (!f) return { strong: [], weak: [] };
  return sr ? { strong: [normNo(sr + f)], weak: [f] } : { strong: [f], weak: [] };
}
const UUID_PAT = `[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}`;
const SAT_UUID_SQL = `upper(substring(COALESCE(s.sat_no,'') from '${UUID_PAT}'))`;
// CFDI 없는 매출
const NO_DOC_SQL = `NOT EXISTS (SELECT 1 FROM cfdi_documents d WHERE d.kind='I' AND d.status IN ('pending','stamped','cancel_requested') AND d.env <> 'test'
                          AND (d.sales_invoice_id=s.id OR EXISTS (SELECT 1 FROM cfdi_doc_invoices x WHERE x.cfdi_id=d.id AND x.sales_invoice_id=s.id)))`;
// SAT 번호에 「이미 아는 다른 인보이스」의 UUID 가 적힌 매출은 제외 (모르는 UUID·이 인보이스 UUID 는 허용)
const OTHER_UUID_SQL = (uuidParam) => `NOT (${SAT_UUID_SQL} IS NOT NULL AND ${SAT_UUID_SQL} <> ${uuidParam} AND (
          EXISTS (SELECT 1 FROM cfdi_received r2 WHERE r2.uuid = ${SAT_UUID_SQL})
       OR EXISTS (SELECT 1 FROM cfdi_documents d2 WHERE upper(d2.uuid) = ${SAT_UUID_SQL} AND d2.env <> 'test')))`;
// 매출 No. de Folio 또는 SAT 번호가 키와 같음
const FOLIO_HIT_SQL = (param) => `(${NORM_SQL('s.folio_no')} = ANY(${param}::text[]) OR ${NORM_SQL('s.sat_no')} = ANY(${param}::text[]))`;

// 여러 매출 중 고르기: 하나면 그것 · 합계가 맞으면 묶음 · 금액 맞는 게 하나면 그것
function pickGroup(rows, total) {
  if (!rows.length) return null;
  if (rows.length === 1) return [Number(rows[0].id)];
  const sum = rows.reduce((a, r) => a + Number(r.total_mxn), 0);
  if (Math.abs(sum - total) <= EXT_AMOUNT_TOL) return rows.map((r) => Number(r.id));
  const one = rows.filter((r) => Math.abs(Number(r.total_mxn) - total) <= EXT_AMOUNT_TOL);
  if (one.length === 1) return [Number(one[0].id)];
  return null;
}

export async function matchIssued(c) {
  const uuid = c.tfd.uuid.toUpperCase();
  const total = Number(c.total);
  const fecha = String(c.fecha || '').slice(0, 10);
  const okDate = /^\d{4}-\d{2}-\d{2}$/.test(fecha);
  // ① SAT 번호에 이 UUID (여러 매출이면 묶음)
  const byUuid = (await query(`SELECT s.id, s.total_mxn FROM sales_invoices s WHERE s.deleted_at IS NULL AND ${SAT_UUID_SQL} = $1 AND ${NO_DOC_SQL} ORDER BY s.inv_date, s.id`, [uuid])).rows;
  if (byUuid.length) return { invoiceIds: byUuid.map((r) => Number(r.id)), how: 'sat_no' };
  // ② No. de Folio / SAT 번호 = Serie+Folio
  const fs = folioSets(c.serie, c.folio);
  if (fs.strong.length) {
    const rows = (await query(
      `SELECT s.id, s.total_mxn FROM sales_invoices s
        WHERE s.deleted_at IS NULL AND ${FOLIO_HIT_SQL('$1')} AND ${NO_DOC_SQL} AND ${OTHER_UUID_SQL('$2')}
          ${okDate ? `AND abs(s.inv_date - $3::date) <= 120` : ''}
        ORDER BY s.inv_date, s.id LIMIT 30`, okDate ? [fs.strong, uuid, fecha] : [fs.strong, uuid])).rows;
    const g = pickGroup(rows, total);
    if (g) return { invoiceIds: g, how: 'folio' };
  }
  // ③ 폴리오 숫자만 같음(매출에 시리즈 없이 '61' 처럼 적은 경우) · 금액 ±허용오차 · ±120일
  if (fs.weak.length && okDate) {
    const rows = (await query(
      `SELECT s.id, s.total_mxn FROM sales_invoices s
        WHERE s.deleted_at IS NULL AND ${FOLIO_HIT_SQL('$1')} AND abs(s.total_mxn - $2) <= ${EXT_AMOUNT_TOL} AND abs(s.inv_date - $3::date) <= 120
          AND ${NO_DOC_SQL} AND ${OTHER_UUID_SQL('$4')}`, [fs.weak, total, fecha, uuid])).rows;
    if (rows.length === 1) return { invoiceIds: [Number(rows[0].id)], how: 'folio_number' };
  }
  // ④ 고객 RFC · 총액 ±허용오차 · 인보이스 발행일이 매출일 5일 전 ~ 31일 뒤 (Contpaqi 는 매출 확정 뒤에 발행)
  const rfc = String(c.receptor.Rfc || '').toUpperCase().replace(/[^A-Z0-9&Ñ]/g, '');
  const generic = rfc === 'XAXX010101000' || rfc === 'XEXX010101000';
  if (!okDate) return { candidates: [] };
  const cand = (await query(
    `SELECT s.id FROM sales_invoices s LEFT JOIN customers cu ON cu.id=s.customer_id
      WHERE s.deleted_at IS NULL AND s.status='posted'
        AND abs(s.total_mxn - $1) <= ${EXT_AMOUNT_TOL}
        AND $2::date BETWEEN (s.inv_date - 5) AND (s.inv_date + 31)
        AND ${NO_DOC_SQL} AND ${OTHER_UUID_SQL('$3')}
        AND ${generic ? `${RFC_SQL('cu.rfc')} IN ('', 'XAXX010101000')` : `${RFC_SQL('cu.rfc')} = $4`}
      ORDER BY abs(s.inv_date - $2::date), s.id LIMIT 10`,
    generic ? [total, fecha, uuid] : [total, fecha, uuid, rfc])).rows.map((r) => Number(r.id));
  if (cand.length === 1) return { invoiceIds: cand, how: 'rfc_total_date' };
  return { candidates: cand };
}

// 매출확정에서 SAT 번호·No. de Folio 를 저장했을 때 — 그 번호에 맞는 미연결 발행분만 바로 다시 맞춤
export async function rematchForInvoice(invoiceId) {
  const inv = (await query(`SELECT sat_no, folio_no FROM sales_invoices WHERE id=$1 AND deleted_at IS NULL`, [invoiceId])).rows[0];
  if (!inv) return { linked: [] };
  const m = String(inv.sat_no || '').match(new RegExp(UUID_PAT));
  const uuid = m ? m[0].toUpperCase() : null;
  const keys = [...new Set([normNo(inv.folio_no), normNo(inv.sat_no)].filter((k) => k && k.length <= 20))];
  if (!uuid && !keys.length) return { linked: [] };
  const rows = (await query(
    `SELECT id, uuid, xml FROM cfdi_issued_unmatched
      WHERE resolved_invoice_id IS NULL AND NOT ignored AND NOT no_auto AND xml <> ''
        AND (uuid = $1 OR ${NORM_SQL("COALESCE(serie,'') || COALESCE(folio,'')")} = ANY($2::text[]) OR ${NORM_SQL('folio')} = ANY($2::text[]))
      LIMIT 20`, [uuid, keys])).rows;
  const linked = [];
  for (const u of rows) {
    const c = parseCfdiXml(u.xml);
    if (!c || !c.tfd || c.tipo !== 'I') continue;
    const mm = await matchIssued(c);
    if (!mm.invoiceIds) continue;
    const r = await linkSatIssued(u.xml, mm.invoiceIds, null);
    if (r.ok) { await query(`DELETE FROM cfdi_issued_unmatched WHERE id=$1`, [u.id]); linked.push({ uuid: u.uuid, invoice_ids: mm.invoiceIds, how: mm.how }); }
  }
  return { linked };
}

// 열린 미연결을 새 규칙으로 다시 맞추기 (손으로 취소·무시한 건 제외)
export async function rematchOpen(limit = 500) {
  const rows = (await query(`SELECT id, uuid, xml FROM cfdi_issued_unmatched WHERE resolved_invoice_id IS NULL AND NOT ignored AND NOT no_auto AND xml <> '' ORDER BY id LIMIT $1`, [limit])).rows;
  let linked = 0;
  for (const u of rows) {
    const c = parseCfdiXml(u.xml);
    if (!c || !c.tfd || !c.tfd.uuid || c.tipo !== 'I') continue;
    const m = await matchIssued(c);
    if (m.invoiceIds) {
      const r = await linkSatIssued(u.xml, m.invoiceIds, null);
      if (r.ok) { await query(`DELETE FROM cfdi_issued_unmatched WHERE id=$1`, [u.id]); linked++; continue; }
    }
    await query(`UPDATE cfdi_issued_unmatched SET candidates=$2 WHERE id=$1`, [u.id, m.candidates || []]);
  }
  return { checked: rows.length, linked };
}

export async function importIssuedXml(xml, requestId = null) {
  const c = parseCfdiXml(xml);
  if (!c || !c.tfd || !c.tfd.uuid) return { skipped: 'bad_xml' };
  const own = (await query(`SELECT issuer_rfc FROM cfdi_settings WHERE id=1`)).rows[0];
  const ownRfc = String((own && own.issuer_rfc) || '').toUpperCase();
  if (ownRfc && String(c.emisor.Rfc || '').toUpperCase() !== ownRfc) return { skipped: 'not_ours' };
  // 발행한 인보이스 목록 — I·E·P 모두
  const listed = await importXml(xml, requestId, 'sat', 'issued');
  if (c.tipo === 'P') await recordExtRep(c).catch(() => null);   // 0380 · Contpaqi REP 이력
  if (c.tipo !== 'I') return { listed: true, inserted: listed.inserted };   // NC·REP 는 목록만 (매출 연결·처리는 발행한 프로그램에서)
  const uuid = c.tfd.uuid.toUpperCase();
  const exists = (await query(`SELECT id FROM cfdi_documents WHERE upper(uuid)=$1 LIMIT 1`, [uuid])).rows[0];
  if (exists) return { already: true, inserted: listed.inserted };
  // 손으로 연결 취소한 건은 자동 연결하지 않음
  const held = (await query(`SELECT id FROM cfdi_issued_unmatched WHERE uuid=$1 AND (no_auto OR ignored)`, [uuid])).rows[0];
  if (held) return { unmatched: true, held: true, inserted: listed.inserted };
  const m = await matchIssued(c);
  if (m.invoiceIds) {
    const r = await linkSatIssued(xml, m.invoiceIds, null);
    if (r.ok) { await query(`DELETE FROM cfdi_issued_unmatched WHERE uuid=$1`, [uuid]); return { linked: true, how: m.how, cfdi_id: r.cfdi_id, inserted: listed.inserted }; }
  }
  await query(
    `INSERT INTO cfdi_issued_unmatched (uuid, receiver_rfc, receiver_name, serie, folio, fecha, total, moneda, metodo_pago, xml, reason, candidates, request_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
     ON CONFLICT (uuid) DO UPDATE SET candidates=EXCLUDED.candidates, reason=EXCLUDED.reason`,
    [uuid, String(c.receptor.Rfc || '').toUpperCase(), c.receptor.Nombre || null, c.serie || null, c.folio || null, c.fecha ? c.fecha.replace('T', ' ') : null,
      Number(c.total), c.moneda || null, c.metodoPago || null, xml, (m.candidates || []).length ? 'many_candidates' : 'no_candidate', m.candidates || [], requestId]);
  return { unmatched: true, candidates: m.candidates || [], inserted: listed.inserted };
}

// ── 0380 · 다른 프로그램(Contpaqi)이 보낸 REP 의 DoctoRelacionado 기록 ─────────────
export async function recordExtRep(c) {
  if (!c || c.tipo !== 'P' || !c.tfd || !c.tfd.uuid) return 0;
  const rep = c.tfd.uuid.toUpperCase();
  let n = 0;
  for (const p of c.pagos || []) {
    const fecha = String(p.fecha || '').slice(0, 10);
    for (const d of p.docs || []) {
      if (!d.uuid) continue;
      const r = await query(
        `INSERT INTO cfdi_ext_rep_docs (rep_uuid, doc_uuid, parcialidad, saldo_ant, pagado, insoluto, fecha_pago, rep_serie, rep_folio)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT DO NOTHING`,
        [rep, String(d.uuid).toUpperCase(), Number(d.parcialidad) || 1, d.saldoAnt, d.pagado, d.insoluto, /^\d{4}-\d{2}-\d{2}$/.test(fecha) ? fecha : null, c.serie || null, c.folio || null]);
      n += r.rowCount || 0;
    }
  }
  return n;
}
export async function backfillExtRep(limit = 2000) {
  const rows = (await query(`SELECT r.xml FROM cfdi_received r WHERE r.direction='issued' AND r.tipo='P' AND r.xml IS NOT NULL
                               AND NOT EXISTS (SELECT 1 FROM cfdi_ext_rep_docs e WHERE e.rep_uuid=r.uuid) LIMIT $1`, [limit])).rows;
  let n = 0;
  for (const r of rows) n += await recordExtRep(parseCfdiXml(r.xml));
  return n;
}

// 이전에 내려받아 매출 연결·미연결에만 남은 발행분을 목록에 채움 (한 번, 이후엔 빈 결과)
export async function backfillIssuedList() {
  const rows = (await query(
    `SELECT u.xml FROM cfdi_issued_unmatched u WHERE NOT EXISTS (SELECT 1 FROM cfdi_received r WHERE r.uuid=u.uuid)
     UNION ALL
     SELECT convert_from(decode(split_part(f.file_data, 'base64,', 2), 'base64'), 'UTF8') AS xml
       FROM cfdi_documents d JOIN cfdi_files f ON f.cfdi_id=d.id AND f.file_kind='xml'
      WHERE d.source='sat' AND NOT EXISTS (SELECT 1 FROM cfdi_received r WHERE r.uuid=upper(d.uuid))
     LIMIT 2000`)).rows;
  let n = 0;
  for (const r of rows) { if (r.xml) { const x = await importXml(r.xml, null, 'sat', 'issued'); if (x.inserted) n++; } }
  return n;
}

// 손으로 연결(미연결 목록) — 고객 RFC 가 다르면 거절(일반대중 XAXX 는 RFC 없는 고객만)
// 「매출 찾기」 — 미연결 발행분에 연결할 매출 고르기
//   검색어 없으면: 같은 RFC 고객(일반대중 XAXX 는 RFC 없는 고객)의 CFDI 없는 매출, 금액·날짜 가까운 순
//   검색어 있으면: 모든 고객에서 견적번호 · SAT 번호 · 고객명/코드 · 금액 · 매출 #
const UUID_RE_SQL = `'^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'`;
// 고객명 비교용 단어(회사 형태·관사 제외)
const NAME_STOP = new Set(['SA', 'DE', 'CV', 'RL', 'SAPI', 'SC', 'LA', 'EL', 'LOS', 'LAS', 'Y', 'DEL', 'S', 'A', 'C', 'V', 'R', 'L', 'SRL', 'SAS', 'MI', 'CO']);
function nameTokens(name) {
  return String(name || '').toUpperCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').split(/[^A-Z0-9Ñ]+/)
    .filter((w) => w.length >= 3 && !NAME_STOP.has(w)).slice(0, 2);
}

export async function unmatchedOptions(id, q = '') {
  const u = (await query(`SELECT id, uuid, receiver_rfc, receiver_name, serie, folio, to_char(fecha,'YYYY-MM-DD') AS fecha, total, resolved_invoice_id FROM cfdi_issued_unmatched WHERE id=$1`, [id])).rows[0];
  if (!u) return { error: 'not_found' };
  const first = await optionsQuery(u, q, 'normal');
  // 검색어 없이 같은 RFC 매출이 없으면 → 이름·폴리오·금액이 비슷한 매출 (ERP 고객 RFC 가 비어 있을 때가 많음)
  if (!String(q || '').trim() && !first.items.some((i) => i.rfc_ok)) {
    const sim = await optionsQuery(u, '', 'similar');
    return { ...sim, mode: 'similar', customers: first.customers };
  }
  return { ...first, mode: String(q || '').trim() ? 'search' : 'rfc' };
}

async function optionsQuery(u, q, how) {
  const rfc = String(u.receiver_rfc || '').toUpperCase();
  const generic = rfc === 'XAXX010101000' || rfc === 'XEXX010101000';
  const custs = generic ? [] : (await query(`SELECT id, code, name FROM customers WHERE ${RFC_SQL('rfc')} = $1 ORDER BY id LIMIT 20`, [rfc])).rows;
  const term = String(q || '').trim().slice(0, 60);
  const args = [Number(u.total), u.fecha || null];
  let filter;
  if (how === 'similar') {
    const ors = [];
    const fsk = folioSets(u.serie, u.folio);
    const fk = [...fsk.strong, ...fsk.weak];
    if (fk.length) { args.push(fk); ors.push(FOLIO_HIT_SQL(`$${args.length}`)); }
    args.push(String(u.uuid).toUpperCase()); ors.push(`${SAT_UUID_SQL} = $${args.length}`);
    const tk = generic ? [] : nameTokens(u.receiver_name);
    if (tk.length) {
      const parts = tk.map((t) => { args.push('%' + t + '%'); return `(upper(COALESCE(c.name,'')) || ' ' || upper(COALESCE(c.fiscal_name,''))) LIKE $${args.length}`; });
      ors.push('(' + parts.join(' AND ') + ')');
    }
    ors.push(`(abs(s.total_mxn - $1) <= ${EXT_AMOUNT_TOL} AND abs(s.inv_date - COALESCE($2::date, s.inv_date)) <= 60)`);
    filter = '(' + ors.join(' OR ') + ')';
  } else if (term) {
    args.push('%' + term.replace(/[%_]/g, '') + '%');
    const i = '$' + args.length;
    const num = Number(term.replace(/[,$\s]/g, ''));
    let numSql = '';
    if (Number.isFinite(num) && num > 0) { args.push(num); numSql = ` OR abs(s.total_mxn - $${args.length}) < 1 OR s.id = $${args.length}::numeric`; }
    filter = `(qt.quote_no ILIKE ${i} OR s.sat_no ILIKE ${i} OR s.folio_no ILIKE ${i} OR c.name ILIKE ${i} OR c.fiscal_name ILIKE ${i} OR c.code ILIKE ${i} OR c.rfc ILIKE ${i}${numSql})`;
  } else {
    if (generic) filter = `${RFC_SQL('c.rfc')} IN ('', 'XAXX010101000')`;
    else { args.push(rfc); filter = `${RFC_SQL('c.rfc')} = $${args.length}`; }
    // 같은 RFC 가 아니어도 No. de Folio · SAT 번호가 인보이스 번호/UUID 와 같으면 함께
    const fsk = folioSets(u.serie, u.folio);
    const fk = [...fsk.strong, ...fsk.weak];
    args.push(String(u.uuid).toUpperCase()); const ui = `$${args.length}`;
    filter = `(${filter} OR ${SAT_UUID_SQL} = ${ui}` + (fk.length ? (args.push(fk), ` OR ${FOLIO_HIT_SQL(`$${args.length}`)}`) : '') + ')';
  }
  const rows = (await query(
    `SELECT s.id, to_char(s.inv_date,'YYYY-MM-DD') AS inv_date, s.total_mxn, s.sat_no, s.folio_no, s.status, c.code, c.name, c.rfc,
            ${SAT_UUID_SQL} AS sat_uuid, ${NORM_SQL('s.folio_no')} AS nfolio, ${NORM_SQL('s.sat_no')} AS nsat,
            qt.quote_no, ${RFC_SQL('c.rfc')} AS nrfc, c.fiscal_name,
            abs(s.total_mxn - $1) AS diff, abs(s.inv_date - COALESCE($2::date, s.inv_date)) AS days
       FROM sales_invoices s
       LEFT JOIN customers c ON c.id=s.customer_id
       LEFT JOIN LATERAL (SELECT quote_no FROM quotes WHERE invoice_id=s.id AND deleted_at IS NULL ORDER BY id DESC LIMIT 1) qt ON TRUE
      WHERE s.deleted_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM cfdi_documents d WHERE d.kind='I' AND d.status IN ('pending','stamped','cancel_requested') AND d.env <> 'test'
                          AND (d.sales_invoice_id=s.id OR EXISTS (SELECT 1 FROM cfdi_doc_invoices x WHERE x.cfdi_id=d.id AND x.sales_invoice_id=s.id)))
        AND ${OTHER_UUID_SQL(`'${String(u.uuid).toUpperCase().replace(/[^0-9A-F-]/g, '')}'`)}
        AND ${filter}
      ORDER BY (${SAT_UUID_SQL} = '${String(u.uuid).toUpperCase().replace(/[^0-9A-F-]/g, '')}') DESC NULLS LAST,
               (${NORM_SQL('s.folio_no')} = ANY(ARRAY[${[...folioSets(u.serie, u.folio).strong, ...folioSets(u.serie, u.folio).weak].map((k) => `'${k}'`).join(',') || "''"}]::text[])
                OR ${NORM_SQL('s.sat_no')} = ANY(ARRAY[${[...folioSets(u.serie, u.folio).strong, ...folioSets(u.serie, u.folio).weak].map((k) => `'${k}'`).join(',') || "''"}]::text[])) DESC,
               (abs(s.total_mxn - $1) <= ${EXT_AMOUNT_TOL}) DESC, abs(s.total_mxn - $1) + abs(s.inv_date - COALESCE($2::date, s.inv_date)) * 50, s.id DESC
      LIMIT 40`, args)).rows;
  const sameRfc = (r) => generic ? ['', 'XAXX010101000'].includes(r.nrfc) : r.nrfc === rfc;
  return {
    cfdi: { ...u, total: Number(u.total) },
    customers: custs.map((c) => ({ id: Number(c.id), code: c.code, name: c.name })),
    generic,
    items: rows.map((r) => ({ id: Number(r.id), inv_date: r.inv_date, total_mxn: Number(r.total_mxn), sat_no: r.sat_no, status: r.status, quote_no: r.quote_no,
      customer_code: r.code, customer_name: r.name, customer_fiscal_name: r.fiscal_name, customer_rfc: r.rfc, rfc_ok: sameRfc(r),
      folio_no: r.folio_no,
      folio_match: (() => { const f = folioSets(u.serie, u.folio); const k = [...f.strong, ...f.weak]; return k.includes(r.nfolio) || k.includes(r.nsat); })(),
      uuid_match: r.sat_uuid === String(u.uuid).toUpperCase(), diff: Math.round(Number(r.diff) * 100) / 100, days: Number(r.days) })),
  };
}

export async function resolveUnmatched(id, invoiceIds, user, { force = false } = {}) {
  const u = (await query(`SELECT * FROM cfdi_issued_unmatched WHERE id=$1`, [id])).rows[0];
  if (!u) return { error: 'not_found' };
  if (u.resolved_invoice_id) return { error: 'resolved', note: '이미 연결됐습니다' };
  const ids = [...new Set((Array.isArray(invoiceIds) ? invoiceIds : [invoiceIds]).map(Number).filter((x) => x > 0))];
  if (!ids.length) return { error: 'invoice_required', note: '매출을 고르세요' };
  if (ids.length > 50) return { error: 'too_many', note: '한 번에 50건까지 묶을 수 있습니다' };
  const rfc = String(u.receiver_rfc || '');
  const generic = rfc === 'XAXX010101000' || rfc === 'XEXX010101000';
  const bad = [];
  for (const invId of ids) {
    const inv = (await query(`SELECT s.id, ${RFC_SQL('c.rfc')} AS rfc FROM sales_invoices s LEFT JOIN customers c ON c.id=s.customer_id WHERE s.id=$1 AND s.deleted_at IS NULL`, [invId])).rows[0];
    if (!inv) return { error: 'no_invoice', note: `매출 #${invId} 을(를) 찾지 못했습니다` };
    if (generic ? !['', 'XAXX010101000'].includes(inv.rfc) : inv.rfc !== rfc) bad.push(`#${invId}(${inv.rfc || 'RFC 없음'})`);
  }
  if (bad.length && !force) return { error: 'other_customer', need_confirm: true, note: `매출 고객 RFC 가 CFDI 수신자 RFC(${rfc})와 다릅니다: ${bad.join(', ')}` };
  const r = await linkSatIssued(u.xml, ids, user);
  if (!r.ok) return r;
  await query(`UPDATE cfdi_issued_unmatched SET resolved_invoice_id=$2, resolved_invoice_ids=$3, resolved_by=$4, resolved_at=now() WHERE id=$1`, [id, ids[0], ids, user ? user.userId : null]);
  return { ok: true, cfdi_id: r.cfdi_id, total_mismatch: r.total_mismatch, invoice_ids: ids, quote_no: r.quote_no, erp_total: r.erp_total };
}

// 목록에만 있고 연결 대기 행이 없는 발행분 → 대기 행 만들기(손으로 연결하려고)
export async function ensureUnmatched(uuid) {
  uuid = String(uuid || '').toUpperCase();
  const ex = (await query(`SELECT id FROM cfdi_issued_unmatched WHERE uuid=$1`, [uuid])).rows[0];
  if (ex) return { ok: true, unmatched_id: Number(ex.id) };
  const r = (await query(`SELECT xml FROM cfdi_received WHERE uuid=$1 AND direction='issued' AND tipo='I'`, [uuid])).rows[0];
  if (!r || !r.xml) return { error: 'not_found', note: '발행한 인보이스(Ingreso)를 찾지 못했습니다' };
  const c = parseCfdiXml(r.xml);
  const row = (await query(
    `INSERT INTO cfdi_issued_unmatched (uuid, receiver_rfc, receiver_name, serie, folio, fecha, total, moneda, metodo_pago, xml, reason, candidates)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'manual','{}') ON CONFLICT (uuid) DO UPDATE SET reason=cfdi_issued_unmatched.reason RETURNING id`,
    [uuid, String(c.receptor.Rfc || '').toUpperCase(), c.receptor.Nombre || null, c.serie || null, c.folio || null, c.fecha ? c.fecha.replace('T', ' ') : null,
      Number(c.total), c.moneda || null, c.metodoPago || null, r.xml])).rows[0];
  return { ok: true, unmatched_id: Number(row.id) };
}

// 연결 취소 → 다시 「미연결」로 (자동 연결 안 함)
export async function unlinkIssued(uuid) {
  uuid = String(uuid || '').toUpperCase();
  const d = (await query(`SELECT id, source FROM cfdi_documents WHERE upper(uuid)=$1 AND kind='I' ORDER BY id DESC LIMIT 1`, [uuid])).rows[0];
  if (!d) return { error: 'not_linked', note: '연결된 매출이 없습니다' };
  const xml = (await query(`SELECT xml FROM cfdi_received WHERE uuid=$1 AND xml IS NOT NULL
                            UNION ALL SELECT xml FROM cfdi_issued_unmatched WHERE uuid=$1 LIMIT 1`, [uuid])).rows[0];
  if (d.source === 'sat' && !xml) {
    // XML 원본을 잃지 않도록 문서 파일에서 목록에 먼저 채움
    await backfillIssuedList().catch(() => 0);
  }
  const r = await unlinkSatIssued(Number(d.id));
  if (!r.ok) return r;
  const src = (await query(`SELECT xml FROM cfdi_received WHERE uuid=$1 AND xml IS NOT NULL
                            UNION ALL SELECT xml FROM cfdi_issued_unmatched WHERE uuid=$1 LIMIT 1`, [uuid])).rows[0];
  const c = src ? parseCfdiXml(src.xml) : null;
  await query(
    `INSERT INTO cfdi_issued_unmatched (uuid, receiver_rfc, receiver_name, serie, folio, fecha, total, moneda, metodo_pago, xml, reason, candidates, no_auto)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'unlinked','{}',TRUE)
     ON CONFLICT (uuid) DO UPDATE SET resolved_invoice_id=NULL, resolved_invoice_ids='{}', resolved_by=NULL, resolved_at=NULL, ignored=FALSE, no_auto=TRUE, reason='unlinked'`,
    [uuid, c ? String(c.receptor.Rfc || '').toUpperCase() : null, c ? c.receptor.Nombre || null : null, c ? c.serie || null : null, c ? c.folio || null : null,
      c && c.fecha ? c.fecha.replace('T', ' ') : null, c ? Number(c.total) : 0, c ? c.moneda || null : null, c ? c.metodoPago || null : null, src ? src.xml : '']);
  const un = (await query(`SELECT id FROM cfdi_issued_unmatched WHERE uuid=$1`, [uuid])).rows[0];
  return { ok: true, uuid, invoice_ids: r.invoice_ids, unmatched_id: un ? Number(un.id) : null };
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
  // 다른 프로그램에서 취소된 발행분 → 매출에 연결된 CFDI 도 취소로
  if (cancelled) await query(`UPDATE cfdi_documents SET status='cancelled', cancelled_at=COALESCE(cancelled_at, now())
                               WHERE source='sat' AND upper(uuid)=$1 AND status <> 'cancelled'`, [uuid]);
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
      const r = await svc.query({ from: fmt(req.period_from), to: fmt(req.period_to), requestType: req.request_type, downloadType: req.download_type });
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
        else if (req.download_type === 'issued') { for (const xml of items) { const x = await importIssuedXml(xml, req.id); if (!x.skipped) { imported++; if (x.inserted) inserted++; } } }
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
    await backfillIssuedList().catch(() => 0);
    await rematchOpen().catch(() => null);
    await fillAllLinkedSat().catch(() => null);   // 0379 · 이미 연결된 발행분 번호 채우기
    await backfillExtRep().catch(() => null);      // 0380 · Contpaqi REP 이력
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
