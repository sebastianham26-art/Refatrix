// 0390 월 마감 패키지 E2E — 실제 PostgreSQL(전체 마이그레이션 적용 DB) + 라우트 inject + zip/xlsx 내용 검사
//   실행: TEST_PG_URL=postgres://... node --test test/month_close_e2e.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import { closeScopeOf, classifyRow, monthRange, needsCfdi, dataToBuffer, safeName } from '../src/monthClose.js';
import { buildXlsx, colName, sheetName, xmlEsc } from '../src/xlsxLite.js';

const PG = process.env.TEST_PG_URL || '';
if (PG) process.env.DATABASE_URL = PG;
process.env.JWT_SECRET = process.env.JWT_SECRET || 'x';
delete process.env.BANXICO_TOKEN;

after(async () => { if (!PG) return; const { pool } = await import('../src/db.js'); await pool.end().catch(() => {}); setTimeout(() => process.exit(process.exitCode || 0), 300); });

// 저장 방식 zip 읽기(우리 zipStream 은 압축 안 함 · 다른 zip 도 deflate 면 풀어 준다)
function unzip(buf) {
  const out = new Map(); let i = 0;
  while (i + 30 <= buf.length && buf.readUInt32LE(i) === 0x04034b50) {
    const method = buf.readUInt16LE(i + 8), csize = buf.readUInt32LE(i + 18), nlen = buf.readUInt16LE(i + 26), xlen = buf.readUInt16LE(i + 28);
    const name = buf.slice(i + 30, i + 30 + nlen).toString('utf8');
    const data = buf.slice(i + 30 + nlen + xlen, i + 30 + nlen + xlen + csize);
    out.set(name, method === 8 ? zlib.inflateRawSync(data) : data);
    i += 30 + nlen + xlen + csize;
  }
  return out;
}

test('C0 순수 규칙', async () => {
  assert.deepEqual(monthRange('2026-02'), { from: '2026-02-01', to: '2026-02-28' });
  assert.equal(monthRange('2026-13'), null);
  assert.deepEqual(closeScopeOf({ name: '금고 MXN' }), { included: false, reason: 'efectivo' });
  assert.deepEqual(closeScopeOf({ name: 'Caja chica' }), { included: false, reason: 'efectivo' });
  assert.deepEqual(closeScopeOf({ name: 'BBVA 불공제' }), { included: false, reason: 'no_deducible' });
  assert.deepEqual(closeScopeOf({ name: 'Banco X', non_deductible: true }), { included: false, reason: 'no_deducible' });
  assert.deepEqual(closeScopeOf({ name: 'Banco Y', treasury_exclude: true }), { included: false, reason: 'excluida' });
  assert.deepEqual(closeScopeOf({ name: 'BBVA MXN', treasury_exclude: false }), { included: true, reason: 'auto' });
  assert.equal(needsCfdi({ direction: 'out', category_code: '6130', move_type: 'general' }), true);
  assert.equal(needsCfdi({ direction: 'out', category_code: '6010', move_type: 'general' }), false);
  assert.equal(needsCfdi({ direction: 'out', category_code: '2050', move_type: 'sat' }), false);
  const accById = new Map([[1, { id: 1, name: 'BBVA', included: true, contpaqi_cuenta: '1021006' }], [2, { id: 2, name: '금고', included: false, reason: 'efectivo' }],
    [3, { id: 3, name: 'USD', included: true, contpaqi_cuenta: '1021009' }]]);
  const ctx = { accById, catCuenta: new Map([['6031', '6070023 Comisión Bancaria']]) };
  let c = classifyRow({ direction: 'out', currency: 'MXN', move_type: 'transfer', move_meta: { fx: false }, mate: { account_id: 2 } }, ctx);
  assert.deepEqual([c.clas, c.contra, c.excluded_mate, c.poliza], ['Retiro en efectivo', 'Efectivo (caja)', true, 'Diario']);
  assert.ok(!JSON.stringify(c).includes('금고'));
  c = classifyRow({ direction: 'out', currency: 'USD', move_type: 'transfer', move_meta: { fx: true, bank_rate: 18 }, mate: { account_id: 1 } }, ctx);
  assert.deepEqual([c.clas, c.contra, c.cuenta, c.poliza], ['Venta de divisas (USD → MXN)', 'BBVA', '1021006', 'Egresos']);
  c = classifyRow({ direction: 'out', move_type: 'sat', move_meta: { tax_type: 'iva', period: '2026-11' } }, ctx);
  assert.deepEqual([c.clas, c.cuenta, c.tercero], ['Pago SAT — IVA por pagar', '2061001 IVA por Pagar', 'SAT']);
  c = classifyRow({ direction: 'out', move_type: 'general', category_code: '6031', move_meta: { iva: 2.4 } }, ctx);
  assert.deepEqual([c.clas, c.cuenta, c.nota], ['Comisión bancaria', '6070023 Comisión Bancaria', 'IVA 2.4']);
  assert.equal(dataToBuffer('data:text/plain;base64,' + Buffer.from('hola').toString('base64')).toString(), 'hola');
  assert.equal(dataToBuffer('<cfdi/>').toString(), '<cfdi/>');
  assert.equal(safeName('a/b:c*?.pdf'), 'a_b_c_.pdf');
  assert.equal(colName(0) + colName(25) + colName(26) + colName(51), 'AZAAAZ');
  const used = new Set(); assert.equal(sheetName('x'.repeat(40), used).length, 31); assert.equal(sheetName('a/b', used), 'a b');
  assert.equal(xmlEsc('a<b&"\u0001'), 'a&lt;b&amp;&quot;');
  const x = unzip(await buildXlsx([{ name: 'Hoja', rows: [[{ v: 'H', s: 'h' }], [{ v: 1.5, s: 'money' }, 'ñ & <x>']] }]));
  assert.ok(x.has('[Content_Types].xml') && x.has('xl/workbook.xml') && x.has('xl/styles.xml'));
  const sh = x.get('xl/worksheets/sheet1.xml').toString();
  assert.match(sh, /<c r="A2" s="2"><v>1.5<\/v><\/c>/);
  assert.match(sh, /ñ &amp; &lt;x&gt;/);
});

