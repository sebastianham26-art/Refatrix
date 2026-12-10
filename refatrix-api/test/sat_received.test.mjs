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
// 2026-12-10 · 연결·연결 취소는 「인보이스 내역 (SAT)」 수정 권한(역할 무관)
const mariaE = await one(`INSERT INTO users (name, role, pin_hash) VALUES ('MariaE','sales','x') RETURNING id`);
await query(`INSERT INTO user_page_access (user_id, page_key, device_req, access) VALUES ($1,'cfdi_received','anywhere','edit')`, [mariaE.id]);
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
assert.deepEqual(made, ['xml', 'issued', 'metadata', 'issued-metadata']);
await query(`UPDATE sat_dl_requests SET created_at = '2026-12-09T18:00:00Z'`);   // 테스트의 「오늘」에 생성 시각 맞춤
assert.deepEqual(await S.scheduleAuto(new Date('2026-12-09T20:00:00Z')), [], '같은 날 두 번 만들지 않음');
const auto = (await query(`SELECT request_type, download_type, to_char(period_from,'YYYY-MM-DD') a, to_char(period_to,'YYYY-MM-DD') b FROM sat_dl_requests ORDER BY id`)).rows;
assert.deepEqual(auto.map((x) => `${x.download_type} ${x.request_type} ${x.a}~${x.b}`), ['received xml 2026-12-05~2026-12-08', 'issued xml 2026-12-05~2026-12-08', 'received metadata 2026-09-10~2026-12-08', 'issued metadata 2026-09-10~2026-12-08']);
await query(`DELETE FROM sat_dl_requests WHERE download_type='issued'`);
ok('요청: 한 달씩 나눔 · 기간 검사 · 자동(매일 최근 4일 받은·발행 XML · 7일마다 90일 받은·발행 메타데이터) · 하루 한 번');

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

