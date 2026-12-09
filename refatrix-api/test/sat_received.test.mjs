// 받은 CFDI(0373) — e.firma 보관 · 요청 흐름 · 저장 · 취소 반영 · 라우트 권한 (실제 PostgreSQL + 가짜 SAT)
//   DATABASE_URL · APP_SECRET_KEY 필요 · 테스트 FIEL: SAT_TEST_FIEL_DIR(f.cer · f.key · 비밀번호 12345678a)
//   실행: node test/sat_received.test.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
process.env.APP_SECRET_KEY = process.env.APP_SECRET_KEY || 'test-master-key-0373-test-master-key';
const { query } = await import('../src/db.js');
const { hashPin } = await import('../src/auth.js');
const S = await import('../src/satDownload.js');
const { buildApp } = await import('../src/server.js');

const one = async (s, a) => (await query(s, a)).rows[0];
let pass = 0; const ok = (m) => { pass++; console.log('  ✓', m); };

const dir = await one(`INSERT INTO users (name, role, pin_hash) VALUES ('Sebastian','director',$1) RETURNING id`, [hashPin('1234')]);
const mau = await one(`INSERT INTO users (name, role, pin_hash) VALUES ('Mauricio','hr_admin','x') RETURNING id`);
const ven = await one(`INSERT INTO users (name, role, pin_hash) VALUES ('Vendedor','sales','x') RETURNING id`);
await query(`INSERT INTO user_page_access (user_id, page_key, device_req, access) VALUES ($1,'cfdi_received','anywhere','view')`, [mau.id]);
await query(`UPDATE cfdi_settings SET issuer_rfc='KPM2205119P7'`);

// 1) e.firma
const FD = process.env.SAT_TEST_FIEL_DIR || '/tmp/fiel2';
const cerB64 = fs.readFileSync(`${FD}/f.cer`).toString('base64'), keyB64 = fs.readFileSync(`${FD}/f.key`).toString('base64');
let r = await S.saveFiel({ cerB64, keyB64, password: 'mal' }, { userId: dir.id }, { expectRfc: 'KPM2205119P7' });
assert.equal(r.error, 'bad_key');
r = await S.saveFiel({ cerB64, keyB64, password: '12345678a' }, { userId: dir.id }, { expectRfc: 'XAXX010101000' });
assert.equal(r.error, 'other_rfc');
r = await S.saveFiel({ cerB64, keyB64, password: '12345678a' }, { userId: dir.id }, { expectRfc: 'KPM2205119P7' });
assert.equal(r.ok, true, JSON.stringify(r));
const raw = await one(`SELECT key_enc, pass_enc FROM sat_fiel WHERE id=1`);
assert.ok(!raw.key_enc.includes(keyB64.slice(0, 40)) && !raw.pass_enc.includes('12345678a'), '암호화 보관');
const st = await S.fielStatus();
assert.equal(st.configured, true); assert.equal(st.rfc, 'KPM2205119P7'); assert.ok(st.days_left > 300);
ok('e.firma: 비밀번호 틀림·다른 RFC 거절 · 등록 시 .key·비밀번호 암호화 보관 · 상태(RFC·만료일)');

