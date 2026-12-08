// CFDI(0371) E2E — 실제 PostgreSQL + 가짜 FiscalAPI
//   DATABASE_URL 필요 · 실행: node test/cfdi_e2e.test.mjs
//   흐름: 점검 → 판매 I(PPD) 발행 → 결과 모름 재시도(같은 키) → 입금 2회 REP(분할 1·2) → NC Egreso → 가드 → 취소·상태
import assert from 'node:assert/strict';
process.env.FISCALAPI_API_KEY = 'test_key';
process.env.FISCALAPI_TENANT = 'test_tenant';
process.env.FISCALAPI_ENV = 'test';

const { query, pool } = await import('../src/db.js');
const { _setFetch } = await import('../src/fiscalapi.js');
const S = await import('../src/cfdiService.js');

// ── 가짜 FiscalAPI ─────────────────────────────────────────────
const calls = [];
const seenIdem = new Map();
let failNext = null;   // 'network' | 'reject'
let uuidN = 0;
_setFetch(async (url, opts) => {
  const path = url.replace(/^https:\/\/test\.fiscalapi\.com\//, '');
  const body = opts.body ? JSON.parse(opts.body) : null;
  calls.push({ method: opts.method, path, body, headers: opts.headers });
  assert.equal(opts.headers['X-API-KEY'], 'test_key');
  assert.equal(opts.headers['X-TENANT-KEY'], 'test_tenant');
  const ok = (data) => ({ ok: true, status: 200, text: async () => JSON.stringify({ succeeded: true, data, message: '', details: '', httpStatusCode: 200 }) });
  if (opts.method === 'POST' && path === 'api/v4/invoices') {
    const idem = opts.headers['Idempotency-Key'];
    assert.ok(idem, 'Idempotency-Key 필요');
    if (failNext === 'network') { failNext = null; seenIdem.set(idem, null); throw Object.assign(new Error('socket hang up'), { name: 'Error' }); }
    if (failNext === 'reject') { failNext = null; return { ok: false, status: 400, text: async () => JSON.stringify({ succeeded: false, message: 'CFDI40147 - El campo DomicilioFiscalReceptor no corresponde', details: '' }) }; }
    if (seenIdem.get(idem)) return ok(seenIdem.get(idem));     // 같은 키 → 원래 결과
    uuidN += 1;
    const subtotal = body.typeCode === 'P' ? 0 : body.items.reduce((s, i) => s + Math.round(i.quantity * i.unitPrice * 100) / 100, 0);
    const iva = body.typeCode === 'P' ? 0 : Math.round(body.items.reduce((s, i) => s + Math.round(i.quantity * i.unitPrice * 100) / 100 * 0.16, 0) * 100) / 100;
    const data = { id: 'fa-' + uuidN, uuid: `AAAAAAAA-0000-4000-8000-${String(uuidN).padStart(12, '0')}`, series: body.series, number: body.number,
      subtotal: Math.round(subtotal * 100) / 100, total: Math.round((subtotal + iva) * 100) / 100,
      responses: [{ invoiceId: 'fa-' + uuidN, invoiceUuid: `AAAAAAAA-0000-4000-8000-${String(uuidN).padStart(12, '0')}`, invoiceBase64: Buffer.from('<cfdi:Comprobante/>').toString('base64') }] };
    seenIdem.set(idem, data);
    return ok(data);
  }
  if (opts.method === 'POST' && path === 'api/v4/invoices/pdf') return ok({ base64File: Buffer.from('%PDF-1.4').toString('base64'), fileName: 'x.pdf' });
  if (opts.method === 'POST' && path === 'api/v4/invoices/send') return ok(true);
  if (opts.method === 'DELETE' && path === 'api/v4/invoices') return ok({ invoiceUuids: { x: '201' }, base64CancellationAcknowledgement: Buffer.from('<Acuse/>').toString('base64') });
  if (opts.method === 'POST' && path === 'api/v4/invoices/status') return ok({ status: 'Vigente', cancellationStatus: 'En proceso', cancelableStatus: 'Cancelable con aceptación' });
  if (opts.method === 'GET' && path === 'api/v4/me') return ok({ legalName: 'REFATRIX', tin: 'REF010101AB1', balances: [{ creditType: 'Invoice', available: 99 }] });
  return { ok: false, status: 404, text: async () => '{}' };
});

// ── 기초 데이터 ────────────────────────────────────────────────
const one = async (sql, args) => (await query(sql, args)).rows[0];
const U = await one(`INSERT INTO users (name, role, pin_hash) VALUES ('Maria','sales_support','x') RETURNING id`);
const user = { userId: Number(U.id) };
const acc = await one(`INSERT INTO accounts (name, currency, cfdi_payment_form) VALUES ('BBVA 0123','MXN','03') RETURNING id`);
const cust = await one(`INSERT INTO customers (code, name, rfc, credit_days) VALUES ('C-0312','El Sol del Norte','SON120515AB3',30) RETURNING id`);
const p1 = await one(`INSERT INTO products (code, name, list_price, sat_code) VALUES ('CBKH-28','Rótula inferior',212.30,'25174800') RETURNING id`);
const p2 = await one(`INSERT INTO products (code, name, list_price, sat_code) VALUES ('CLKH-36L','Terminal izq',148.50,NULL) RETURNING id`);
// 인보이스 #1: 2줄 (2,123.00 + 891.00) = 3,014.00 · IVA 482.24 · 4,503.24? → 3,014×0.16=482.24 · 총 3,496.24
const inv = await one(`INSERT INTO sales_invoices (customer_id, inv_date, credit_days, subtotal_mxn, iva_mxn, total_mxn, status, sat_no)
                       VALUES ($1, CURRENT_DATE, 30, 3014.00, 482.24, 3496.24, 'posted', 'TMP-0001') RETURNING id`, [cust.id]);
await query(`INSERT INTO sales_invoice_lines (invoice_id, product_id, qty, list_price, unit_price, line_amount_mxn) VALUES ($1,$2,10,212.30,212.30,2123.00),($1,$3,6,148.50,148.50,891.00)`, [inv.id, p1.id, p2.id]);
const invId = Number(inv.id);

let pass = 0; const ok = (m) => { pass++; console.log('  ✓', m); };

// 1) 설정 없음 · Clave SAT 없음 · 고객 세무정보 없음 → 차단
let pv = await S.previewIngreso(invId, {});
assert.equal(pv.blocking, true);
assert.ok(pv.errors.some((e) => /발행자/.test(e)));
assert.ok(pv.errors.some((e) => /Clave SAT/.test(e)));
assert.ok(pv.errors.some((e) => /Razón social/.test(e)));
assert.equal(pv.method, 'PPD'); assert.equal(pv.form, '99');
ok('점검: 발행자·Clave SAT·세무정보 없으면 차단, 외상 → PPD/99');
let st = await S.stampIngreso(invId, {}, user);
assert.equal(st.error, 'checks_failed');
assert.equal(calls.filter((c) => c.path === 'api/v4/invoices').length, 0);
ok('점검 실패 시 FiscalAPI 호출 없음');

await query(`UPDATE cfdi_settings SET issuer_id='iss-1', issuer_name='REFATRIX', expedition_zip='64000'`);
await query(`UPDATE products SET sat_code='25174800' WHERE id=$1`, [p2.id]);
await query(`UPDATE customers SET fiscal_name='REFACCIONARIA EL SOL DEL NORTE', tax_regime='601', fiscal_zip='64000', cfdi_email='compras@sol.mx' WHERE id=$1`, [cust.id]);
pv = await S.previewIngreso(invId, {});
assert.equal(pv.blocking, false, JSON.stringify(pv.errors));
assert.equal(pv.totals.total, 3496.24);
ok('점검 통과 · CFDI 총액 = ERP 총액 3,496.24');

// 2) 결과 모름(네트워크) → pending → 재시도는 같은 키
failNext = 'network';
st = await S.stampIngreso(invId, {}, user);
assert.equal(st.error, 'unknown_result'); assert.equal(st.retry, true);
let d1 = await one(`SELECT * FROM cfdi_documents WHERE id=$1`, [st.cfdi_id]);
assert.equal(d1.status, 'pending'); assert.equal(d1.serie, 'R'); assert.equal(d1.folio, '1');
const dup = await S.stampIngreso(invId, {}, user);
assert.equal(dup.error, 'checks_failed'); assert.ok(dup.errors.some((e) => /이미 발행된/.test(e)));
ok('결과 모름 → pending 유지 · 그 사이 두 번째 발행 차단');
const r1 = await S.retryDoc(st.cfdi_id, user);
assert.equal(r1.ok, true, JSON.stringify(r1));
const createCalls = calls.filter((c) => c.path === 'api/v4/invoices' && c.method === 'POST');
assert.equal(createCalls.length, 2);
assert.equal(createCalls[0].headers['Idempotency-Key'], createCalls[1].headers['Idempotency-Key']);
assert.deepEqual(createCalls[0].body, createCalls[1].body);
ok('재시도 = 같은 Idempotency-Key · 같은 본문');
const body = createCalls[1].body;
assert.equal(body.typeCode, 'I'); assert.equal(body.paymentMethodCode, 'PPD'); assert.equal(body.paymentFormCode, '99');
assert.equal(body.issuer.id, 'iss-1'); assert.equal(body.issuer.taxCredentials, undefined);
assert.equal(body.recipient.tin, 'SON120515AB3'); assert.equal(body.recipient.zipCode, '64000'); assert.equal(body.recipient.cfdiUseCode, 'G01');
assert.equal(body.expeditionZipCode, '64000'); assert.equal(body.items.length, 2); assert.equal(body.items[0].unitOfMeasurementCode, 'H87');
assert.equal(body.items[0].itemTaxes[0].taxRate, '0.160000');
ok('본문: 발행자 ID만(CSD 없음) · 수신자 값 · H87 · IVA 16%');
const si = await one(`SELECT sat_no, folio_no FROM sales_invoices WHERE id=$1`, [invId]);
d1 = await one(`SELECT * FROM cfdi_documents WHERE id=$1`, [st.cfdi_id]);
assert.equal(d1.status, 'stamped'); assert.equal(si.sat_no, d1.uuid); assert.equal(si.folio_no, 'R-1');
assert.equal(d1.total_mismatch, false);
const files = (await query(`SELECT file_kind FROM cfdi_files WHERE cfdi_id=$1 ORDER BY file_kind`, [d1.id])).rows.map((x) => x.file_kind);
assert.deepEqual(files, ['pdf', 'xml']);
const sif = await one(`SELECT COUNT(*)::int AS n FROM sales_invoice_files WHERE invoice_id=$1`, [invId]);
assert.equal(sif.n, 2);
assert.ok(calls.some((c) => c.path === 'api/v4/invoices/send' && c.body.toEmail === 'compras@sol.mx'));
ok('발행 완료: SAT 번호=UUID · Folio R-1 · XML/PDF 저장(매출 첨부에도) · 메일 발송');

// 3) 가드: SAT 번호 수기 변경·삭제 차단
let g = await S.invoiceCfdiGuard(query, invId);
assert.equal(g.error, 'cfdi_active');
ok('가드: CFDI Vigente 매출 삭제·SAT 번호 수정 차단');

// 4) 입금 2회 → REP 분할 1·2 (NC 사이에)
const pay1 = await one(`INSERT INTO sales_payments (customer_id, pay_date, account_id, amount) VALUES ($1, CURRENT_DATE, $2, 1000) RETURNING id`, [cust.id, acc.id]);
const al1 = await one(`INSERT INTO sales_payment_allocations (payment_id, invoice_id, amount) VALUES ($1,$2,1000) RETURNING id`, [pay1.id, invId]);
let pr = await S.pendingRep();
assert.equal(pr.length, 1); assert.equal(pr[0].rep_amount, 1000); assert.ok(pr[0].deadline.endsWith('-05'));
let rp = await S.previewRep(Number(pay1.id), {});
assert.equal(rp.blocking, false, JSON.stringify(rp.errors)); assert.equal(rp.form, '03');
assert.equal(rp.plan.docs[0].partiality, 1); assert.equal(rp.plan.docs[0].prev_balance, 3496.24); assert.equal(rp.plan.docs[0].remaining, 2496.24);
const rep1 = await S.stampRep(Number(pay1.id), {}, user);
assert.equal(rep1.ok, true, JSON.stringify(rep1));
const repBody = calls.filter((c) => c.path === 'api/v4/invoices' && c.body.typeCode === 'P').pop().body;
assert.equal(repBody.currencyCode, 'XXX'); assert.equal(repBody.recipient.cfdiUseCode, 'CP01');
assert.equal(repBody.payments[0].paymentFormCode, '03'); assert.equal(repBody.payments[0].amount, 1000);
assert.equal(repBody.payments[0].paidInvoices[0].uuid, d1.uuid); assert.equal(repBody.payments[0].paidInvoices[0].number, '1');
assert.equal((await S.pendingRep()).length, 0);
ok('REP #1: 분할 1 · 이전잔액 3,496.24 → 2,496.24 · XXX · CP01 · Forma 03(계좌)');
g = await S.repGuardForPayment(query, Number(pay1.id));
assert.equal(g.error, 'rep_active');
g = await S.repGuardForAllocation(query, Number(al1.id));
assert.equal(g.error, 'rep_active');
ok('가드: REP 나간 입금·반제 삭제 차단');

// NC 100 + IVA 16 = 116 → Egreso
const nc = await one(`INSERT INTO notas_credito (invoice_id, customer_id, concepto, total_mxn, base_mxn, iva_mxn, status) VALUES ($1,$2,'Descuento por pronto pago',116,100,16,'approved') RETURNING id`, [invId, cust.id]);
assert.equal((await S.pendingNc()).length, 1);
let ep = await S.previewEgreso(Number(nc.id), {});
assert.equal(ep.blocking, false, JSON.stringify(ep.errors)); assert.equal(ep.form, '15');
const eg = await S.stampEgreso(Number(nc.id), {}, user);
assert.equal(eg.ok, true, JSON.stringify(eg));
const egBody = calls.filter((c) => c.path === 'api/v4/invoices' && c.body.typeCode === 'E').pop().body;
assert.equal(egBody.relatedInvoices[0].relationshipTypeCode, '01'); assert.equal(egBody.relatedInvoices[0].uuid, d1.uuid);
assert.equal(egBody.recipient.cfdiUseCode, 'G02'); assert.equal(egBody.paymentMethodCode, 'PUE'); assert.equal(egBody.series, 'NC');
const ncRow = await one(`SELECT cfdi_uuid FROM notas_credito WHERE id=$1`, [nc.id]);
assert.equal(ncRow.cfdi_uuid, eg.uuid);
assert.equal((await S.egresoGuardForNc(query, Number(nc.id))).error, 'egreso_active');
ok('Egreso: 01 관계 · G02 · PUE/15 · NC 에 UUID 기록 · NC 취소 가드');

const pay2 = await one(`INSERT INTO sales_payments (customer_id, pay_date, account_id, amount) VALUES ($1, CURRENT_DATE, $2, 2380.24) RETURNING id`, [cust.id, acc.id]);
await query(`INSERT INTO sales_payment_allocations (payment_id, invoice_id, amount) VALUES ($1,$2,2380.24)`, [pay2.id, invId]);
rp = await S.previewRep(Number(pay2.id), {});
assert.equal(rp.plan.docs[0].partiality, 2);
assert.equal(rp.plan.docs[0].prev_balance, 2380.24);   // 3,496.24 − 1,000 − 116
assert.equal(rp.plan.docs[0].remaining, 0);
const rep2 = await S.stampRep(Number(pay2.id), {}, user);
assert.equal(rep2.ok, true);
ok('REP #2: 분할 2 · 이전잔액 = 총액 − REP1 − Egreso = 2,380.24 → 0');

// 5) 취소: 연결 문서가 살아 있으면 원 인보이스 취소 불가
let cx = await S.cancelDoc(Number(d1.id), { reason: '02' }, user);
assert.equal(cx.error, 'related_active');
ok('취소: REP·Egreso 가 살아 있으면 원 인보이스 취소 거부');
cx = await S.cancelDoc(rep2.cfdi_id, { reason: '01' }, user);
assert.equal(cx.error, 'replacement_required');
cx = await S.cancelDoc(rep2.cfdi_id, { reason: '02' }, user);
assert.equal(cx.ok, true); assert.equal(cx.status, 'cancel_requested');
const ack = await one(`SELECT COUNT(*)::int AS n FROM cfdi_files WHERE cfdi_id=$1 AND file_kind='ack'`, [rep2.cfdi_id]);
assert.equal(ack.n, 1);
ok('REP 취소 요청 → cancel_requested · 접수증 저장');
assert.equal((await S.repGuardForPayment(query, Number(pay2.id))).error, 'rep_active');
await query(`UPDATE cfdi_documents SET status='cancelled' WHERE id=$1`, [rep2.cfdi_id]);
assert.equal(await S.repGuardForPayment(query, Number(pay2.id)), null);
assert.equal((await S.pendingRep()).length, 1);
ok('REP 취소 확정 → 입금 삭제 가능 · 다시 REP 미발행 목록');

// 6) 확정 실패(4xx) → error · 안내
await query(`UPDATE customers SET fiscal_zip='99999' WHERE id=$1`, [cust.id]);
const inv2 = await one(`INSERT INTO sales_invoices (customer_id, inv_date, credit_days, subtotal_mxn, iva_mxn, total_mxn, status) VALUES ($1, CURRENT_DATE, 0, 100, 16, 116, 'posted') RETURNING id`, [cust.id]);
await query(`INSERT INTO sales_invoice_lines (invoice_id, product_id, qty, list_price, unit_price, line_amount_mxn) VALUES ($1,$2,3,33.33,33.33,100)`, [inv2.id, p1.id]);
pv = await S.previewIngreso(Number(inv2.id), { method: 'PUE' });
assert.equal(pv.method, 'PUE'); assert.equal(pv.form, '03');
const pueBody = (await (async () => { failNext = 'reject'; return S.stampIngreso(Number(inv2.id), { method: 'PUE', form: '03' }, user); })());
assert.equal(pueBody.error, 'stamp_failed'); assert.ok(pueBody.hints.some((h) => /CP fiscal/.test(h)));
const errDoc = await one(`SELECT status, request_json FROM cfdi_documents WHERE id=$1`, [pueBody.cfdi_id]);
assert.equal(errDoc.status, 'error');
assert.equal(errDoc.request_json.items[0].unitPrice, 33.333333);   // 3×33.33=99.99 ≠ 100 → 6자리 단가
assert.equal(errDoc.request_json.paymentMethodCode, 'PUE'); assert.equal(errDoc.request_json.paymentFormCode, '03');
ok('SAT 거부 → error · 한국어 힌트 · 라인금액 재현 6자리 단가');
const again = await S.stampIngreso(Number(inv2.id), { method: 'PUE', form: '03' }, user);
assert.equal(again.ok, true);
const pueDoc = await one(`SELECT folio FROM cfdi_documents WHERE id=$1`, [again.cfdi_id]);
assert.equal(pueDoc.folio, '3');   // 2 는 실패로 건너뜀
assert.equal((await S.pendingSales()).find((x) => Number(x.id) === Number(inv2.id)), undefined);
ok('실패 뒤 재발행 = 새 Folio · PUE 는 REP 대상 아님');

// 7) 금액 불일치(디렉터가 IVA 를 16%가 아니게 수정) → 차단
const inv3 = await one(`INSERT INTO sales_invoices (customer_id, inv_date, credit_days, subtotal_mxn, iva_mxn, total_mxn, status) VALUES ($1, CURRENT_DATE, 0, 100, 15, 115, 'posted') RETURNING id`, [cust.id]);
await query(`INSERT INTO sales_invoice_lines (invoice_id, product_id, qty, list_price, unit_price, line_amount_mxn) VALUES ($1,$2,1,100,100,100)`, [inv3.id, p1.id]);
pv = await S.previewIngreso(Number(inv3.id), { method: 'PUE', form: '01' });
assert.ok(pv.blocking && pv.errors.some((e) => /16%/.test(e)));
ok('IVA 가 16%가 아닌 매출 → 발행 차단');

// 8) RFC 없는 고객 → XAXX010101000 · 616 · S01 · CP=발행지
const c2 = await one(`INSERT INTO customers (code, name) VALUES ('C-0999','Taller Pepe') RETURNING id`);
const inv4 = await one(`INSERT INTO sales_invoices (customer_id, inv_date, credit_days, subtotal_mxn, iva_mxn, total_mxn, status) VALUES ($1, CURRENT_DATE, 0, 100, 16, 116, 'posted') RETURNING id`, [c2.id]);
await query(`INSERT INTO sales_invoice_lines (invoice_id, product_id, qty, list_price, unit_price, line_amount_mxn) VALUES ($1,$2,1,100,100,100)`, [inv4.id, p1.id]);
const gen = await S.stampIngreso(Number(inv4.id), { method: 'PUE', form: '01' }, user);
assert.equal(gen.ok, true, JSON.stringify(gen));
const genBody = calls.filter((c) => c.path === 'api/v4/invoices' && c.body.typeCode === 'I').pop().body;
assert.equal(genBody.recipient.tin, 'XAXX010101000'); assert.equal(genBody.recipient.taxRegimeCode, '616');
assert.equal(genBody.recipient.cfdiUseCode, 'S01'); assert.equal(genBody.recipient.zipCode, '64000'); assert.equal(genBody.recipient.legalName, 'TALLER PEPE');
ok('RFC 없는 고객: XAXX010101000 · 616 · S01 · 이름=고객명 · CP=발행지');

// 9) 대체 발행(04) → 원본 01 취소
const inv5 = await one(`INSERT INTO sales_invoices (customer_id, inv_date, credit_days, subtotal_mxn, iva_mxn, total_mxn, status) VALUES ($1, CURRENT_DATE, 0, 100, 16, 116, 'posted') RETURNING id`, [cust.id]);
await query(`UPDATE customers SET fiscal_zip='64000' WHERE id=$1`, [cust.id]);
await query(`INSERT INTO sales_invoice_lines (invoice_id, product_id, qty, list_price, unit_price, line_amount_mxn) VALUES ($1,$2,1,100,100,100)`, [inv5.id, p1.id]);
const o5 = await S.stampIngreso(Number(inv5.id), { method: 'PUE', form: '03' }, user);
const n5 = await S.stampIngreso(Number(inv5.id), { method: 'PUE', form: '03', replace: true }, user);
assert.equal(n5.ok, true, JSON.stringify(n5));
const rb = calls.filter((c) => c.path === 'api/v4/invoices' && c.body.typeCode === 'I').pop().body;
assert.equal(rb.relatedInvoices[0].relationshipTypeCode, '04'); assert.equal(rb.relatedInvoices[0].uuid, o5.uuid);
assert.equal((await one(`SELECT sat_no FROM sales_invoices WHERE id=$1`, [inv5.id])).sat_no, n5.uuid);
const c5 = await S.cancelDoc(o5.cfdi_id, { reason: '01' }, user);
assert.equal(c5.ok, true);
const cancelCall = calls.filter((c) => c.method === 'DELETE').pop().body;
assert.equal(cancelCall.cancellationReasonCode, '01'); assert.equal(cancelCall.replacementUuid, n5.uuid);
ok('대체 발행: 새 CFDI 에 04 연결 · SAT 번호 새 UUID · 원본 01 취소(대체 UUID 자동)');

// 9b) PRO 판촉물 줄(0원)은 CFDI 품목에서 빠지고 · 금액이 있으면 차단 · Clave SAT 없어도 됨
const pro = await one(`INSERT INTO products (code, name, list_price, sat_code) VALUES ('PRO-GORRA','Gorra CTR',NULL,NULL) RETURNING id`);
const inv6 = await one(`INSERT INTO sales_invoices (customer_id, inv_date, credit_days, subtotal_mxn, iva_mxn, total_mxn, status) VALUES ($1, CURRENT_DATE, 0, 100, 16, 116, 'posted') RETURNING id`, [cust.id]);
await query(`INSERT INTO sales_invoice_lines (invoice_id, product_id, qty, list_price, unit_price, line_amount_mxn) VALUES ($1,$2,1,100,100,100),($1,$3,2,0,0,0)`, [inv6.id, p1.id, pro.id]);
pv = await S.previewIngreso(Number(inv6.id), { method: 'PUE', form: '01' });
assert.equal(pv.blocking, false, JSON.stringify(pv.errors));
assert.ok(pv.checks.some((c) => /판촉물\(PRO\) 1줄/.test(c.msg)));
const s6 = await S.stampIngreso(Number(inv6.id), { method: 'PUE', form: '01' }, user);
assert.equal(s6.ok, true);
const b6 = calls.filter((c) => c.path === 'api/v4/invoices' && c.body.typeCode === 'I').pop().body;
assert.equal(b6.items.length, 1); assert.equal(b6.items[0].itemSku, 'CBKH-28');
const inv7 = await one(`INSERT INTO sales_invoices (customer_id, inv_date, credit_days, subtotal_mxn, iva_mxn, total_mxn, status) VALUES ($1, CURRENT_DATE, 0, 110, 17.6, 127.6, 'posted') RETURNING id`, [cust.id]);
await query(`INSERT INTO sales_invoice_lines (invoice_id, product_id, qty, list_price, unit_price, line_amount_mxn) VALUES ($1,$2,1,100,100,100),($1,$3,1,10,10,10)`, [inv7.id, p1.id, pro.id]);
pv = await S.previewIngreso(Number(inv7.id), { method: 'PUE', form: '01' });
assert.ok(pv.blocking && pv.errors.some((e) => /PRO/.test(e)));
const inv8 = await one(`INSERT INTO sales_invoices (customer_id, inv_date, credit_days, subtotal_mxn, iva_mxn, total_mxn, status) VALUES ($1, CURRENT_DATE, 0, 0, 0, 0, 'posted') RETURNING id`, [cust.id]);
await query(`INSERT INTO sales_invoice_lines (invoice_id, product_id, qty, list_price, unit_price, line_amount_mxn) VALUES ($1,$2,3,0,0,0)`, [inv8.id, pro.id]);
assert.equal((await S.pendingSales()).some((x) => Number(x.id) === Number(inv8.id)), false);
ok('PRO 판촉물: 0원 줄은 CFDI 에서 제외 · 금액 있으면 차단 · PRO 만 있는 0원 매출은 미발행 목록 제외');

// 10) 목록·KPI
const list = await S.listDocs({});
assert.ok(list.length >= 7);
const k = await S.kpis();
assert.ok(k.month_stamped >= 5);
const idoc = await S.invoiceDocs(invId);
assert.equal(idoc.reps.length, 2); assert.equal(idoc.active.kind, 'I');
ok('목록 · KPI · 인보이스 세부(REP 2줄)');

console.log(`\nCFDI E2E: ${pass} 통과`);
await pool.end();
