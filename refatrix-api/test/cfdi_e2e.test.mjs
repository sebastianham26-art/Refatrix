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
const { _setTransport } = await import('../src/cfdiMail.js');
const { parseCfdiXml } = await import('../src/cfdiPdf.js');
const mails = [];
_setTransport({ verify: async () => true, sendMail: async (m) => { mails.push(m); return { messageId: '<t' + mails.length + '@x>' }; } });

// 가짜 PAC 가 돌려줄 타임브라도 XML(본문에서 만든다 — ERP 인쇄본 생성 시험용)
const xa = (s) => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
function fakeXml(body, uuid, sub, iva) {
  const r2 = (n) => (Math.round(n * 100) / 100).toFixed(2);
  const items = (body.items || []).map((i) => {
    const imp = Math.round(i.quantity * i.unitPrice * 100) / 100;
    return `<cfdi:Concepto ClaveProdServ="${i.itemCode}" NoIdentificacion="${xa(i.itemSku || '')}" Cantidad="${i.quantity}" ClaveUnidad="${i.unitOfMeasurementCode}" Descripcion="${xa(i.description)}" ValorUnitario="${i.unitPrice}" Importe="${r2(imp)}" ObjetoImp="${i.taxObjectCode || '02'}"><cfdi:Impuestos><cfdi:Traslados><cfdi:Traslado Base="${r2(imp)}" Impuesto="002" TipoFactor="Tasa" TasaOCuota="0.160000" Importe="${r2(imp * 0.16)}"/></cfdi:Traslados></cfdi:Impuestos></cfdi:Concepto>`;
  }).join('');
  const rel = (body.relatedInvoices || []).map((r) => `<cfdi:CfdiRelacionados TipoRelacion="${r.relationshipTypeCode}"><cfdi:CfdiRelacionado UUID="${r.uuid}"/></cfdi:CfdiRelacionados>`).join('');
  const pagos = body.typeCode === 'P' ? `<cfdi:Complemento><pago20:Pagos Version="2.0"><pago20:Totales MontoTotalPagos="${(body.complement && body.complement.payment ? [body.complement.payment] : []).reduce((a, p) => a + p.amount, 0)}"/>${(body.complement && body.complement.payment ? [body.complement.payment] : []).map((p) => `<pago20:Pago FechaPago="${p.paymentDate}" FormaDePagoP="${p.paymentFormCode}" MonedaP="MXN" Monto="${p.amount}">${(p.paidInvoices || []).map((d) => `<pago20:DoctoRelacionado IdDocumento="${d.uuid}" Serie="${d.series}" Folio="${d.number}" NumParcialidad="${d.partialityNumber}" ImpSaldoAnt="${d.previousBalance}" ImpPagado="${d.paymentAmount}" ImpSaldoInsoluto="${d.remainingBalance}"/>`).join('')}</pago20:Pago>`).join('')}</pago20:Pagos>` : '<cfdi:Complemento>';
  return `<?xml version="1.0" encoding="utf-8"?><cfdi:Comprobante Version="4.0" Serie="${body.series}" Folio="${body.number}" Fecha="${body.date}" Sello="SELLOCFD${uuid.slice(-6)}xyz12345" NoCertificado="00001000000728289117" SubTotal="${r2(sub)}" Moneda="${body.currencyCode}" Total="${r2(sub + iva)}" TipoDeComprobante="${body.typeCode}" Exportacion="01"${body.paymentMethodCode ? ` MetodoPago="${body.paymentMethodCode}"` : ''}${body.paymentFormCode ? ` FormaPago="${body.paymentFormCode}"` : ''} LugarExpedicion="${body.expeditionZipCode}">${rel}<cfdi:Emisor Rfc="KPM2205119P7" Nombre="REFATRIX" RegimenFiscal="601"/><cfdi:Receptor Rfc="${body.recipient.tin}" Nombre="${xa(body.recipient.legalName)}" DomicilioFiscalReceptor="${body.recipient.zipCode}" RegimenFiscalReceptor="${body.recipient.taxRegimeCode}" UsoCFDI="${body.recipient.cfdiUseCode}"/><cfdi:Conceptos>${items}</cfdi:Conceptos>${body.typeCode === 'P' ? '' : `<cfdi:Impuestos TotalImpuestosTrasladados="${r2(iva)}"/>`}${pagos}<tfd:TimbreFiscalDigital Version="1.1" UUID="${uuid}" FechaTimbrado="${body.date}" RfcProvCertif="ICA050422AA6" SelloCFD="SELLOCFD${uuid.slice(-6)}xyz12345" NoCertificadoSAT="00001000000718099104" SelloSAT="SELLOSAT${uuid.slice(-6)}"/></cfdi:Complemento></cfdi:Comprobante>`;
}