// 2) 요청 만들기
r = await S.createRequests({ from: '2026-01-15', to: '2026-03-10', requestType: 'xml' }, { userId: dir.id });
assert.equal(r.ok, true); assert.equal(r.chunks, 3);
const ch = (await query(`SELECT to_char(period_from,'YYYY-MM-DD HH24:MI:SS') a, to_char(period_to,'YYYY-MM-DD HH24:MI:SS') b FROM sat_dl_requests ORDER BY id`)).rows;
assert.deepEqual(ch.map((x) => x.a + '|' + x.b), ['2026-01-15 00:00:00|2026-01-31 23:59:59', '2026-02-01 00:00:00|2026-02-28 23:59:59', '2026-03-01 00:00:00|2026-03-10 23:59:59']);
assert.equal((await S.createRequests({ from: '2026-03-10', to: '2026-01-01' }, null)).error, 'bad_period');
assert.equal((await S.createRequests({ from: '2023-01-01', to: '2026-01-01' }, null)).error, 'too_long');
await query(`DELETE FROM sat_dl_requests`);
const made = await S.scheduleAuto(new Date('2026-12-09T18:00:00Z'));
assert.deepEqual(made, ['xml', 'metadata']);
assert.deepEqual(await S.scheduleAuto(new Date('2026-12-09T20:00:00Z')), [], '같은 날 두 번 만들지 않음');
const auto = (await query(`SELECT request_type, to_char(period_from,'YYYY-MM-DD') a, to_char(period_to,'YYYY-MM-DD') b FROM sat_dl_requests ORDER BY id`)).rows;
assert.deepEqual(auto.map((x) => `${x.request_type} ${x.a}~${x.b}`), ['xml 2026-12-05~2026-12-08', 'metadata 2026-09-10~2026-12-08']);
ok('요청: 한 달씩 나눔 · 기간 검사 · 자동(매일 최근 4일 XML · 7일마다 90일 메타데이터) · 하루 한 번');