// 5) 발행분(Contpaqi 등 다른 프로그램) — SAT 에서 내려받아 매출에 연결
{
  const C = await import('../src/cfdiService.js');
  await query(`UPDATE cfdi_settings SET issuer_rfc='KPM2205119P7', expedition_zip='66603'`);
  const cA = await one(`INSERT INTO customers (code, name, rfc) VALUES ('C-0059','Eduardo Morales','MOPE740712KD6') RETURNING id`);
  const cB = await one(`INSERT INTO customers (code, name, rfc) VALUES ('C-0072','Taller Gemelo','TGE010101AA1') RETURNING id`);
  const cG = await one(`INSERT INTO customers (code, name) VALUES ('C-0100','Mostrador') RETURNING id`);
  const mkInv = async (cust, date, total, sat) => Number((await one(`INSERT INTO sales_invoices (customer_id, inv_date, credit_days, subtotal_mxn, iva_mxn, total_mxn, status, sat_no) VALUES ($1,$2,30,$3,$4,$5,'posted',$6) RETURNING id`,
    [cust, date, Math.round(total / 1.16 * 100) / 100, Math.round((total - total / 1.16) * 100) / 100, total, sat])).id);
  const U = (n) => `725DB30E-312D-450B-B560-${String(n).padStart(12, '0')}`;
  const iBySat = await mkInv(cA.id, '2026-11-03', 3719.98, U(1).toLowerCase());          // ② SAT 번호 = UUID
  const iByRfc = await mkInv(cA.id, '2026-11-10', 500, 'A-1201');                        // ③ RFC·총액·날짜 하나
  const iTw1 = await mkInv(cB.id, '2026-11-15', 1160, 'A-1300'), iTw2 = await mkInv(cB.id, '2026-11-16', 1160, 'A-1301');   // ④ 후보 둘
  const iGen = await mkInv(cG.id, '2026-11-20', 232, 'A-1400');                         // 일반대중 XAXX
  const ix = (uuid, rfc, total, fecha, tipo = 'I', emisor = 'KPM2205119P7') => `<?xml version="1.0" encoding="UTF-8"?><cfdi:Comprobante Version="4.0" Serie="A" Folio="${uuid.slice(-3)}" Fecha="${fecha}T10:00:00" Sello="S" NoCertificado="1" SubTotal="${(total / 1.16).toFixed(2)}" Moneda="MXN" Total="${total.toFixed(2)}" TipoDeComprobante="${tipo}" Exportacion="01" MetodoPago="PPD" FormaPago="99" LugarExpedicion="66603"><cfdi:Emisor Rfc="${emisor}" Nombre="REFATRIX" RegimenFiscal="601"/><cfdi:Receptor Rfc="${rfc}" Nombre="CLIENTE" DomicilioFiscalReceptor="64000" RegimenFiscalReceptor="612" UsoCFDI="G01"/><cfdi:Conceptos><cfdi:Concepto ClaveProdServ="25174203" NoIdentificacion="CL0477" Cantidad="4" ClaveUnidad="H87" Descripcion="TORNILLO" ValorUnitario="1" Importe="1" ObjetoImp="02"/></cfdi:Conceptos><cfdi:Impuestos TotalImpuestosTrasladados="${(total - total / 1.16).toFixed(2)}"/><cfdi:Complemento><tfd:TimbreFiscalDigital Version="1.1" UUID="${uuid}" FechaTimbrado="${fecha}T10:00:10" RfcProvCertif="ABC" SelloCFD="S" NoCertificadoSAT="2" SelloSAT="T"/></cfdi:Complemento></cfdi:Comprobante>`;
  S._setServiceFactory(() => ({
    async query(p) { return { accepted: true, message: '5000', requestId: 'ISS-' + p.downloadType }; },
    async verify() { return { accepted: true, message: '5000', state: 'Finished', packageIds: ['PI1'], cfdiCount: 6 }; },
    async download(pkg) { return { accepted: true, message: '5000', content: Buffer.from(pkg) }; },
  }));
  S._setPackageReader(async () => [
    ix(U(1), 'MOPE740712KD6', 3719.98, '2026-11-03'),
    ix(U(2), 'MOPE740712KD6', 500, '2026-11-12'),
    ix(U(3), 'TGE010101AA1', 1160, '2026-11-15'),
    ix(U(4), 'XAXX010101000', 232, '2026-11-20'),
    ix(U(5), 'MOPE740712KD6', 999, '2026-11-20', 'E'),
    ix(U(6), 'MOPE740712KD6', 77, '2026-11-20', 'I', 'OTR010101AA1'),
  ]);
  await query(`UPDATE sat_dl_requests SET status='downloaded'`);
  const rr = await S.createRequests({ from: '2026-11-01', to: '2026-11-30', downloadType: 'issued' }, { userId: dir.id });
  assert.equal(rr.ok, true);
  assert.equal((await one(`SELECT download_type FROM sat_dl_requests WHERE id=$1`, [rr.ids[0]])).download_type, 'issued');
  for (let i = 0; i < 3; i++) await S.runCycle({ auto: false });
  const req = await one(`SELECT status, imported, new_count FROM sat_dl_requests WHERE id=$1`, [rr.ids[0]]);
  assert.equal(req.status, 'downloaded'); assert.equal(req.new_count, 5);   // 목록에 새로 5건(I 4 · E 1) · 다른 발행자 건너뜀
  const linked = (await query(`SELECT sales_invoice_id, uuid, source, env, status FROM cfdi_documents WHERE source='sat' ORDER BY sales_invoice_id`)).rows;
  assert.deepEqual(linked.map((x) => Number(x.sales_invoice_id)), [iBySat, iByRfc, iGen]);
  assert.ok(linked.every((x) => x.env === 'live' && x.status === 'stamped'));
  const un = (await query(`SELECT uuid, reason, candidates FROM cfdi_issued_unmatched`)).rows;
  assert.equal(un.length, 1); assert.equal(un[0].uuid, U(3)); assert.equal(un[0].reason, 'many_candidates');
  assert.deepEqual(un[0].candidates.map(Number).sort(), [iTw1, iTw2].sort());
  ok('발행분: SAT 번호=UUID 연결 · RFC·총액·날짜 하나면 연결 · 일반대중(XAXX) · 후보 둘이면 미연결 · NC(E)·다른 발행자 건너뜀');

  // 인보이스 출력: 연결된 매출은 ERP 양식 PDF
  let d = await C.invoiceDocs(iBySat);
  assert.equal(d.manual, false); assert.equal(d.active.source, 'sat');
  const g = await C.getFile(d.active.id, 'pdf');
  assert.equal(Buffer.from(g.data.split('base64,')[1], 'base64').slice(0, 5).toString(), '%PDF-');
  // REP·NC·취소 대상 아님
  const cx = await C.cancelDoc(d.active.id, { reason: '02' }, { userId: dir.id });
  assert.equal(cx.error, 'external_doc');
  assert.equal((await C.refreshStatus(d.active.id)).error, 'external_doc');
  ok('연결된 발행분: 인보이스 출력 ERP 양식 · SAT 취소·상태조회 막힘(발행 프로그램에서)');

  // 「매출 찾기」: 같은 RFC 고객의 CFDI 없는 매출 · 견적번호 표시
  await query(`INSERT INTO quotes (quote_no, invoice_id) VALUES ('Q-2026-0311',$1),('Q-2026-0312',$2)`, [iTw1, iTw2]);
  const uid0 = (await one(`SELECT id FROM cfdi_issued_unmatched WHERE uuid=$1`, [U(3)])).id;
  let op = await S.unmatchedOptions(uid0);
  assert.deepEqual(op.customers.map((c) => c.code), ['C-0072']);
  assert.deepEqual(op.items.map((i) => i.quote_no).sort(), ['Q-2026-0311', 'Q-2026-0312']);
  assert.ok(op.items.every((i) => i.rfc_ok && i.diff === 0));
  op = await S.unmatchedOptions(uid0, 'Q-2026-0312');
  assert.deepEqual(op.items.map((i) => i.id), [iTw2]);
  ok('매출 찾기: 같은 RFC 고객 매출(견적번호·금액 차이) · 견적번호 검색');

  // 미연결 손으로 연결
  const uid = (await one(`SELECT id FROM cfdi_issued_unmatched WHERE uuid=$1`, [U(3)])).id;
  let x = await S.resolveUnmatched(uid, iBySat, { userId: dir.id });
  assert.equal(x.error, 'other_customer');
  x = await S.resolveUnmatched(uid, iTw2, { userId: dir.id });
  assert.equal(x.ok, true, JSON.stringify(x));
  assert.equal(Number((await one(`SELECT sales_invoice_id FROM cfdi_documents WHERE uuid=$1`, [U(3)])).sales_invoice_id), iTw2);
  assert.equal((await S.resolveUnmatched(uid, iTw1, { userId: dir.id })).error, 'resolved');
  // 같은 패키지를 다시 받아도 중복 없음
  const before = (await one(`SELECT COUNT(*)::int AS n FROM cfdi_documents WHERE source='sat'`)).n;
  await S.importIssuedXml(ix(U(1), 'MOPE740712KD6', 3719.98, '2026-11-03'));
  assert.equal((await one(`SELECT COUNT(*)::int AS n FROM cfdi_documents WHERE source='sat'`)).n, before);
  ok('미연결: 다른 고객 거절 · 후보로 연결 · 두 번 연결 안 됨 · 다시 받아도 중복 없음');

  // ERP 고객에 RFC 가 없을 때: 검색해서 찾고, 확인 후(force) 연결 · 라우트 · UUID 로 인보이스 보기
  const cN = await one(`INSERT INTO customers (code, name) VALUES ('C-0200','Refaccionaria Sin RFC') RETURNING id`);
  const iN = await mkInv(cN.id, '2026-10-01', 4321, 'A-0901');
  await query(`INSERT INTO quotes (quote_no, invoice_id) VALUES ('Q-2026-0901',$1)`, [iN]);
  const xr = await S.importIssuedXml(ix(U(7), 'SINR010101AA1', 4300, '2026-10-02'));
  assert.equal(xr.unmatched, true);
  const uN = (await one(`SELECT id FROM cfdi_issued_unmatched WHERE uuid=$1`, [U(7)])).id;
  op = await S.unmatchedOptions(uN);
  assert.equal(op.customers.length, 0); assert.equal(op.items.length, 0);
  let z = await call(mau, 'GET', `/api/sat-received/unmatched/${uN}/options?q=${encodeURIComponent('Sin RFC')}`);
  assert.equal(z.code, 200); assert.equal(z.body.items.length, 1);
  assert.equal(z.body.items[0].quote_no, 'Q-2026-0901'); assert.equal(z.body.items[0].rfc_ok, false); assert.equal(z.body.items[0].diff, 21);
  z = await call(mau, 'GET', `/api/sat-received/unmatched/${uN}/options?q=4321`);
  assert.equal(z.body.items.length, 1);
  z = await call(ven, 'GET', `/api/sat-received/unmatched/${uN}/options`);
  assert.equal(z.code, 403);
  z = await call(dir, 'POST', `/api/sat-received/unmatched/${uN}/link`, { invoice_id: iN });
  assert.equal(z.code, 409); assert.equal(z.body.need_confirm, true);
  z = await call(dir, 'POST', `/api/sat-received/unmatched/${uN}/link`, { invoice_id: iN, force: true });
  assert.equal(z.code, 200, JSON.stringify(z.body)); assert.equal(z.body.quote_no, 'Q-2026-0901'); assert.equal(z.body.total_mismatch, true);
  z = await call(mau, 'GET', `/api/sat-received/by-uuid/${U(7).toLowerCase()}/pdf`);
  assert.equal(z.body.erp, true); assert.equal(Buffer.from(z.body.data.split('base64,')[1], 'base64').slice(0, 5).toString(), '%PDF-');
  z = await call(mau, 'GET', `/api/sat-received/by-uuid/${U(5)}/pdf`);
  assert.equal(z.code, 200); assert.ok(!z.body.erp);
  z = await call(mau, 'GET', `/api/sat-received/list?dir=issued&q=SINR010101`);
  assert.equal(z.body.items[0].invoice_id, iN); assert.equal(z.body.items[0].quote_no, 'Q-2026-0901');
  ok('RFC 없는 고객: 검색(이름·금액)으로 찾기 · RFC 다르면 확인 후 연결 · 연결 후 견적번호 표시 · UUID 로 인보이스 보기(ERP 양식/일반)');

  // 여러 매출을 하나의 인보이스로 묶어 연결 → 묶음 합계로 비교 · 묶인 매출 모두 인보이스 출력 · 연결 취소
  const C2 = await import('../src/cfdiService.js');
  const g1 = await mkInv(cA.id, '2026-11-21', 1000, 'A-2001'), g2 = await mkInv(cA.id, '2026-11-22', 2000, 'A-2002'), g3 = await mkInv(cA.id, '2026-11-23', 500, 'A-2003');
  await query(`INSERT INTO quotes (quote_no, invoice_id) VALUES ('Q-2026-2001',$1),('Q-2026-2002',$2),('Q-2026-2003',$3)`, [g1, g2, g3]);
  const xg = await S.importIssuedXml(ix(U(8), 'MOPE740712KD6', 3500, '2026-11-24'));
  assert.equal(xg.unmatched, true, '합계만 맞으면 자동 연결 안 함(하나가 아님)');
  const uG = (await one(`SELECT id FROM cfdi_issued_unmatched WHERE uuid=$1`, [U(8)])).id;
  let w = await call(dir, 'POST', `/api/sat-received/unmatched/${uG}/link`, { invoice_ids: [g1, g2, g3] });
  assert.equal(w.code, 200, JSON.stringify(w.body));
  assert.equal(w.body.total_mismatch, false); assert.equal(w.body.erp_total, 3500);
  assert.equal(w.body.quote_no, 'Q-2026-2001, Q-2026-2002, Q-2026-2003');
  for (const g of [g1, g2, g3]) {
    const dd = await C2.invoiceDocs(g);
    assert.equal(dd.active && dd.active.uuid, U(8)); assert.equal(dd.amount_differs, false); assert.equal(dd.group.length, 3); assert.equal(dd.group_total, 3500);
    assert.ok(await C2.activeInvoiceDoc(query, g), '묶인 매출 모두 CFDI 있음');
  }
  op = await S.unmatchedOptions(uN, 'Q-2026-200');
  assert.equal(op.items.length, 0, '이미 묶인 매출은 후보에 안 나옴');
  w = await call(mau, 'GET', `/api/sat-received/list?dir=issued&q=${U(8).slice(-6)}`);
  assert.equal(w.body.items[0].n_invoices, 3); assert.equal(w.body.items[0].quote_no, 'Q-2026-2001, Q-2026-2002, Q-2026-2003');
  ok('여러 매출 묶어 연결: 합계 비교(금액 일치) · 견적번호 모두 표시 · 묶인 매출 모두 인보이스 출력 · 후보에서 빠짐');

  // 연결 취소
  w = await call(ven, 'POST', `/api/sat-received/issued/${U(8)}/unlink`, {});
  assert.equal(w.code, 403);
  w = await call(dir, 'POST', `/api/sat-received/issued/${U(8)}/unlink`, {});
  assert.equal(w.code, 200, JSON.stringify(w.body)); assert.deepEqual(w.body.invoice_ids.sort(), [g1, g2, g3].sort());
  for (const g of [g1, g2, g3]) assert.equal(await C2.activeInvoiceDoc(query, g), null);
  assert.equal((await one(`SELECT COUNT(*)::int n FROM cfdi_documents WHERE uuid=$1`, [U(8)])).n, 0);
  const back = await one(`SELECT resolved_invoice_id, no_auto FROM cfdi_issued_unmatched WHERE uuid=$1`, [U(8)]);
  assert.equal(back.resolved_invoice_id, null); assert.equal(back.no_auto, true);
  w = await call(mau, 'GET', `/api/sat-received/unmatched`);
  assert.ok(w.body.items.some((i) => i.uuid === U(8)), '미연결 목록으로 돌아옴');
  // 자동 연결됐던 건(SAT 번호=UUID)도 취소 → 다시 받아도 자동 연결 안 함
  w = await call(dir, 'POST', `/api/sat-received/issued/${U(1)}/unlink`, {});
  assert.equal(w.code, 200, JSON.stringify(w.body));
  const again = await S.importIssuedXml(ix(U(1), 'MOPE740712KD6', 3719.98, '2026-11-03'));
  assert.equal(again.held, true);
  assert.equal(await C2.activeInvoiceDoc(query, iBySat), null);
  // 다시 연결 가능
  const uB = (await one(`SELECT id FROM cfdi_issued_unmatched WHERE uuid=$1`, [U(1)])).id;
  w = await call(dir, 'POST', `/api/sat-received/unmatched/${uB}/link`, { invoice_ids: [iBySat] });
  assert.equal(w.code, 200, JSON.stringify(w.body));
  // ERP 발행분은 연결 취소 불가
  const erpDoc = await one(`INSERT INTO cfdi_documents (kind, sales_invoice_id, env, status, idem_key, uuid, source) VALUES ('I',$1,'live','stamped','t-erp','11111111-2222-4333-8444-555555555555','erp') RETURNING id`, [g3]);
  w = await call(dir, 'POST', `/api/sat-received/issued/11111111-2222-4333-8444-555555555555/unlink`, {});
  assert.equal(w.code, 409); assert.equal(w.body.error, 'not_sat');
  // 열람 권한(mau)은 연결 취소 불가 · 수정 권한 영업(mariaE)은 가능
  w = await call(mau, 'POST', `/api/sat-received/issued/${U(1)}/unlink`, {});
  assert.equal(w.code, 403, '열람 권한은 연결 취소 못함');
  w = await call(mariaE, 'GET', '/api/sat-received/meta');
  assert.equal(w.code, 200); assert.equal(w.body.can_link, true, '영업 역할이라도 수정 권한이면 연결 가능');
  ok('연결 취소: 권한 · 묶인 매출 모두 풀림 · 미연결로 돌아감 · 다시 받아도 자동 연결 안 함 · 다시 연결 가능 · ERP 발행분은 불가');

  // 반올림 차이(±1.00): 자동 연결 · 금액 다름 아님
  const r1 = await mkInv(cB.id, '2026-11-26', 4999.99, 'A-3001');
  const xr1 = await S.importIssuedXml(ix(U(9), 'TGE010101AA1', 5000.00, '2026-11-26'));
  assert.equal(xr1.linked, true, JSON.stringify(xr1));
  assert.equal((await one(`SELECT total_mismatch FROM cfdi_documents WHERE uuid=$1`, [U(9)])).total_mismatch, false);
  assert.equal((await C2.invoiceDocs(r1)).amount_differs, false);
  const r2i = await mkInv(cB.id, '2026-11-27', 4990, 'A-3002');
  const xr2 = await S.importIssuedXml(ix(U(10), 'TGE010101AA1', 5000.00, '2026-11-27'));
  assert.equal(xr2.unmatched, true, '1.00 넘게 다르면 자동 연결 안 함');
  ok('반올림 차이 ±1.00: 자동 연결 · 금액 다름 표시 안 함 · 그 이상은 미연결');

  // ERP 고객 RFC 가 비어 있을 때 「매출 찾기」: 이름·법인명 / SAT 번호 = 폴리오 / 금액으로 후보
  const cAl = await one(`INSERT INTO customers (code, name, fiscal_name) VALUES ('C-0300','Refacc. Alma','ALMA ROSA ALCALA NAJERA') RETURNING id`);
  const al1 = await mkInv(cAl.id, '2026-11-05', 19113.00, 'A-0700');      // 이름
  const cOt = await one(`INSERT INTO customers (code, name) VALUES ('C-0301','Mostrador Sur') RETURNING id`);
  const al2 = await mkInv(cOt.id, '2026-11-06', 123.45, '51');              // 폴리오(SAT 번호 칸에 Contpaqi 번호)
  const al3 = await mkInv(cOt.id, '2026-11-04', 17398.70, 'X-1');           // 금액
  const xa = await S.importIssuedXml(ix(U(11), 'AANA581111B97', 17398.70, '2026-11-05').replace('Folio="011"', 'Folio="51"').replace('Nombre="CLIENTE"', 'Nombre="ALMA ROSA ALCALA NAJERA"'));
  assert.equal(xa.unmatched, true, JSON.stringify(xa));
  const uA = (await one(`SELECT id FROM cfdi_issued_unmatched WHERE uuid=$1`, [U(11)])).id;
  const oa = await S.unmatchedOptions(uA);
  assert.equal(oa.mode, 'similar');
  const ids = oa.items.map((i) => i.id);
  assert.ok(ids.includes(al1) && ids.includes(al2) && ids.includes(al3), JSON.stringify(oa.items));
  assert.equal(oa.items.find((i) => i.id === al2).folio_match, true);
  assert.equal(oa.items.find((i) => i.id === al1).customer_fiscal_name, 'ALMA ROSA ALCALA NAJERA');
  assert.equal(oa.items[0].id, al2, '폴리오 일치가 먼저'); assert.equal(oa.items[1].id, al3, '그다음 금액 같은 것');
  const os = await S.unmatchedOptions(uA, 'ALCALA');
  assert.equal(os.mode, 'search'); assert.ok(os.items.some((i) => i.id === al1), '법인명 검색');
  // 자동 연결: SAT 번호 = 폴리오 · 금액 ±1
  const fo = await mkInv(cOt.id, '2026-11-08', 999.99, 'B-77');
  const xf = await S.importIssuedXml(ix(U(12), 'ZZZ010101AA1', 1000.00, '2026-11-09').replace('Folio="012"', 'Folio="77"').replace('Serie="A"', 'Serie="B"'));
  assert.equal(xf.linked, true, JSON.stringify(xf)); assert.equal(xf.how, 'folio');
  ok('RFC 없는 고객: 이름·법인명·폴리오·금액으로 후보 · 법인명 검색 · SAT 번호=폴리오 자동 연결');

  // 매출확정 「No. de Folio」(folio_no) 로 맞추기
  const cQ = await one(`INSERT INTO customers (code, name) VALUES ('C-0400','Taller Folio') RETURNING id`);
  const mk2 = async (date, total, sat, folio) => { const id = await mkInv(cQ.id, date, total, sat); await query(`UPDATE sales_invoices SET folio_no=$2 WHERE id=$1`, [id, folio]); return id; };
  const ixF = (uuid, total, fecha, serie, folio, rfc = 'QQQ010101AA1') => ix(uuid, rfc, total, fecha).replace(/Serie="A" Folio="[^"]*"/, `Serie="${serie}" Folio="${folio}"`);
  // ⓐ Serie+Folio · 금액 달라도 연결(번호가 확실) · 표기 달라도('FPG 006')
  const fA = await mk2('2026-10-10', 800, 'A-5001', 'FPG 006');
  let mf = await S.importIssuedXml(ixF(U(13), 812.5, '2026-10-12', 'FPG', '6'));
  assert.equal(mf.linked, true, JSON.stringify(mf)); assert.equal(mf.how, 'folio');
  assert.equal(Number((await one(`SELECT sales_invoice_id FROM cfdi_documents WHERE uuid=$1`, [U(13)])).sales_invoice_id), fA);
  assert.equal((await one(`SELECT total_mismatch FROM cfdi_documents WHERE uuid=$1`, [U(13)])).total_mismatch, true);
  // ⓑ 같은 Folio 를 적은 매출 여러 건 · 합계가 맞으면 묶음
  const fB1 = await mk2('2026-10-15', 1000, 'A-5002', 'FPG-7'), fB2 = await mk2('2026-10-16', 234.56, 'A-5003', 'fpg7');
  mf = await S.importIssuedXml(ixF(U(14), 1234.56, '2026-10-16', 'FPG', '7'));
  assert.equal(mf.linked, true, JSON.stringify(mf));
  assert.deepEqual((await query(`SELECT x.sales_invoice_id FROM cfdi_doc_invoices x JOIN cfdi_documents d ON d.id=x.cfdi_id WHERE d.uuid=$1 ORDER BY 1`, [U(14)])).rows.map((r) => Number(r.sales_invoice_id)), [fB1, fB2].sort((a, b) => a - b));
  // ⓒ SAT 번호에 이 UUID 가 적힌 매출 두 건 → 묶음
  const fC1 = await mk2('2026-10-20', 100, U(15).toLowerCase(), null), fC2 = await mk2('2026-10-20', 200, ' ' + U(15) + ' ', null);
  mf = await S.importIssuedXml(ixF(U(15), 300, '2026-10-20', 'Z', '1'));
  assert.equal(mf.linked, true); assert.equal(mf.how, 'sat_no');
  assert.equal((await one(`SELECT COUNT(*)::int n FROM cfdi_doc_invoices x JOIN cfdi_documents d ON d.id=x.cfdi_id WHERE d.uuid=$1`, [U(15)])).n, 2);
  // ⓓ 매출 찾기: SAT 번호에 모르는 UUID 가 적힌 매출도 후보 · 다른(알려진) 인보이스 UUID 매출은 제외
  const fD1 = await mk2('2026-10-25', 555, '99999999-9999-4999-8999-999999999999', 'K-1');   // 모르는 UUID
  const fD2 = await mk2('2026-10-25', 555, U(13), 'K-2');                                     // 이미 아는 다른 인보이스 UUID
  mf = await S.importIssuedXml(ixF(U(16), 555, '2026-10-25', 'K', '9'));
  assert.equal(mf.unmatched, true, JSON.stringify(mf));
  const uD = (await one(`SELECT id FROM cfdi_issued_unmatched WHERE uuid=$1`, [U(16)])).id;
  let od = await S.unmatchedOptions(uD);
  const odIds = od.items.map((i) => i.id);
  assert.ok(odIds.includes(fD1), JSON.stringify(od)); assert.ok(!odIds.includes(fD2));
  // ⓔ 나중에 No. de Folio 를 입력 → 「자동 연결 다시」
  await query(`UPDATE sales_invoices SET folio_no='K-9' WHERE id=$1`, [fD1]);
  od = await S.unmatchedOptions(uD);
  assert.equal(od.items[0].id, fD1); assert.equal(od.items[0].folio_match, true); assert.equal(od.items[0].folio_no, 'K-9');
  const rm = await call(dir, 'POST', '/api/sat-received/unmatched/rematch', {});
  assert.equal(rm.code, 200); assert.ok(rm.body.linked >= 1, JSON.stringify(rm.body));
  assert.equal(Number((await one(`SELECT sales_invoice_id FROM cfdi_documents WHERE uuid=$1`, [U(16)])).sales_invoice_id), fD1);
  assert.equal((await one(`SELECT COUNT(*)::int n FROM cfdi_issued_unmatched WHERE uuid=$1`, [U(16)])).n, 0);
  // 연결 취소(no_auto)한 건은 다시 맞추지 않음
  assert.ok(!(await query(`SELECT 1 FROM cfdi_documents WHERE uuid=$1`, [U(8)])).rows.length);
  ok('No. de Folio: Serie+Folio 표기 달라도 연결 · 같은 Folio 여러 매출 합계 맞으면 묶음 · SAT 번호 UUID 여러 건 묶음 · 모르는 UUID 매출 후보 · 자동 연결 다시');

  // 매출확정 「SAT·Folio 저장」 → 그 번호의 미연결 발행분 바로 연결 · SAT 가져온 연결은 번호 수정 허용
  const fE = await mk2('2026-10-28', 3719.98, 'TMP-1', null);
  mf = await S.importIssuedXml(ixF(U(17), 3719.98, '2026-12-09', 'R', '61'));
  assert.equal(mf.unmatched, true, JSON.stringify(mf));
  let sv = await call(dir, 'POST', `/api/sales/${fE}/sat-no`, { sat_no: 'a1ad67db-52a8-4cff-80c3-62de3b71e263', folio_no: '61' });
  assert.equal(sv.code, 200, JSON.stringify(sv.body));
  assert.equal(sv.body.cfdi_linked.length, 1); assert.equal(sv.body.cfdi_linked[0].uuid, U(17));
  assert.equal(Number((await one(`SELECT sales_invoice_id FROM cfdi_documents WHERE uuid=$1`, [U(17)])).sales_invoice_id), fE);
  sv = await call(dir, 'POST', `/api/sales/${fE}/sat-no`, { folio_no: 'R-61' });
  assert.equal(sv.code, 200, 'SAT 에서 가져온 연결은 번호 수정 가능');
  const { invoiceCfdiGuard } = await import('../src/cfdiService.js');
  const gd = await invoiceCfdiGuard(query, fE);
  assert.equal(gd.source, 'sat'); assert.ok(/연결 취소/.test(gd.note));
  // 고객 RFC 로 연결: Contpaqi 가 매출 확정 20일 뒤 발행 · 그 매출에 예전 시험(test) 발행이 있어도 연결
  const cR = await one(`INSERT INTO customers (code, name, rfc) VALUES ('C-0500','Comercializadora Quali','CQR010101AB1') RETURNING id`);
  const sR = await mkInv(cR.id, '2026-11-10', 1538.16, null);
  await query(`INSERT INTO cfdi_documents (kind, sales_invoice_id, env, status, idem_key, uuid, serie, folio, source) VALUES ('I',$1,'test','stamped','t-rfc','36282B3E-8241-4E03-A4EC-B159E031A7ED','R','14','erp')`, [sR]);
  const xR = await S.importIssuedXml(ix(U(18), 'CQR010101AB1', 1538.16, '2026-11-30'));
  assert.equal(xR.linked, true, JSON.stringify(xR)); assert.equal(xR.how, 'rfc_total_date');
  const { invoiceDocs: invDocs } = await import('../src/cfdiService.js');
  const dR = await invDocs(sR);
  assert.equal(dR.active.uuid, U(18), '인보이스 출력은 실제(SAT 가져온) 인보이스 — 시험 발행보다 먼저');
  ok('고객 RFC·금액 연결: 매출 뒤 31일까지 · 시험 발행이 있어도 연결 · 인보이스 출력은 실제 인보이스');

  // 0379 · 연결되면 매출 SAT 번호·Folio 를 실제 인보이스 값으로 채움 (빈칸·TMP·시험 번호만) · 연결 취소하면 다시 비움
  let sv0 = await one(`SELECT sat_no, folio_no FROM sales_invoices WHERE id=$1`, [sR]);
  assert.equal(sv0.sat_no, U(18)); assert.equal(sv0.folio_no, 'A-018');
  const cK = await one(`INSERT INTO customers (code, name, rfc) VALUES ('C-0600','Keep Manual','KMA010101AB1') RETURNING id`);
  const sK = await mkInv(cK.id, '2026-11-12', 4444, 'MANUAL-SAT-9');                 // 손으로 넣은 다른 번호
  await query(`UPDATE sales_invoices SET folio_no='F-9' WHERE id=$1`, [sK]);
  const xK = await S.importIssuedXml(ix(U(19), 'KMA010101AB1', 4444, '2026-11-14'));
  assert.equal(xK.linked, true, JSON.stringify(xK));
  sv0 = await one(`SELECT sat_no, folio_no FROM sales_invoices WHERE id=$1`, [sK]);
  assert.equal(sv0.sat_no, 'MANUAL-SAT-9'); assert.equal(sv0.folio_no, 'F-9', '손으로 넣은 번호는 덮어쓰지 않음');
  // 시험 발행 번호(TMP 아님)가 들어 있던 매출 → 실제 번호로 교체
  const sT = await mkInv(cK.id, '2026-11-15', 777, '11111111-AAAA-4BBB-8CCC-000000000777');
  await query(`INSERT INTO cfdi_documents (kind, sales_invoice_id, env, status, idem_key, uuid, serie, folio, source) VALUES ('I',$1,'test','cancelled','t-fill','11111111-AAAA-4BBB-8CCC-000000000777','R','15','erp')`, [sT]);
  await query(`UPDATE sales_invoices SET folio_no='R-15' WHERE id=$1`, [sT]);
  const xT = await S.importIssuedXml(ix(U(20), 'KMA010101AB1', 777, '2026-11-16'));
  assert.equal(xT.linked, true, JSON.stringify(xT));
  sv0 = await one(`SELECT sat_no, folio_no FROM sales_invoices WHERE id=$1`, [sT]);
  assert.equal(sv0.sat_no, U(20)); assert.equal(sv0.folio_no, 'A-020');
  // 연결 취소 → 채운 값만 비움
  let wu = await call(dir, 'POST', `/api/sat-received/issued/${U(20)}/unlink`, {});
  assert.equal(wu.code, 200);
  sv0 = await one(`SELECT sat_no, folio_no FROM sales_invoices WHERE id=$1`, [sT]);
  assert.equal(sv0.sat_no, null); assert.equal(sv0.folio_no, null);
  // 이미 연결돼 있던 건(0379 이전) → 수집 주기에서 채움
  const C3 = await import('../src/cfdiService.js');
  const sB = await mkInv(cK.id, '2026-11-18', 888, null);
  const xB = await C3.linkSatIssued(ix(U(21), 'KMA010101AB1', 888, '2026-11-18'), [sB], null);
  await query(`UPDATE sales_invoices SET sat_no=NULL, folio_no=NULL WHERE id=$1`, [sB]);
  await query(`UPDATE cfdi_doc_invoices SET fill_checked=FALSE, filled_sat_no=FALSE, filled_folio_no=FALSE WHERE cfdi_id=$1`, [xB.cfdi_id]);
  const fa = await C3.fillAllLinkedSat();
  assert.ok(fa.filled >= 1, JSON.stringify(fa));
  assert.equal((await one(`SELECT sat_no FROM sales_invoices WHERE id=$1`, [sB])).sat_no, U(21));
  assert.equal((await C3.fillAllLinkedSat()).docs, 0, '한 번만');
  // 0380 · Contpaqi 발행 인보이스의 REP 도 ERP 에서 — Contpaqi REP 이력(회차·잔액) 이어받기 · 이중 발행 방지
  {
    const CS = await import('../src/cfdiService.js');
    const cP = await one(`INSERT INTO customers (code, name, rfc, fiscal_name, tax_regime, fiscal_zip, cfdi_use) VALUES ('C-0700','Pago Parcial','PPA010101AB1','PAGO PARCIAL','601','64000','G01') RETURNING id`);
    const acc = await one(`INSERT INTO accounts (name, currency, cfdi_payment_form) VALUES ('BBVA REP','MXN','03') RETURNING id`);
    const sP = await mkInv(cP.id, '2026-11-01', 3000, null);
    const xI = ix(U(30), 'PPA010101AB1', 3000, '2026-11-02');
    const li = await S.importIssuedXml(xI);
    assert.equal(li.linked, true, JSON.stringify(li));
    // Contpaqi 가 11-20 입금 1000 에 REP 1회차(잔액 2000) · 12-06 입금 300 에 REP 2회차(잔액 1700)
    const repX = (uuid, folio, fecha, parc, ant, pag) => `<?xml version="1.0" encoding="UTF-8"?><cfdi:Comprobante xmlns:cfdi="http://www.sat.gob.mx/cfd/4" xmlns:pago20="http://www.sat.gob.mx/Pagos20" Version="4.0" Serie="P" Folio="${folio}" Fecha="${fecha}T12:00:00" SubTotal="0" Moneda="XXX" Total="0" TipoDeComprobante="P" Exportacion="01" LugarExpedicion="66603"><cfdi:Emisor Rfc="KPM2205119P7" Nombre="REFATRIX" RegimenFiscal="601"/><cfdi:Receptor Rfc="PPA010101AB1" Nombre="PAGO PARCIAL" DomicilioFiscalReceptor="64000" RegimenFiscalReceptor="601" UsoCFDI="CP01"/><cfdi:Conceptos><cfdi:Concepto ClaveProdServ="84111506" Cantidad="1" ClaveUnidad="ACT" Descripcion="Pago" ValorUnitario="0" Importe="0" ObjetoImp="01"/></cfdi:Conceptos><cfdi:Complemento><pago20:Pagos Version="2.0"><pago20:Totales MontoTotalPagos="${pag}"/><pago20:Pago FechaPago="${fecha}T12:00:00" FormaDePagoP="03" MonedaP="MXN" Monto="${pag}"><pago20:DoctoRelacionado IdDocumento="${U(30).toLowerCase()}" Serie="A" Folio="030" MonedaDR="MXN" NumParcialidad="${parc}" ImpSaldoAnt="${ant}" ImpPagado="${pag}" ImpSaldoInsoluto="${(ant - pag).toFixed(2)}" ObjetoImpDR="02"/></pago20:Pago></pago20:Pagos><tfd:TimbreFiscalDigital Version="1.1" UUID="${uuid}" FechaTimbrado="${fecha}T12:00:10" RfcProvCertif="ABC" SelloCFD="S" NoCertificadoSAT="2" SelloSAT="T"/></cfdi:Complemento></cfdi:Comprobante>`;
    await S.importIssuedXml(repX(U(31), '901', '2026-11-20', 1, 3000, 1000));
    await S.importIssuedXml(repX(U(32), '902', '2026-12-06', 2, 2000, 300));
    assert.equal((await one(`SELECT COUNT(*)::int n FROM cfdi_ext_rep_docs WHERE doc_uuid=$1`, [U(30)])).n, 2);
    const mkPay = async (date, amt) => { const p = await one(`INSERT INTO sales_payments (customer_id, pay_date, account_id, amount) VALUES ($1,$2,$3,$4) RETURNING id`, [cP.id, date, acc.id, amt]);
      await query(`INSERT INTO sales_payment_allocations (payment_id, invoice_id, amount) VALUES ($1,$2,$3)`, [p.id, sP, amt]); return Number(p.id); };
    const pOld = await mkPay('2026-11-20', 1000), pDone = await mkPay('2026-12-06', 300), pNew = await mkPay('2026-12-08', 500);
    await query(`UPDATE cfdi_settings SET go_live_date='2026-12-01'`);
    // 시험(test) 모드 → Contpaqi 발행분 REP 는 ERP 대상 아님
    const envBak = process.env.FISCALAPI_ENV;
    process.env.FISCALAPI_ENV = 'test';
    let pr = await CS.pendingRep();
    assert.ok(!pr.some((x) => [pOld, pDone, pNew].includes(Number(x.payment_id))), '시험 모드에서는 목록에 없음');
    let pv = await CS.previewRep(pNew);
    assert.equal(pv.plan.docs.length, 0); assert.match(pv.plan.excluded[0].reason, /시험\(test\)/);
    // 운영(live)
    process.env.FISCALAPI_ENV = 'live';
    pr = await CS.pendingRep();
    const ids = pr.map((x) => Number(x.payment_id));
    assert.ok(ids.includes(pNew), JSON.stringify(pr)); assert.ok(!ids.includes(pOld), '시작일 이전 입금 제외'); assert.ok(!ids.includes(pDone), 'Contpaqi REP 이미 발행 제외');
    pv = await CS.previewRep(pNew);
    assert.equal(pv.plan.docs.length, 1, JSON.stringify(pv.plan));
    const d0 = pv.plan.docs[0];
    assert.equal(d0.uuid.toUpperCase(), U(30)); assert.equal(d0.partiality, 3, 'Contpaqi 2회차 다음'); assert.equal(d0.prev_balance, 1700); assert.equal(d0.amount, 500); assert.equal(d0.remaining, 1200);
    pv = await CS.previewRep(pDone);
    assert.equal(pv.plan.docs.length, 0); assert.match(pv.plan.excluded[0].reason, /Contpaqi 에서 이미 REP 발행\(P-902/);
    pv = await CS.previewRep(pOld);
    assert.match(pv.plan.excluded[0].reason, /REP 시작일\(2026-12-01\) 이전/);
    // 0381 · 인보이스 발행 시작일(내일)과 REP 시작일(오늘)을 따로 — REP 시작일이 먼저면 그날 입금부터 ERP
    await query(`UPDATE cfdi_settings SET go_live_date='2026-12-11', rep_ext_from='2026-12-08'`);
    assert.ok((await CS.pendingRep()).some((x) => Number(x.payment_id) === pNew), 'REP 시작일 이후 입금은 인보이스 발행 시작일 전이어도 목록에');
    pv = await CS.previewRep(pNew);
    assert.equal(pv.plan.docs.length, 1, JSON.stringify(pv.plan));
    let sv2 = await call(dir, 'PUT', '/api/cfdi/settings', { expedition_zip: '66603', go_live_date: '2026-12-11', rep_ext_from: '2026-12-09', serie_i: 'R' });
    assert.equal(sv2.code, 200, JSON.stringify(sv2.body));
    sv2 = await call(dir, 'GET', '/api/cfdi/settings');
    assert.equal(sv2.body.settings.rep_ext_from, '2026-12-09'); assert.equal(sv2.body.settings.go_live_date, '2026-12-11');
    assert.ok(!(await CS.pendingRep()).some((x) => Number(x.payment_id) === pNew), 'REP 시작일(12-09) 이전 입금(12-08)은 제외');
    await query(`UPDATE cfdi_settings SET rep_ext_from=NULL, go_live_date='2026-12-01'`);
    // Contpaqi REP 가 취소(메타데이터)되면 그 회차는 빠짐
    await S.applyMetadata({ uuid: U(32), estatus: '0', fechaCancelacion: '2026-12-07T10:00:00' });
    pv = await CS.previewRep(pNew);
    assert.equal(pv.plan.docs[0].partiality, 2); assert.equal(pv.plan.docs[0].prev_balance, 2000);
    // 이전에 받은 REP(목록에만 있던 것)도 이력으로 채움
    await query(`DELETE FROM cfdi_ext_rep_docs WHERE rep_uuid=$1`, [U(31)]);
    assert.equal(await S.backfillExtRep(), 1);
    process.env.FISCALAPI_ENV = envBak;
    await query(`UPDATE cfdi_settings SET go_live_date=NULL`);
    ok('Contpaqi 발행분 REP: 운영+REP 시작일(인보이스 발행 시작일과 따로) 이후 입금만 · Contpaqi REP 회차·잔액 이어받기 · 이미 낸 입금 제외 · 취소 REP 제외 · 시험 모드 제외 · 이전 REP 이력 채움');
  }

  ok('연결 → 매출 SAT 번호·Folio 를 실제 인보이스 값으로(빈칸·시험 번호만, 손 입력은 유지) · 연결 취소하면 비움 · 이전 연결분 한 번 채움');

  ok('매출확정 SAT·Folio 저장 → 바로 연결 · 연결된 매출 번호 수정 가능 · 수정·삭제 막힘 안내는 「연결 취소」');

  // 발행분 연결 탭: 발행 Ingreso 전체 + 상태 · 필터 · 검색
  let L = await call(mau, 'GET', '/api/sat-received/issued-links');
  assert.equal(L.code, 200);
  const cn = L.body.counts;
  assert.equal(cn.all, cn.linked + cn.unmatched + cn.ignored);
  assert.ok(cn.linked >= 4 && cn.unmatched >= 1);
  assert.ok(L.body.items.every((i) => ['linked', 'unmatched', 'ignored'].includes(i.link_status)));
  assert.ok(!L.body.items.some((i) => i.uuid === U(5)), 'NC(E) 는 빠짐');
  const lk8 = L.body.items.find((i) => i.uuid === U(8));
  assert.equal(lk8.link_status, 'unmatched'); assert.equal(lk8.no_auto, true);
  const lk1 = L.body.items.find((i) => i.uuid === U(1));
  assert.equal(lk1.link_status, 'linked'); assert.equal(lk1.invoice_id, iBySat); assert.equal(lk1.doc_source, 'sat');
  L = await call(mau, 'GET', '/api/sat-received/issued-links?status=linked');
  assert.equal(L.body.items.length, cn.linked); assert.ok(L.body.items.every((i) => i.link_status === 'linked'));
  L = await call(mau, 'GET', '/api/sat-received/issued-links?status=unmatched');
  assert.ok(L.body.items.every((i) => i.link_status === 'unmatched'));
  const un10 = L.body.items.find((i) => i.uuid === U(10));
  assert.ok(un10.candidates.some((c) => c.id === r2i) || un10.candidates.length === 0);
  await call(dir, 'POST', `/api/sat-received/unmatched/${un10.unmatched_id}/ignore`, {});
  L = await call(mau, 'GET', '/api/sat-received/issued-links?status=ignored');
  assert.ok(L.body.items.some((i) => i.uuid === U(10)));
  await call(dir, 'POST', `/api/sat-received/unmatched/${un10.unmatched_id}/ignore`, { undo: true });
  L = await call(mau, 'GET', `/api/sat-received/issued-links?q=Q-2026-0901`);
  assert.equal(L.body.items.length, 1); assert.equal(L.body.items[0].uuid, U(7));
  // 목록에만 있고 대기 행 없는 건 → prepare
  await query(`DELETE FROM cfdi_issued_unmatched WHERE uuid=$1`, [U(10)]);
  L = await call(dir, 'POST', `/api/sat-received/issued/${U(10)}/prepare`, {});
  assert.equal(L.code, 200); assert.ok(L.body.unmatched_id > 0);
  ok('발행분 연결 탭: Ingreso 전체 · 상태(연결됨·미연결·무시)·건수 · 무시/해제 · 견적번호 검색 · 대기 행 만들기');

  // 발행한 인보이스 목록
  let y = await call(mau, 'GET', '/api/sat-received/list?dir=issued&from=2026-11-01&to=2026-11-30');
  assert.equal(y.code, 200); assert.equal(y.body.items.length, 15);
  assert.ok(y.body.items.every((i) => i.direction === 'issued'));
  const byU = Object.fromEntries(y.body.items.map((i) => [i.uuid, i]));
  assert.equal(byU[U(1)].invoice_id, iBySat); assert.equal(byU[U(1)].doc_source, 'sat');
  assert.equal(byU[U(3)].invoice_id, iTw2);
  assert.equal(byU[U(5)].tipo, 'E'); assert.equal(byU[U(5)].invoice_id, null);
  assert.equal(byU[U(2)].receiver_rfc, 'MOPE740712KD6');
  y = await call(mau, 'GET', '/api/sat-received/list?from=2026-11-01&to=2026-11-30');
  assert.equal(y.body.items.length, 0, '받은 목록에는 발행분 안 섞임');
  y = await call(mau, 'GET', '/api/sat-received/suppliers?dir=issued&from=2026-11-01&to=2026-11-30');
  assert.ok(y.body.items.some((i) => i.issuer_rfc === 'MOPE740712KD6') && y.body.items.every((i) => i.issuer_rfc !== 'KPM2205119P7'));   // 고객별(수신자)
  y = await call(mau, 'GET', '/api/sat-received/list?dir=issued&q=TGE010101');
  assert.equal(y.body.items.length, 3);
  y = await call(mau, 'GET', '/api/sat-received/list?dir=issued&link=linked&from=2026-11-01&to=2026-11-30');
  assert.equal(y.body.items.length, 9);
  y = await call(mau, 'GET', `/api/sat-received/${byU[U(1)].id}/pdf`);
  assert.equal(y.body.erp, true); assert.equal(Buffer.from(y.body.data.split('base64,')[1], 'base64').slice(0, 5).toString(), '%PDF-');
  y = await call(mau, 'GET', `/api/sat-received/${byU[U(5)].id}/pdf`);
  assert.equal(y.code, 200); assert.ok(!y.body.erp);
  y = await call(mau, 'GET', '/api/sat-received/meta');
  assert.equal(y.body.issued_total, 22); assert.equal(y.body.total, 3);
  ok('발행한 인보이스 목록: I·E 모두 · 받은 목록과 분리 · 매출 연결 표시·필터 · 고객별 · 연결분 PDF 는 ERP 양식');

  // 다른 프로그램에서 취소 → 메타데이터로 목록·연결 CFDI 모두 취소
  await S.applyMetadata({ uuid: U(2), estatus: '0', fechaCancelacion: '2026-11-25T10:00:00' });
  assert.equal((await one(`SELECT sat_status FROM cfdi_received WHERE uuid=$1`, [U(2)])).sat_status, 'cancelado');
  assert.equal((await one(`SELECT status FROM cfdi_documents WHERE uuid=$1`, [U(2)])).status, 'cancelled');
  // 이전 버전에서 연결만 되고 목록에 없던 발행분 → 채움
  await query(`DELETE FROM cfdi_received WHERE uuid IN ($1,$2)`, [U(1), U(3)]);
  assert.equal(await S.backfillIssuedList(), 3);
  assert.equal(await S.backfillIssuedList(), 0);
  assert.equal((await one(`SELECT direction FROM cfdi_received WHERE uuid=$1`, [U(1)])).direction, 'issued');
  ok('발행분 취소(메타데이터) → 목록·매출 CFDI 취소 반영 · 이전 자료 목록 채우기(한 번만)');
}

console.log(`\n받은 CFDI: ${pass} 통과`);
process.exit(0);