test('C1 API — 현금·불공제 계좌 제외 · 분류 · 점검 · zip(엑셀·XML·첨부)', { skip: !PG }, async () => {
  const { buildApp } = await import('../src/server.js');
  const { pool } = await import('../src/db.js');
  const app = buildApp(); await app.ready();
  const q = (sql, a) => pool.query(sql, a);
  const mkUser = async (login, role) => Number((await q(`INSERT INTO users (name, role, pin_hash, login_id) VALUES ($1,$2,'x',$1) RETURNING id`, [login, role])).rows[0].id);
  const dir = await mkUser('mc_dir', 'director');
  const tre = await mkUser('mc_tre', 'treasury');
  const tok = { dir: app.jwt.sign({ sub: dir, role: 'director' }), tre: app.jwt.sign({ sub: tre, role: 'treasury' }) };
  const raw = (who, method, url, payload) => app.inject({ method, url, payload, headers: { authorization: 'Bearer ' + tok[who] } });
  const ok = async (who, method, url, payload) => { const r = await raw(who, method, url, payload); assert.ok(r.statusCode < 300, `${url} ${r.statusCode} ${r.body}`); return r.json(); };
  const acc = async (name, cur, extra = {}) => Number((await q(
    `INSERT INTO accounts (name, type, currency, non_deductible, treasury_exclude) VALUES ($1,'bank',$2,$3,$4) RETURNING id`,
    [name, cur, extra.nd === true, extra.te == null ? null : extra.te])).rows[0].id);
  const bbva = await acc('MC BBVA MXN', 'MXN'), usd = await acc('MC Shinhan USD', 'USD');
  const caja = await acc('MC 금고 MXN', 'MXN'), nd = await acc('MC Banco Privado', 'MXN', { nd: true });
  await q(`INSERT INTO fx_rates (rate_date, base, quote, rate, source) VALUES ('2026-11-28','USD','MXN',18.4,'open.er-api.com') ON CONFLICT (rate_date, base, quote) DO UPDATE SET rate=18.4`);
  await q(`INSERT INTO fx_rates (rate_date, base, quote, rate, source) VALUES ('2026-11-05','USD','MXN',18.2,'open.er-api.com') ON CONFLICT (rate_date, base, quote) DO UPDATE SET rate=18.2`);

  // 권한
  assert.equal((await raw('tre', 'GET', '/api/month-close/2026-11')).statusCode, 403);
  assert.equal((await raw('dir', 'GET', '/api/month-close/2026-13')).statusCode, 400);

  // 거래 — 11월
  const T = (b) => ok('dir', 'POST', '/api/transactions', { status: 'actual', ...b });
  await ok('dir', 'POST', '/api/transactions/transfer', { from_account_id: bbva, to_account_id: caja, txn_date: '2026-11-06', amount_from: 5000 });   // 현금 인출
  await ok('dir', 'POST', '/api/transactions/transfer', { from_account_id: usd, to_account_id: bbva, txn_date: '2026-11-07', amount_from: 1000, amount_to: 18300 });
  const e1 = await T({ account_id: bbva, txn_date: '2026-11-10', direction: 'out', amount: 1160, category_code: '6130', memo: 'Papelería sin factura' });
  const e2 = await T({ account_id: bbva, txn_date: '2026-11-11', direction: 'out', amount: 2320, category_code: '6080', memo: 'Software con factura' });
  await q(`INSERT INTO transaction_files (transaction_id, file_name, mime_type, file_data, file_size) VALUES ($1,'factura sw.pdf','application/pdf',$2,4)`,
    [e2.id, 'data:application/pdf;base64,' + Buffer.from('%PDF').toString('base64')]);
  const ex1 = await T({ account_id: caja, txn_date: '2026-11-12', direction: 'out', amount: 999.99, category_code: '6130', memo: 'SECRETO-CAJA' });
  const ex2 = await T({ account_id: nd, txn_date: '2026-11-12', direction: 'out', amount: 777.77, category_code: '6130', memo: 'SECRETO-ND' });
  await T({ account_id: bbva, txn_date: '2026-11-15', direction: 'in', amount: 11600, category_code: '4010', memo: 'Depósito sin cliente' });
  await ok('dir', 'POST', '/api/transactions/sat', { account_id: bbva, txn_date: '2026-11-17', period: '2026-10', lines: [{ tax_type: 'total', amount: 4000 }, { tax_type: 'recargos', amount: 50 }] });
  await T({ account_id: bbva, txn_date: '2026-11-20', direction: 'out', amount: 30, category_code: '6031', move_meta: { iva: 4.14 } });
  await ok('dir', 'POST', '/api/transactions', { account_id: bbva, txn_date: '2026-11-25', direction: 'out', amount: 9000, category_code: '6020', status: 'plan', plan_amount: 9000, plan_date: '2026-11-25' });
  await T({ account_id: bbva, txn_date: '2026-12-02', direction: 'out', amount: 1, category_code: '6130', memo: 'diciembre' });   // 다음 달 → 제외

  // 받은 CFDI — 하나는 불공제 계좌 지출(전자결재 연결)에 붙어 있음 → 빠져야
  const cat = Number((await q(`INSERT INTO approval_categories (name) VALUES ('mc') RETURNING id`)).rows[0].id).valueOf();
  const doc = Number((await q(`INSERT INTO approval_documents (title, drafter_id, category_id, vendor) VALUES ('nd gasto',$1,$2,'Proveedor ND') RETURNING id`, [dir, cat])).rows[0].id);
  await q(`INSERT INTO approval_payments (document_id, seq, planned_amount, planned_mxn, txn_id) VALUES ($1,1,777.77,777.77,$2)`, [doc, ex2.id]);
  await q(`INSERT INTO approval_files (document_id, kind, stage, file_name, mime_type, file_size, sha256, file_data, cfdi_uuid, uploaded_by)
           VALUES ($1,'cfdi','exec','nd.xml','text/xml',3,'h1',$2,'AAAA1111-0000-0000-0000-00000000ND01',$3)`, [doc, Buffer.from('<x/>'), dir]);
  const doc2 = Number((await q(`INSERT INTO approval_documents (title, drafter_id, category_id, vendor) VALUES ('sw',$1,$2,'Microsoft Mexico') RETURNING id`, [dir, cat])).rows[0].id);
  await q(`INSERT INTO approval_payments (document_id, seq, planned_amount, planned_mxn, txn_id) VALUES ($1,1,2320,2320,$2)`, [doc2, e2.id]);
  await q(`INSERT INTO approval_files (document_id, kind, stage, file_name, mime_type, file_size, sha256, file_data, cfdi_uuid, uploaded_by)
           VALUES ($1,'cfdi','exec','ms.xml','text/xml',8,'h2',$2,'BBBB2222-0000-0000-0000-0000000000MS',$3)`, [doc2, Buffer.from('<cfdi ms/>'), dir]);
  for (const [u, rfc, xml] of [['AAAA1111-0000-0000-0000-00000000ND01', 'NDX010101AAA', '<nd/>'], ['BBBB2222-0000-0000-0000-0000000000MS', 'MME910620Q85', '<ms/>'], ['CCCC3333-0000-0000-0000-0000000000GA', 'GAS010101AAA', '<gas/>']]) {
    await q(`INSERT INTO cfdi_received (uuid, issuer_rfc, issuer_name, tipo, fecha, total, xml) VALUES ($1,$2,$2,'I','2026-11-09 10:00',100,$3)`, [u, rfc, xml]);
  }
  // 발행 CFDI(ERP, live) + XML
  const cd = Number((await q(`INSERT INTO cfdi_documents (kind, idem_key, env, status, uuid, serie, folio, recipient_rfc, recipient_name, total_mxn, stamped_at)
      VALUES ('I','mc1','live','stamped','DDDD4444-0000-0000-0000-0000000000F1','F','101','XAXX010101000','Cliente Uno',11600,'2026-11-14 12:00-06') RETURNING id`)).rows[0].id);
  await q(`INSERT INTO cfdi_files (cfdi_id, file_kind, file_name, mime_type, file_data) VALUES ($1,'xml','F101.xml','text/xml',$2)`,
    [cd, 'data:text/xml;base64,' + Buffer.from('<cfdi:Comprobante F101/>').toString('base64')]);
  await q(`INSERT INTO cfdi_documents (kind, idem_key, env, status, uuid, serie, folio, total_mxn, stamped_at) VALUES ('I','mc2','test','stamped','EEEE-TEST','T','1',1,'2026-11-14 12:00-06')`);

  // CONTPAQi 계정 저장
  await ok('dir', 'PUT', '/api/month-close/mapping', { accounts: [{ id: bbva, cuenta: '1021006 BBVA MXN Nómina' }], categories: [{ code: '6080', cuenta: '6090009 Software' }] });

  // ── 미리보기
  const p = await ok('dir', 'GET', '/api/month-close/2026-11');
  const A = (id) => p.accounts.find((a) => a.id === id);
  assert.deepEqual([A(bbva).included, A(usd).included, A(caja).included, A(caja).reason, A(nd).included, A(nd).reason],
    [true, true, false, 'efectivo', false, 'no_deducible']);
  assert.equal(A(bbva).contpaqi_cuenta, '1021006 BBVA MXN Nómina');
  // 포함 계좌 거래만: bbva(이체out·환전in·e1·e2·입금·SAT2·수수료)=8, usd(환전out)=1
  assert.equal(p.counts.movimientos, 9);
  assert.deepEqual([p.counts.transfer, p.counts.sat, p.counts.emitidos, p.counts.emitidos_xml], [3, 2, 1, 1]);
  assert.deepEqual([p.counts.recibidos, p.counts.recibidos_excluidos, p.counts.comprobantes], [2, 1, 2]);
  const ck = Object.fromEntries(p.checks.map((c) => [c.code, c]));
  assert.deepEqual(ck.sin_cfdi.items.map((x) => x.id), [Number(e1.id)]);
  assert.equal(ck.sin_cliente.count, 1);
  assert.equal(ck.contra_excluida.count, 1);
  assert.equal(ck.programado.count, 1);
  assert.ok(ck.banco_sin_cuenta.items.some((x) => x.id === usd) && !ck.banco_sin_cuenta.items.some((x) => x.id === bbva));
  assert.ok(!JSON.stringify(p.checks).includes('SECRETO'));
  assert.equal(p.rate_end.rate, 18.4);

  // ── zip
  const r = await raw('dir', 'GET', '/api/month-close/2026-11/package');
  assert.equal(r.statusCode, 200);
  assert.match(r.headers['content-disposition'], /Refatrix_Cierre_2026-11\.zip/);
  const z = unzip(r.rawPayload);
  const names = [...z.keys()];
  const root = 'Refatrix_Cierre_2026-11/';
  assert.ok(names.includes(root + 'Refatrix_Cierre_2026-11.xlsx') && names.includes(root + 'LEEME.txt'));
  assert.ok(names.some((n) => n.startsWith(root + 'CFDI_emitidos/I_F101_DDDD4444')));
  assert.ok(!names.some((n) => n.includes('EEEE-TEST')));
  const recN = names.filter((n) => n.startsWith(root + 'CFDI_recibidos/'));
  assert.equal(recN.length, 2);
  assert.ok(!recN.some((n) => n.includes('ND01')));
  const comp = names.filter((n) => n.startsWith(root + 'Comprobantes/'));
  assert.deepEqual(comp.map((n) => n.split('/').pop()).sort(), [`2026-11-11_T${e2.id}_factura sw.pdf`, `2026-11-11_T${e2.id}_ms.xml`].sort());
  assert.equal(z.get(comp.find((n) => n.endsWith('.pdf'))).toString(), '%PDF');
  assert.equal(z.get(names.find((n) => n.includes('CFDI_emitidos/'))).toString(), '<cfdi:Comprobante F101/>');
  // 엑셀 내용
  const x = unzip(z.get(root + 'Refatrix_Cierre_2026-11.xlsx'));
  const wb = x.get('xl/workbook.xml').toString();
  for (const s of ['Resumen', 'Movimientos', 'Traspasos y divisas', 'Nómina IMSS SAT', 'CFDI emitidos', 'CFDI recibidos', 'Saldos y revaluación', 'Pendientes', 'Catálogo sugerido']) assert.ok(wb.includes(`name="${s}"`), s);
  const all = [...x.entries()].filter(([n]) => n.startsWith('xl/worksheets/')).map(([, b]) => b.toString()).join('\n');
  for (const secret of ['SECRETO', '금고', 'MC Banco Privado', 'Proveedor ND', 'ND01', '999.99', '777.77', 'diciembre']) assert.ok(!all.includes(secret), 'leak: ' + secret);
  const mov = x.get('xl/worksheets/sheet2.xml').toString();
  assert.equal((mov.match(/<row /g) || []).length, 10);                      // 머리글 + 9
  assert.ok(mov.includes('Retiro en efectivo') && mov.includes('Efectivo (caja)'));
  assert.ok(mov.includes('Venta de divisas (USD → MXN)'));
  assert.ok(mov.includes('Pago SAT — Impuestos SAT (total de la declaración)') && mov.includes('Recargos SAT'));
  assert.ok(mov.includes('BBBB2222-0000-0000-0000-0000000000MS') && mov.includes('Microsoft Mexico'));
  assert.ok(mov.includes('6090009 Software') && mov.includes('1021006 BBVA MXN Nómina'));
  const sal = x.get('xl/worksheets/sheet8.xml').toString();
  assert.ok(sal.includes('<v>18.4</v>') && sal.includes('<v>-18400</v>'));      // USD 계좌 기초 0 → 환전 1000 출금 → 기말 -1000 × 18.4
  // 생성 기록
  const runs = await ok('dir', 'GET', '/api/month-close/runs');
  assert.equal(runs.items[0].ym, '2026-11');
  assert.equal(runs.items[0].summary.movimientos, 9);
  await app.close();
});