// 3) 가짜 SAT 로 한 바퀴씩
const supXml = (uuid, folio, total, tipo = 'I', moneda = 'MXN', tc = null) => `<?xml version="1.0" encoding="UTF-8"?><cfdi:Comprobante xmlns:cfdi="http://www.sat.gob.mx/cfd/4" xmlns:tfd="http://www.sat.gob.mx/TimbreFiscalDigital" Version="4.0" Serie="F" Folio="${folio}" Fecha="2026-12-06T11:20:00" Sello="AAAA" NoCertificado="0001" SubTotal="${(total / 1.16).toFixed(2)}" Moneda="${moneda}"${tc ? ` TipoCambio="${tc}"` : ''} Total="${total.toFixed(2)}" TipoDeComprobante="${tipo}" Exportacion="01" MetodoPago="PPD" FormaPago="99" LugarExpedicion="64000"><cfdi:Emisor Rfc="TRA850101AB1" Nombre="TRANSPORTES DEL NORTE &amp; CIA" RegimenFiscal="601"/><cfdi:Receptor Rfc="KPM2205119P7" Nombre="REFATRIX" DomicilioFiscalReceptor="66603" RegimenFiscalReceptor="601" UsoCFDI="G03"/><cfdi:Conceptos><cfdi:Concepto ClaveProdServ="78101802" Cantidad="1" ClaveUnidad="E48" Descripcion="Flete Monterrey - Mérida" ValorUnitario="${(total / 1.16).toFixed(2)}" Importe="${(total / 1.16).toFixed(2)}" ObjetoImp="02"><cfdi:Impuestos><cfdi:Traslados><cfdi:Traslado Base="${(total / 1.16).toFixed(2)}" Impuesto="002" TipoFactor="Tasa" TasaOCuota="0.160000" Importe="${(total - total / 1.16).toFixed(2)}"/></cfdi:Traslados></cfdi:Impuestos></cfdi:Concepto><cfdi:Concepto ClaveProdServ="78101802" Cantidad="1" ClaveUnidad="E48" Descripcion="Maniobras" ValorUnitario="0" Importe="0" ObjetoImp="01"/></cfdi:Conceptos><cfdi:Impuestos TotalImpuestosRetenidos="12.00" TotalImpuestosTrasladados="${(total - total / 1.16).toFixed(2)}"/><cfdi:Complemento><tfd:TimbreFiscalDigital Version="1.1" UUID="${uuid}" FechaTimbrado="2026-12-06T11:21:00" RfcProvCertif="SAT970701NN3" SelloCFD="AAAA" NoCertificadoSAT="0002" SelloSAT="BBBB"/></cfdi:Complemento></cfdi:Comprobante>`;
const calls = [];
let verifyState = 'InProgress';
S._setServiceFactory(() => ({
  async query(p) { calls.push(['query', p.requestType, p.from, p.to]); return { accepted: true, message: '5000 Solicitud Aceptada', requestId: 'REQ-' + p.requestType }; },
  async verify(id) { calls.push(['verify', id]); return { accepted: true, message: '5000', state: verifyState, packageIds: id === 'REQ-xml' ? ['PK1', 'PK2'] : ['PM1'], cfdiCount: 3 }; },
  async download(pkg) { calls.push(['download', pkg]); return { accepted: true, message: '5000', content: Buffer.from(pkg) }; },
}));
S._setPackageReader(async (content, type) => {
  const pkg = content.toString();
  if (type === 'metadata') return [{ uuid: 'aaaaaaaa-1111-4000-8000-000000000002', estatus: '0', fechaCancelacion: '2026-12-08T10:00:00' }, { uuid: 'aaaaaaaa-1111-4000-8000-000000000001', estatus: '1' }];
  if (pkg === 'PK1') return [supXml('aaaaaaaa-1111-4000-8000-000000000001', '101', 1160), supXml('aaaaaaaa-1111-4000-8000-000000000002', '102', 2320)];
  return [supXml('aaaaaaaa-1111-4000-8000-000000000001', '101', 1160), supXml('aaaaaaaa-1111-4000-8000-000000000003', '103', 116, 'I', 'USD', '18.5'), '<basura/>'];
});
let c = await S.runCycle({ auto: false });
assert.equal(c.ok, true, JSON.stringify(c));
assert.deepEqual((await query(`SELECT status FROM sat_dl_requests ORDER BY id`)).rows.map((x) => x.status), ['accepted', 'accepted']);
c = await S.runCycle({ auto: false });
assert.deepEqual((await query(`SELECT status FROM sat_dl_requests ORDER BY id`)).rows.map((x) => x.status), ['in_progress', 'in_progress']);
verifyState = 'Finished';
c = await S.runCycle({ auto: false });
const rq = (await query(`SELECT request_type, status, imported, new_count, packages_done FROM sat_dl_requests ORDER BY id`)).rows;
assert.deepEqual(rq.map((x) => x.status), ['downloaded', 'downloaded']);
assert.equal(rq[0].new_count, 3); assert.equal(rq[0].imported, 4); assert.deepEqual(rq[0].packages_done, ['PK1', 'PK2']);
const rows = (await query(`SELECT uuid, issuer_name, folio, total, traslados, retenciones, moneda, tipo_cambio, sat_status, cancelled_at, n_items, concept_summary FROM cfdi_received ORDER BY uuid`)).rows;
assert.equal(rows.length, 3);
assert.equal(rows[0].uuid, 'AAAAAAAA-1111-4000-8000-000000000001'); assert.equal(rows[0].issuer_name, 'TRANSPORTES DEL NORTE & CIA');
assert.equal(Number(rows[0].total), 1160); assert.equal(Number(rows[0].traslados), 160); assert.equal(Number(rows[0].retenciones), 12);
assert.equal(rows[0].concept_summary, 'Flete Monterrey - Mérida (+1)');
assert.equal(rows[1].sat_status, 'cancelado'); assert.ok(rows[1].cancelled_at);
assert.equal(rows[2].moneda, 'USD'); assert.equal(Number(rows[2].tipo_cambio), 18.5);
assert.equal(calls.filter((x) => x[0] === 'query').length, 2);
c = await S.runCycle({ auto: false });
assert.equal(calls.filter((x) => x[0] === 'download').length, 3, '끝난 요청은 다시 받지 않음');
ok('가짜 SAT: 요청 → 확인(진행중) → 완료 → 패키지 받기 → XML 저장(UUID 중복 제거 · 깨진 XML 건너뜀) · 메타데이터로 취소 반영 · USD 환율');