// ── 가짜 FiscalAPI ─────────────────────────────────────────────
const calls = [];
const seenIdem = new Map();
let failNext = null;   // 'network' | 'reject'
let uuidN = 0;
const extList = [], extXml = {};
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
      responses: [{ invoiceId: 'fa-' + uuidN, invoiceUuid: `AAAAAAAA-0000-4000-8000-${String(uuidN).padStart(12, '0')}`, invoiceBase64: Buffer.from(fakeXml(body, `AAAAAAAA-0000-4000-8000-${String(uuidN).padStart(12, '0')}`, subtotal, iva)).toString('base64') }] };
    seenIdem.set(idem, data);
    return ok(data);
  }
  if (!opts.method || opts.method === 'GET') {
    const lm = /^api\/v4\/invoices\?PageNumber=(\d+)/.exec(path);
    if (lm) { const pg = Number(lm[1]); return ok({ items: extList.slice((pg - 1) * 50, pg * 50), pageNumber: pg }); }
    const xm = /^api\/v4\/invoices\/([^/]+)\/xml$/.exec(path);
    if (xm && extXml[decodeURIComponent(xm[1])]) return ok({ base64File: Buffer.from(extXml[decodeURIComponent(xm[1])]).toString('base64') });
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
{ // Prefactura: 발행이 막히는 상태면 만들지 않음
  const dr = await S.draftIngresoPdf(invId, {});
  assert.equal(dr.error, 'checks_failed'); assert.match(dr.note, /Clave SAT|SAT/);
  ok('Prefactura: 발행이 막히는 상태(Clave SAT 없음)면 만들지 않음');
}

await query(`UPDATE cfdi_settings SET issuer_id='iss-1', issuer_name='REFATRIX', expedition_zip='64000'`);
await query(`UPDATE products SET sat_code='25174800' WHERE id=$1`, [p2.id]);
await query(`UPDATE customers SET fiscal_name='REFACCIONARIA EL SOL DEL NORTE', tax_regime='601', fiscal_zip='64000', cfdi_email='compras@sol.mx', ship_address='Av. Colón 100, Monterrey NL 64000' WHERE id=$1`, [cust.id]);
await query(`UPDATE cfdi_settings SET mail_from='facturacion@refatrix.com.mx', mail_bcc='archivo@refatrix.com.mx', inquiry_whatsapp='+52 81 1111 2222'`);
await query(`UPDATE users SET wa_phone='8112345678' WHERE id=$1`, [U.id]);
await query(`UPDATE sales_invoices SET seller_id=$1, due_date=CURRENT_DATE + 30 WHERE id=$2`, [U.id, inv.id]);
await query(`INSERT INTO quotes (quote_no, customer_id, status, invoice_id, customer_po_no) VALUES ('Q-2026-0099', $1, 'converted', $2, 'OC-77')`, [cust.id, inv.id]);
pv = await S.previewIngreso(invId, {});
assert.equal(pv.blocking, false, JSON.stringify(pv.errors));
assert.equal(pv.totals.total, 3496.24);
assert.deepEqual(pv.oc, { quote_no: 'Q-2026-0099', customer_po: 'OC-77' });
{ // Prefactura: 저장·번호 소모 없음 · 같은 금액 · OC 입력값
  const before = await one(`SELECT (SELECT COUNT(*)::int FROM cfdi_documents) AS n, (SELECT next_folio_i FROM cfdi_settings) AS f`);
  const nCalls = calls.length;
  const dr = await S.draftIngresoPdf(invId, { customer_po: 'PO-DRAFT-1' });
  assert.equal(dr.ok, true, JSON.stringify(dr));
  assert.equal(dr.serie, 'R'); assert.equal(dr.folio, String(before.f)); assert.equal(dr.total, 3496.24);
  assert.match(dr.file_name, /^Prefactura_R-\d+_C-0312\.pdf$/);
  const b = Buffer.from(dr.data.split('base64,')[1], 'base64');
  assert.equal(b.slice(0, 5).toString(), '%PDF-');
  if (process.env.CFDI_PDF_OUT) (await import('node:fs')).writeFileSync(`${process.env.CFDI_PDF_OUT}/e2e_draft.pdf`, b);
  const after = await one(`SELECT (SELECT COUNT(*)::int FROM cfdi_documents) AS n, (SELECT next_folio_i FROM cfdi_settings) AS f`);
  assert.deepEqual(after, before, '문서·번호 그대로');
  assert.equal(calls.length, nCalls, 'FiscalAPI 호출 없음');
  ok('Prefactura PDF: 발행 본문과 같은 금액 · 다음 번호(provisional) · 저장/번호 소모/PAC 호출 없음');
}
ok('점검 통과 · CFDI 총액 = ERP 총액 3,496.24');

// 2) 결과 모름(네트워크) → pending → 재시도는 같은 키
failNext = 'network';
st = await S.stampIngreso(invId, { customer_po: ' PO 5521 ' }, user);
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
assert.equal(d1.status, 'stamped');
// 2026-12-10 · 발행해도 매출 SAT 번호·Folio 는 그대로(Contpaqi 발행 후 손으로 입력하는 절차) — 자동 입력은 설정 + live 일 때만
assert.equal(si.sat_no, 'TMP-0001'); assert.equal(si.folio_no, null);
assert.equal(d1.total_mismatch, false);
const files = (await query(`SELECT file_kind FROM cfdi_files WHERE cfdi_id=$1 ORDER BY file_kind`, [d1.id])).rows.map((x) => x.file_kind);
assert.deepEqual(files, ['pdf', 'xml']);
const sif = await one(`SELECT COUNT(*)::int AS n FROM sales_invoice_files WHERE invoice_id=$1`, [invId]);
assert.equal(sif.n, 2);
assert.equal(d1.quote_no, 'Q-2026-0099'); assert.equal(d1.customer_po, 'PO 5521');
assert.equal((await S.draftIngresoPdf(invId, {})).error, 'already_stamped');
assert.ok(d1.pdf_built_at, 'ERP 인쇄본 생성');
assert.ok(!calls.some((c) => c.path === 'api/v4/invoices/pdf'), 'FiscalAPI PDF 안 씀');
assert.ok(!calls.some((c) => c.path === 'api/v4/invoices/send'), 'FiscalAPI 메일 안 씀');
const pdfRow = await one(`SELECT file_data FROM cfdi_files WHERE cfdi_id=$1 AND file_kind='pdf'`, [d1.id]);
const pdfBuf = Buffer.from(pdfRow.file_data.split('base64,')[1], 'base64');
assert.equal(pdfBuf.slice(0, 5).toString(), '%PDF-'); assert.ok(pdfBuf.length > 4000);
assert.equal(mails.length, 1);
assert.deepEqual(mails[0].to, ['compras@sol.mx']); assert.deepEqual(mails[0].bcc, ['archivo@refatrix.com.mx']);
assert.equal(mails[0].from.address, 'facturacion@refatrix.com.mx');
assert.match(mails[0].subject, /^Factura R-1 · REFATRIX \[PRUEBA\]$/);
assert.deepEqual(mails[0].attachments.map((a) => a.contentType), ['application/pdf', 'application/xml']);
assert.ok(/Q|Maria/.test(mails[0].html) && /8112345678/.test(mails[0].html), '본문에 영업사원');
d1 = await one(`SELECT * FROM cfdi_documents WHERE id=$1`, [st.cfdi_id]);
assert.ok(d1.emailed_at); assert.equal(d1.email_to, 'compras@sol.mx');
ok('발행 완료: 매출 SAT 번호·Folio 는 그대로(자동 입력 끔) · XML + ERP 인쇄본 저장(매출 첨부에도) · OC(견적+발주) · SMTP 메일(PDF·XML·BCC)');
// 인쇄본 내용: XML 파싱 · 다시 만들기 · 같은 이름이면 매출 첨부 중복 없음
const ctx = await S.pdfContext(d1, parseCfdiXml(Buffer.from((await one(`SELECT file_data FROM cfdi_files WHERE cfdi_id=$1 AND file_kind='xml'`, [d1.id])).file_data.split('base64,')[1], 'base64').toString()));
assert.equal(ctx.erp.quoteNo, 'Q-2026-0099'); assert.equal(ctx.erp.customerPo, 'PO 5521'); assert.equal(ctx.erp.customerCode, 'C-0312');
assert.equal(ctx.erp.seller.name, 'Maria'); assert.equal(ctx.erp.items['CBKH-28'].name, 'Rótula inferior'); assert.equal(ctx.erp.creditDays, 30); assert.ok(ctx.erp.dueDate);
const rbp = await S.rebuildPdf(d1.id);
assert.equal(rbp.ok, true, JSON.stringify(rbp));
assert.equal((await one(`SELECT COUNT(*)::int AS n FROM sales_invoice_files WHERE invoice_id=$1`, [invId])).n, 2);
ok('인쇄본 보조정보(견적·발주·고객코드·영업사원·품명·외상) · PDF 다시 만들기(첨부 중복 없음)');
{ // 09b 이전 발행분: FiscalAPI(보라색) PDF 만 있고 pdf_built_at 없음 → 받을 때 ERP 양식으로 자동 교체
  await query(`UPDATE cfdi_documents SET pdf_built_at=NULL WHERE id=$1`, [d1.id]);
  await query(`INSERT INTO cfdi_files (cfdi_id, file_kind, file_name, mime_type, file_data) VALUES ($1,'pdf','fa.pdf','application/pdf','data:application/pdf;base64,RkFQREY=')`, [d1.id]);
  const g = await S.getFile(d1.id, 'pdf');
  assert.equal(g.ok, true);
  assert.notEqual(g.data, 'data:application/pdf;base64,RkFQREY=', 'FiscalAPI PDF 가 아니라 ERP 양식');
  assert.ok((await one(`SELECT pdf_built_at FROM cfdi_documents WHERE id=$1`, [d1.id])).pdf_built_at);
  const g2 = await S.getFile(d1.id, 'pdf');
  assert.equal(g2.data, g.data, '두 번째부터는 저장본');
  ok('09b 이전 발행분: FiscalAPI PDF → 받을 때 ERP 양식으로 자동 교체(한 번만)');
}
// 재발송: 여러 주소 · 틀린 주소
let sm = await S.sendEmail(d1, 'a@sol.mx; b@sol.mx');
assert.equal(sm.ok, true, JSON.stringify(sm)); assert.deepEqual(mails[1].to, ['a@sol.mx', 'b@sol.mx']);
sm = await S.sendEmail(d1, 'a@sol');
assert.equal(sm.ok, false); assert.match(sm.note, /형식/);
ok('재발송: 여러 주소 · 형식 오류 차단');

// 3) 가드: SAT 번호 수기 변경·삭제 차단
let g = await S.invoiceCfdiGuard(query, invId);
assert.equal(g, null, '시험(test) 발행은 매출 수정·SAT 번호 입력을 막지 않음 (2026-12-10)');
await query(`UPDATE cfdi_documents SET env='live' WHERE id=$1`, [d1.id]);
g = await S.invoiceCfdiGuard(query, invId);
assert.equal(g.error, 'cfdi_active');
await query(`UPDATE cfdi_documents SET env='test' WHERE id=$1`, [d1.id]);
ok('가드: 실제(live) CFDI Vigente 매출 삭제·SAT 번호 수정 차단 · 시험 발행은 안 막음');

// 4) 입금 2회 → REP 분할 1·2 (NC 사이에)
const pay1 = await one(`INSERT INTO sales_payments (customer_id, pay_date, account_id, amount) VALUES ($1, CURRENT_DATE, $2, 1000) RETURNING id`, [cust.id, acc.id]);
const al1 = await one(`INSERT INTO sales_payment_allocations (payment_id, invoice_id, amount) VALUES ($1,$2,1000) RETURNING id`, [pay1.id, invId]);
let pr = await S.pendingRep();
assert.equal(pr.length, 1); assert.equal(pr[0].rep_amount, 1000); assert.ok(pr[0].deadline.endsWith('-05'));
assert.equal(pr[0].inv.length, 1); assert.equal(Number(pr[0].inv[0].invoice_id), Number(invId)); assert.equal(pr[0].inv[0].amount, 1000); assert.ok(pr[0].inv[0].cfdi_no && pr[0].inv[0].uuid, 'REP 미발행 목록에 인보이스 번호(Serie-Folio·UUID)');
let rp = await S.previewRep(Number(pay1.id), {});
assert.equal(rp.blocking, false, JSON.stringify(rp.errors)); assert.equal(rp.form, '03');
assert.equal(rp.plan.docs[0].partiality, 1); assert.equal(rp.plan.docs[0].prev_balance, 3496.24); assert.equal(rp.plan.docs[0].remaining, 2496.24);
// 2026-12-15 · 은행 정보: 받은 계좌는 입금 계좌 설정(CLABE → RFC 자동) · 보낸 계좌는 입력(CLABE → 은행 RFC 자동) · 틀린 자릿수는 빼고 경고
await query(`UPDATE accounts SET bank_clabe='012580001195119384', bank_rfc=NULL WHERE id=$1`, [acc.id]);
rp = await S.previewRep(Number(pay1.id), { bank: { src_account: '12345' } });
assert.equal(rp.bank.dst_bank_rfc, 'BBA830831LJ2'); assert.equal(rp.bank_allowed, true);
assert.ok(rp.checks.some((c) => c.key === 'bank' && c.level === 'warn' && /12345/.test(c.msg)), '자릿수 틀린 보낸 계좌 → 경고');
rp = await S.previewRep(Number(pay1.id), { form: '01', bank: { src_account: '072580010367785690' } });
assert.equal(rp.bank_allowed, false, '현금(01)은 은행 정보 없음');
const rep1 = await S.stampRep(Number(pay1.id), { bank: { src_account: '072580010367785690', operation_no: 'SPEI123' } }, user);
assert.equal(rep1.ok, true, JSON.stringify(rep1));
const repBody = calls.filter((c) => c.path === 'api/v4/invoices' && c.body.typeCode === 'P').pop().body;
assert.equal(repBody.currencyCode, 'XXX'); assert.equal(repBody.recipient.cfdiUseCode, 'CP01');
const _pl = (await S.listDocs({ kind: 'P' }))[0]; assert.equal(_pl.pay_docs.length, 1); assert.equal(_pl.rep_amount, 1000); assert.equal(_pl.pay_docs[0].amount, 1000); assert.equal((await S.listDocs({ kind: 'P', q: d1.serie + '-' + d1.folio })).length, 1); assert.ok(_pl.pay_date, 'REP 발행 완료 목록: 입금일·갚은 인보이스');
{ const pb = repBody.complement.payment;
  assert.equal(pb.sourceBankAccount, '072580010367785690'); assert.equal(pb.sourceBankTin, 'BMN930209927'); assert.equal(pb.operationNumber, 'SPEI123');
  assert.equal(pb.targetBankAccount, '012580001195119384'); assert.equal(pb.targetBankTin, 'BBA830831LJ2');
  const sp = await one(`SELECT src_account, src_bank_rfc, operation_no FROM sales_payments WHERE id=$1`, [pay1.id]);
  assert.equal(sp.src_account, '072580010367785690', '보낸 계좌는 입금에 저장(다음 기본값)'); }
assert.equal(repBody.payments, undefined, '최상위 payments 는 보내지 않음(FiscalAPI v4 폐기)'); assert.equal(repBody.complement.payment.paymentFormCode, '03'); assert.equal(repBody.complement.payment.amount, 1000);
assert.equal(repBody.complement.payment.paidInvoices[0].uuid, d1.uuid); assert.equal(repBody.complement.payment.paidInvoices[0].number, '1');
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
assert.notEqual((await one(`SELECT sat_no FROM sales_invoices WHERE id=$1`, [inv5.id])).sat_no, n5.uuid, '대체 발행도 SAT 번호 자동 입력 안 함');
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

// 11) 인쇄본: I·E·P 모두 ERP 가 만듦 · REP 는 결제 보완 표
const built = (await query(`SELECT kind, COUNT(*)::int AS n, COUNT(pdf_built_at)::int AS b FROM cfdi_documents WHERE uuid IS NOT NULL GROUP BY kind ORDER BY kind`)).rows;
for (const r of built) assert.equal(r.b, r.n, `${r.kind} 인쇄본`);
assert.deepEqual(built.map((r) => r.kind), ['E', 'I', 'P']);
const fs = await import('node:fs');
for (const kind of ['I', 'E', 'P']) {
  const dd = await one(`SELECT d.id, f.file_data FROM cfdi_documents d JOIN cfdi_files f ON f.cfdi_id=d.id AND f.file_kind='pdf' WHERE d.kind=$1 AND d.uuid IS NOT NULL ORDER BY d.id LIMIT 1`, [kind]);
  const b = Buffer.from(dd.file_data.split('base64,')[1], 'base64');
  assert.equal(b.slice(0, 5).toString(), '%PDF-');
  if (process.env.CFDI_PDF_OUT) fs.writeFileSync(`${process.env.CFDI_PDF_OUT}/e2e_${kind}.pdf`, b);
}
ok('인쇄본: I · E · P 모두 ERP 생성(FiscalAPI PDF 미사용)');

// 12) 환경 가드: test 문서가 pending 인 채 live 로 바뀌면 재시도·워커가 다시 보내지 않음 → 디렉터 정리
await query(`UPDATE sales_invoices SET sat_no='TMP-0009' WHERE id=$1`, [invId]);
const pend = await one(`INSERT INTO cfdi_documents (kind, sales_invoice_id, customer_id, env, status, idem_key, serie, folio, request_json)
                        VALUES ('I',$1,$2,'test','pending','rfx-test-I-x-R999','R','999','{}') RETURNING id`, [invId, cust.id]);
process.env.FISCALAPI_ENV = 'live';
const nCalls = calls.length;
const rr = await S.retryDoc(Number(pend.id), user);
assert.equal(rr.error, 'env_mismatch');
assert.equal(calls.length, nCalls, 'live 로 다시 보내지 않음');
const ab = await S.abandonDoc(Number(pend.id), user);
assert.equal(ab.ok, true);
assert.equal((await one(`SELECT status FROM cfdi_documents WHERE id=$1`, [pend.id])).status, 'error');
process.env.FISCALAPI_ENV = 'test';
assert.equal((await S.abandonDoc(Number(pend.id), user)).error, 'not_pending');
ok('환경 가드: test pending → live 재전송 안 함 · 디렉터 「정리」로 오류 처리');

// 13) ERP 밖(FiscalAPI 대시보드)에서 발행해 UUID 만 입력한 매출 → 인쇄 때 FiscalAPI 에서 가져와 연결
{
  const extX = (uuid, rfc, total) => `<?xml version="1.0" encoding="utf-8"?><cfdi:Comprobante Version="4.0" Serie="R" Folio="57" Fecha="2026-12-08T10:00:00" Sello="SELLOEXT12345678" NoCertificado="0001" SubTotal="${(total / 1.16).toFixed(2)}" Moneda="MXN" Total="${total.toFixed(2)}" TipoDeComprobante="I" Exportacion="01" MetodoPago="PUE" FormaPago="03" LugarExpedicion="66603"><cfdi:Emisor Rfc="KPM2205119P7" Nombre="REFATRIX" RegimenFiscal="601"/><cfdi:Receptor Rfc="${rfc}" Nombre="EL SOL" DomicilioFiscalReceptor="64000" RegimenFiscalReceptor="601" UsoCFDI="G01"/><cfdi:Conceptos><cfdi:Concepto ClaveProdServ="25174800" NoIdentificacion="CBKH-28" Cantidad="1" ClaveUnidad="H87" Descripcion="CBKH-28 Rótula" ValorUnitario="${(total / 1.16).toFixed(2)}" Importe="${(total / 1.16).toFixed(2)}" ObjetoImp="02"/></cfdi:Conceptos><cfdi:Impuestos TotalImpuestosTrasladados="${(total - total / 1.16).toFixed(2)}"/><cfdi:Complemento><tfd:TimbreFiscalDigital Version="1.1" UUID="${uuid}" FechaTimbrado="2026-12-08T10:00:30" RfcProvCertif="ICA050422AA6" SelloCFD="SELLOEXT12345678" NoCertificadoSAT="0002" SelloSAT="SATSELLO"/></cfdi:Complemento></cfdi:Comprobante>`;
  for (let i = 0; i < 60; i++) extList.push({ id: 'pad-' + i, uuid: `DDDDDDDD-0000-4000-8000-${String(i).padStart(12, '0')}` });   // 2쪽째에서 찾기
  const U1 = 'CCCCCCCC-0000-4000-8000-000000000001', U2 = 'CCCCCCCC-0000-4000-8000-000000000002';
  extList.push({ id: 'ext-1', uuid: U1 }, { id: 'ext-2', uuid: U2 });
  extXml['ext-1'] = extX(U1, 'SON120515AB3', 116);
  extXml['ext-2'] = extX(U2, 'OTR990101AA1', 116);
  const mk = async (sat) => Number((await one(`INSERT INTO sales_invoices (customer_id, inv_date, credit_days, subtotal_mxn, iva_mxn, total_mxn, status, sat_no) VALUES ($1, CURRENT_DATE, 0, 100, 16, 116, 'posted', $2) RETURNING id`, [cust.id, sat])).id);
  const a = await mk(U1.toLowerCase()), b = await mk(U2), cc = await mk('EEEEEEEE-0000-4000-8000-000000000009');
  let d = await S.invoiceDocs(a);
  assert.equal(d.manual, true); assert.equal(d.sat_no_is_uuid, true);
  let im = await S.importByUuid(a, user);
  assert.equal(im.ok, true, JSON.stringify(im)); assert.equal(im.imported, true); assert.equal(im.total_mismatch, false);
  d = await S.invoiceDocs(a);
  assert.equal(d.manual, false); assert.equal(d.active.uuid, U1); assert.equal(d.active.status, 'stamped');
  const g = await S.getFile(d.active.id, 'pdf');
  assert.equal(g.ok, true); assert.equal(Buffer.from(g.data.split('base64,')[1], 'base64').slice(0, 5).toString(), '%PDF-');
  assert.ok((await one(`SELECT pdf_built_at FROM cfdi_documents WHERE id=$1`, [d.active.id])).pdf_built_at, 'ERP 양식');
  assert.equal((await S.importByUuid(a, user)).already, true);
  assert.equal((await S.importByUuid(b, user)).error, 'other_customer');
  const nf = await S.importByUuid(cc, user);
  assert.equal(nf.error, 'not_in_fiscalapi'); assert.match(nf.note, /인보이스 62건 중/); assert.match(nf.note, /ERP 에도 이 UUID 기록 없음/); console.log('    ', nf.note);
  assert.equal((await S.importByUuid(await mk('A-12345'), user)).error, 'not_uuid');
  ok('ERP 밖 발행분: UUID 로 FiscalAPI 목록(여러 쪽)에서 찾아 XML 가져와 연결 · ERP 인쇄본 · 다른 고객 RFC·못 찾음·UUID 아님 거절 · 두 번째는 그대로');
}

// 0378 · 예전 시험 발행으로 매출에 들어간 SAT 번호·Folio 되돌리기 (기록 남김 · 손으로 넣은 번호는 그대로 · 두 번 돌려도 안전)
{
  const fs = await import('node:fs');
  const t1 = await one(`INSERT INTO sales_invoices (customer_id, inv_date, credit_days, subtotal_mxn, iva_mxn, total_mxn, status) VALUES ($1, CURRENT_DATE, 0, 100, 16, 116, 'posted') RETURNING id`, [cust.id]);
  const dT = await one(`INSERT INTO cfdi_documents (kind, sales_invoice_id, env, status, idem_key, uuid, serie, folio, source) VALUES ('I',$1,'test','stamped','t-0378','36282B3E-8241-4E03-A4EC-B159E031A7ED','R','14','erp') RETURNING id`, [t1.id]);
  await query(`UPDATE sales_invoices SET sat_no='36282b3e-8241-4e03-a4ec-b159e031a7ed', folio_no='R-14' WHERE id=$1`, [t1.id]);
  const t2 = await one(`INSERT INTO sales_invoices (customer_id, inv_date, credit_days, subtotal_mxn, iva_mxn, total_mxn, status, sat_no, folio_no) VALUES ($1, CURRENT_DATE, 0, 100, 16, 116, 'posted', 'A1AD67DB-52A8-4CFF-80C3-62DE3B71E263', '61') RETURNING id`, [cust.id]);
  const sql = fs.readFileSync(new URL('../migrations/0378_cfdi_no_autofill_test_reset.sql', import.meta.url), 'utf8');
  await query(sql); await query(sql);
  const a1 = await one(`SELECT sat_no, folio_no, sat_entered_at FROM sales_invoices WHERE id=$1`, [t1.id]);
  assert.equal(a1.sat_no, null); assert.equal(a1.folio_no, null);
  const a2 = await one(`SELECT sat_no, folio_no FROM sales_invoices WHERE id=$1`, [t2.id]);
  assert.equal(a2.sat_no, 'A1AD67DB-52A8-4CFF-80C3-62DE3B71E263'); assert.equal(a2.folio_no, '61');
  const lg = (await query(`SELECT * FROM sales_invoice_satno_reset WHERE sales_invoice_id=$1`, [t1.id])).rows;
  assert.equal(lg.length, 1); assert.equal(lg[0].old_folio_no, 'R-14'); assert.equal(lg[0].cfdi_env, 'test'); assert.equal(Number(lg[0].cfdi_id), Number(dT.id));
  assert.equal((await one(`SELECT auto_fill_sat_no FROM cfdi_settings WHERE id=1`)).auto_fill_sat_no, false);
  // 시험 발행은 매출 수정·실제 인보이스 연결을 막지 않음
  assert.equal(await S.invoiceCfdiGuard(query, t1.id), null);
  assert.equal(await S.activeInvoiceDoc(query, t1.id, { liveOnly: true }), null);
  ok('0378: 시험 발행으로 채워진 SAT 번호·Folio 되돌림(기록) · 손 입력 번호 유지 · 자동 입력 기본 꺼짐 · 시험 발행은 매출 수정·연결 안 막음');
}

console.log(`\nCFDI E2E: ${pass} 통과`);
await pool.end();