// 거절(5004 등)은 닫힘 · 오류는 기록 후 다음 바퀴에 재시도
S._setServiceFactory(() => ({ async query() { return { accepted: false, message: '5004 No se encontró la información' }; }, async verify() { throw new Error('x'); }, async download() { throw new Error('x'); } }));
await S.createRequests({ from: '2026-11-01', to: '2026-11-02' }, null);
await S.runCycle({ auto: false });
const last = await one(`SELECT status, message FROM sat_dl_requests ORDER BY id DESC LIMIT 1`);
assert.equal(last.status, 'rejected'); assert.match(last.message, /5004/);
ok('SAT 거절(5004 결과 없음 등)은 rejected 로 닫고 메시지 보관');

// 4) 라우트
const app = buildApp(); await app.ready();
const tok = (u) => app.jwt.sign({ sub: Number(u.id) });
const call = async (u, method, url, payload) => { const x = await app.inject({ method, url, payload, headers: { authorization: 'Bearer ' + tok(u) } }); return { code: x.statusCode, body: x.json() }; };
let x = await call(ven, 'GET', '/api/sat-received/list');
assert.equal(x.code, 403);
x = await call(mau, 'GET', '/api/sat-received/list?from=2026-12-01&to=2026-12-31');
assert.equal(x.code, 200); assert.equal(x.body.items.length, 3);
assert.equal(x.body.totals.total_i, 1160 + 116 * 18.5);   // 취소 제외 · USD 환산
assert.equal(x.body.totals.n_cancel, 1);
x = await call(mau, 'GET', '/api/sat-received/list?q=103');
assert.equal(x.body.items.length, 1);
x = await call(mau, 'GET', '/api/sat-received/list?status=cancelado');
assert.equal(x.body.items.length, 1);
x = await call(mau, 'GET', '/api/sat-received/suppliers?from=2026-12-01&to=2026-12-31');
assert.equal(x.body.items[0].issuer_rfc, 'TRA850101AB1'); assert.equal(x.body.items[0].n, 3);
const id = (await one(`SELECT id FROM cfdi_received WHERE folio='101'`)).id;
x = await call(mau, 'GET', `/api/sat-received/${id}/xml`);
assert.match(x.body.file_name, /^TRA850101AB1_F-101\.xml$/);
x = await call(mau, 'GET', `/api/sat-received/${id}/pdf`);
assert.equal(x.code, 200); assert.equal(Buffer.from(x.body.data.split('base64,')[1], 'base64').slice(0, 5).toString(), '%PDF-');
if (process.env.CFDI_PDF_OUT) fs.writeFileSync(`${process.env.CFDI_PDF_OUT}/received.pdf`, Buffer.from(x.body.data.split('base64,')[1], 'base64'));
x = await call(mau, 'GET', '/api/sat-received/meta');
assert.equal(x.body.fiel.configured, true); assert.equal(x.body.is_director, false); assert.equal(x.body.total, 3);
assert.ok(!JSON.stringify(x.body).includes('key_enc') && !JSON.stringify(x.body).includes('cer_b64'), '비밀값 안 나감');
x = await call(mau, 'POST', '/api/sat-received/requests', { from: '2026-10-01', to: '2026-10-31' });
assert.equal(x.code, 403);
x = await call(mau, 'POST', '/api/sat-received/fiel', { cer_b64: cerB64, key_b64: keyB64, password: '12345678a' });
assert.equal(x.code, 403);
x = await call(dir, 'POST', '/api/sat-received/requests', { from: '2026-10-01', to: '2026-10-31' });
assert.equal(x.code, 200); assert.equal(x.body.chunks, 1);
x = await call(dir, 'POST', '/api/sat-received/fiel', { cer_b64: cerB64, key_b64: keyB64, password: 'mal' });
assert.equal(x.code, 400); assert.equal(x.body.error, 'bad_key');
x = await call(dir, 'PUT', '/api/sat-received/settings', { auto_enabled: false });
assert.equal(x.body.fiel.auto_enabled, false);
ok('라우트: 권한 없으면 403 · 목록(기간·검색·취소 필터)·합계(USD 환산·취소 제외)·공급업체별 · XML·PDF · 비밀값 비노출 · 요청·e.firma·설정은 디렉터만');

console.log(`\n받은 CFDI: ${pass} 통과`);
process.exit(0);
