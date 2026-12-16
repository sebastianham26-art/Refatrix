// CFDI(0371) 라우트 — 권한 · PIN · 다른 화면 가드 (실제 PostgreSQL + Fastify inject + 가짜 FiscalAPI)
//   DATABASE_URL 필요 · 실행: node test/cfdi_routes.test.mjs
import assert from 'node:assert/strict';
process.env.FISCALAPI_API_KEY = 'k'; process.env.FISCALAPI_TENANT = 't'; process.env.FISCALAPI_ENV = 'test';
const { query, pool } = await import('../src/db.js');
const { hashPin } = await import('../src/auth.js');
const { _setFetch } = await import('../src/fiscalapi.js');
const { buildApp } = await import('../src/server.js');
const { SERVICES } = await import('../src/secrets.js');

let n = 0;
_setFetch(async (url, opts) => {
  const ok = (data) => ({ ok: true, status: 200, text: async () => JSON.stringify({ succeeded: true, data }) });
  if (opts.method === 'POST' && /api\/v4\/invoices$/.test(url)) { n++; const b = JSON.parse(opts.body); return ok({ id: 'f' + n, uuid: `BBBBBBBB-0000-4000-8000-${String(n).padStart(12, '0')}`, series: b.series, number: b.number, total: null }); }
  if (/status$/.test(url)) return ok({ status: 'Vigente', cancellationStatus: 'En proceso' });
  if (opts.method === 'DELETE') return ok({ invoiceUuids: {} });
  return ok({ base64File: 'PA==' });
});

const one = async (s, a) => (await query(s, a)).rows[0];
const dir = await one(`INSERT INTO users (name, role, pin_hash) VALUES ('Sebastian','director',$1) RETURNING id`, [hashPin('1234')]);
const sup = await one(`INSERT INTO users (name, role, pin_hash) VALUES ('Maria2','sales_support','x') RETURNING id`);
const sal = await one(`INSERT INTO users (name, role, pin_hash) VALUES ('Oscar','sales','x') RETURNING id`);
await query(`INSERT INTO user_page_access (user_id, page_key, device_req, access) VALUES ($1,'settlement','anywhere','edit'),($1,'sales','anywhere','edit'),($2,'sales','anywhere','edit')`, [sup.id, sal.id]);
// 2026-12-10 · CFDI 발행 화면은 사용자별 'cfdi' 권한 (0377 이 기존 사용자에게 채움 — 테스트 사용자는 마이그레이션 뒤에 만들어 직접 넣음)
await query(`INSERT INTO user_page_access (user_id, page_key, device_req, access) VALUES ($1,'cfdi','anywhere','edit'),($2,'cfdi','anywhere','view')`, [sup.id, sal.id]);
const cust = await one(`INSERT INTO customers (code, name, rfc, fiscal_name, tax_regime, fiscal_zip) VALUES ('C-7','Cliente Siete','SIE120515AB3','CLIENTE SIETE','601','64000') RETURNING id`);
const prod = await one(`INSERT INTO products (code, name, list_price, sat_code) VALUES ('X-1','Pieza',100,'25174800') RETURNING id`);
await query(`UPDATE cfdi_settings SET issuer_id='iss', expedition_zip='64000'`);
const inv = await one(`INSERT INTO sales_invoices (customer_id, inv_date, credit_days, subtotal_mxn, iva_mxn, total_mxn, status) VALUES ($1, CURRENT_DATE, 15, 100, 16, 116, 'posted') RETURNING id`, [cust.id]);
await query(`INSERT INTO sales_invoice_lines (invoice_id, product_id, qty, list_price, unit_price, line_amount_mxn) VALUES ($1,$2,1,100,100,100)`, [inv.id, prod.id]);

const app = buildApp(); await app.ready();
const tok = (u) => app.jwt.sign({ sub: Number(u.id) });
const call = async (u, method, url, payload) => { const r = await app.inject({ method, url, payload, headers: { authorization: 'Bearer ' + tok(u) } }); return { code: r.statusCode, body: r.json() }; };
let pass = 0; const ok = (m) => { pass++; console.log('  ✓', m); };

assert.ok(SERVICES.some((s) => s.key === 'fiscalapi' && s.fields.some((f) => f.name === 'FISCALAPI_TENANT' && f.secret)));
ok('외부 서비스 키에 FiscalAPI(API Key · Tenant 비밀값 · 환경) 등록');

let r = await call(sal, 'GET', '/api/cfdi/meta');
assert.equal(r.code, 200); assert.equal(r.body.can_issue, false); assert.equal(r.body.ready, true);
r = await call(sal, 'POST', `/api/cfdi/invoice/${inv.id}/stamp`, {});
assert.equal(r.code, 403); assert.equal(r.body.error, 'cfdi_role');
ok('영업사원: 열람 가능 · 발행 403');

// 2026-12-10 · 사용자별 권한: 역할과 상관없이 'cfdi' 수정이면 발행 · 'cfdi' 없으면 화면 403(인보이스 출력은 수금/정산 권한으로 계속)
{
  const fs = await import('node:fs');
  const mk = async (name, role, pages) => {
    const u = await one(`INSERT INTO users (name, role, pin_hash) VALUES ($1,$2,'x') RETURNING id`, [name, role]);
    for (const [k, a] of pages) await query(`INSERT INTO user_page_access (user_id, page_key, device_req, access) VALUES ($1,$2,'anywhere',$3)`, [u.id, k, a]);
    return u;
  };
  const mariaS = await mk('MariaS', 'sales', [['cfdi', 'edit']]);
  let x = await call(mariaS, 'GET', '/api/cfdi/meta');
  assert.equal(x.code, 200); assert.equal(x.body.can_issue, true, '영업 역할이라도 cfdi 수정이면 발행');
  const onlySet = await mk('SoloAR', 'sales_support', [['settlement', 'edit']]);
  x = await call(onlySet, 'GET', '/api/cfdi/meta');
  assert.equal(x.code, 403, 'cfdi 권한 없으면 CFDI 발행 화면 403');
  x = await call(onlySet, 'GET', `/api/cfdi/invoice/${inv.id}`);
  assert.equal(x.code, 200, '인보이스 출력(조회)은 수금/정산 권한으로 계속');
  const supView = await mk('SupView', 'sales_support', [['cfdi', 'view']]);
  x = await call(supView, 'GET', '/api/cfdi/meta');
  assert.equal(x.body.can_issue, false, '발행 역할이라도 열람이면 발행 못함');
  // 0377 마이그레이션: 기존 사용자에게 'cfdi' 채움 (발행 역할 + 수정 → 수정, 그 밖 → 열람 · 이미 있으면 그대로)
  const legacySup = await mk('LegacySup', 'sales_support', [['settlement', 'edit']]);
  const legacySal = await mk('LegacySal', 'sales', [['sales', 'edit']]);
  const legacyNone = await mk('LegacyNone', 'sales', [['quote', 'edit']]);
  await query(fs.readFileSync(new URL('../migrations/0377_cfdi_page_perms.sql', import.meta.url), 'utf8'));
  const acc = async (u) => (await query(`SELECT access FROM user_page_access WHERE user_id=$1 AND page_key='cfdi'`, [u.id])).rows[0]?.access || null;
  assert.equal(await acc(legacySup), 'edit'); assert.equal(await acc(legacySal), 'view'); assert.equal(await acc(legacyNone), null);
  assert.equal(await acc(supView), 'view', '이미 있는 권한은 그대로');
  const { applyRoleDefaults } = await import('../src/roleDefaults.js');
  const fresh = await one(`INSERT INTO users (name, role, pin_hash) VALUES ('NewSup','sales_support','x') RETURNING id`);
  await applyRoleDefaults(fresh.id, 'sales_support');
  assert.equal(await acc(fresh), 'edit', '새 영업지원 사용자 기본 권한에 CFDI 발행');
  ok('사용자별 CFDI 권한: 역할 무관 수정=발행 · 권한 없으면 화면 403(출력은 유지) · 열람은 발행 불가 · 0377 기존 권한 이전 · 새 사용자 기본값');
}

r = await call(sup, 'POST', `/api/cfdi/invoice/${inv.id}/preview`, {});
assert.equal(r.code, 200); assert.equal(r.body.blocking, false, JSON.stringify(r.body.errors)); assert.equal(r.body.method, 'PPD');
r = await call(sup, 'POST', `/api/cfdi/invoice/${inv.id}/stamp`, {});
assert.equal(r.code, 200, JSON.stringify(r.body)); assert.equal(r.body.ok, true);
const docId = r.body.cfdi_id;
ok('영업지원: 점검 → 발행 200');

r = await call(sup, 'POST', `/api/cfdi/invoice/${inv.id}/stamp`, {});
assert.equal(r.code, 409); assert.equal(r.body.error, 'checks_failed');
ok('같은 매출 두 번째 발행 409');

// 2026-12-10 · 실제(live) 발행만 매출을 잠금 — 시험(test) 발행은 SAT 번호 손 입력·수정·삭제를 막지 않음
await query(`UPDATE cfdi_documents SET env='live' WHERE id=$1`, [docId]);
const keep0 = (await one(`SELECT sat_no, folio_no FROM sales_invoices WHERE id=$1`, [inv.id]));
// 2026-12-16 · Vigente 면 입력값 대신 그 CFDI 의 UUID · Serie-Folio 로 저장 · 발행 확인 중이면 409 + 안내
{ const dd = await one(`SELECT uuid, serie, folio FROM cfdi_documents WHERE id=$1`, [docId]);
  r = await call(sup, 'POST', `/api/sales/${inv.id}/sat-no`, { sat_no: 'MANUAL-1', folio_no: 'X-9' });
  assert.equal(r.code, 200, JSON.stringify(r.body)); assert.equal(r.body.from_cfdi, true); assert.equal(r.body.sat_no, dd.uuid); assert.equal(r.body.folio_no, dd.serie + '-' + dd.folio);
  const sv = await one(`SELECT sat_no, folio_no FROM sales_invoices WHERE id=$1`, [inv.id]);
  assert.equal(sv.sat_no, dd.uuid); assert.equal(sv.folio_no, dd.serie + '-' + dd.folio);
  await query(`UPDATE cfdi_documents SET status='pending' WHERE id=$1`, [docId]);
  r = await call(sup, 'POST', `/api/sales/${inv.id}/sat-no`, { sat_no: 'MANUAL-1' });
  assert.equal(r.code, 409); assert.equal(r.body.error, 'cfdi_active'); assert.ok(r.body.note);
  await query(`UPDATE cfdi_documents SET status='stamped' WHERE id=$1`, [docId]);
  await query(`UPDATE sales_invoices SET sat_no=$2, folio_no=$3 WHERE id=$1`, [inv.id, keep0.sat_no, keep0.folio_no]); }
r = await call(sup, 'POST', `/api/sales/${inv.id}/delete-request`, { reason: 'x' });
assert.equal(r.code, 409); assert.equal(r.body.error, 'cfdi_active');
r = await call(dir, 'DELETE', `/api/sales/${inv.id}`);
assert.equal(r.code, 409); assert.equal(r.body.error, 'cfdi_active'); assert.ok(/SAT 취소/.test(r.body.note));
await query(`UPDATE cfdi_documents SET env='test' WHERE id=$1`, [docId]);
const keep = (await one(`SELECT sat_no, folio_no FROM sales_invoices WHERE id=$1`, [inv.id]));
r = await call(sup, 'POST', `/api/sales/${inv.id}/sat-no`, { sat_no: 'MANUAL-1' });
assert.equal(r.code, 200, '시험 발행만 있으면 SAT 번호 손 입력 가능');
await query(`UPDATE sales_invoices SET sat_no=$2, folio_no=$3 WHERE id=$1`, [inv.id, keep.sat_no, keep.folio_no]);
ok('매출 화면: 실제 발행이면 SAT 번호 수기 변경 · 삭제요청 · 디렉터 직접 삭제 모두 409 + 안내 · 시험 발행이면 손 입력 가능');

// 입금 → REP → 입금 삭제 가드
const acc = await one(`INSERT INTO accounts (name, currency) VALUES ('Banorte','MXN') RETURNING id`);
const pay = await one(`INSERT INTO sales_payments (customer_id, pay_date, account_id, amount) VALUES ($1, CURRENT_DATE, $2, 116) RETURNING id`, [cust.id, acc.id]);
const al = await one(`INSERT INTO sales_payment_allocations (payment_id, invoice_id, amount) VALUES ($1,$2,116) RETURNING id`, [pay.id, inv.id]);
r = await call(sup, 'GET', '/api/cfdi/pending/rep');
assert.equal(r.body.items.length, 1);
r = await call(sup, 'POST', `/api/cfdi/rep/${pay.id}/stamp`, {});
assert.equal(r.body.ok, true, JSON.stringify(r.body));
const repId = r.body.cfdi_id;
r = await call(dir, 'DELETE', `/api/ar/payments/${pay.id}`);
assert.equal(r.code, 400); assert.equal(r.body.error, 'rep_active');
r = await call(dir, 'DELETE', `/api/ar/allocations/${al.id}`);
assert.equal(r.body.error, 'rep_active');
r = await call(dir, 'PATCH', `/api/ar/allocations/${al.id}`, { amount: 100 });
assert.equal(r.body.error, 'rep_active');
ok('수금 화면: REP 나간 입금 삭제 · 반제 삭제 · 반제 수정 차단');

// 취소: 비디렉터 403 · 틀린 PIN 403 · REP 먼저
r = await call(sup, 'POST', `/api/cfdi/docs/${repId}/cancel`, { reason: '02', pin: '1234' });
assert.equal(r.code, 403);
r = await call(dir, 'POST', `/api/cfdi/docs/${repId}/cancel`, { reason: '02', pin: '0000' });
assert.equal(r.code, 403); assert.equal(r.body.error, 'bad_pin');
r = await call(dir, 'POST', `/api/cfdi/docs/${docId}/cancel`, { reason: '02', pin: '1234' });
assert.equal(r.code, 409); assert.equal(r.body.error, 'related_active');
r = await call(dir, 'POST', `/api/cfdi/docs/${repId}/cancel`, { reason: '02', pin: '1234' });
assert.equal(r.code, 200); assert.equal(r.body.status, 'cancel_requested');
ok('SAT 취소: 디렉터 + 본인 PIN · REP 살아 있으면 원 인보이스 취소 거부 · REP 취소 요청');

// 설정: 비디렉터 403 · 잘못된 CP 400
r = await call(sup, 'PUT', '/api/cfdi/settings', { expedition_zip: '64000' });
assert.equal(r.code, 403);
r = await call(dir, 'PUT', '/api/cfdi/settings', { expedition_zip: '640' });
assert.equal(r.code, 400);
r = await call(dir, 'PUT', '/api/cfdi/settings', { expedition_zip: '64000', serie_i: 'r ', go_live_date: '2026-12-15' });
assert.equal(r.body.ok, true); assert.equal(r.body.settings.serie_i, 'R'); assert.equal(r.body.settings.issuer_id, 'iss');
ok('설정: 디렉터만 · CP 5자리 검사 · 발행자 ID 유지');

// 고객 세무정보 저장 검사
r = await call(sup, 'PUT', `/api/cfdi/customers/${cust.id}/fiscal`, { fiscal_name: 'cliente siete s.a. de c.v.', tax_regime: '601', fiscal_zip: '64000', cfdi_use: 'G01' });
assert.equal(r.body.ok, true); assert.ok(r.body.warn);
r = await call(sup, 'PUT', `/api/cfdi/customers/${cust.id}/fiscal`, { fiscal_zip: '6400' });
assert.equal(r.code, 400);
r = await call(sal, 'GET', '/api/cfdi/customers?missing=0');
assert.equal(r.code, 200); assert.ok(r.body.items.length >= 1);
ok('고객 세무정보: 회사형태 경고 · CP 검사 · 열람');

// Clave SAT 일괄 채우기 — PRO 제외 · 같은 앞자리 · 디렉터만
await query(`INSERT INTO products (code, name, sat_code) VALUES ('X-2','b',NULL),('XQ-9','c',NULL),('PRO-TAZA','taza',NULL),('ZZ-1','z',NULL)`);
r = await call(sup, 'GET', '/api/cfdi/products/satcode-plan');
assert.equal(r.code, 200);
const gx = r.body.groups.find((g) => g.prefix === 'X'); assert.ok(gx); assert.equal(gx.suggested, '25174800'); assert.equal(gx.basis, 'alpha');
assert.ok(!r.body.groups.some((g) => g.products.some((p) => p.code.startsWith('PRO'))));
const gz = r.body.groups.find((g) => g.prefix === 'ZZ'); assert.equal(gz.basis, 'none');
r = await call(sup, 'POST', '/api/cfdi/products/satcode-apply', { items: [{ key: gx.key, sat_code: '25174800' }] });
assert.equal(r.code, 403);
r = await call(dir, 'POST', '/api/cfdi/products/satcode-apply', { items: [{ key: gz.key, sat_code: '123' }] });
assert.equal(r.code, 400);
r = await call(dir, 'POST', '/api/cfdi/products/satcode-apply', { items: [{ key: gx.key, sat_code: '25174800' }, { key: gz.key, sat_code: '25171900' }] });
assert.equal(r.body.ok, true); assert.equal(r.body.updated, 2);   // X-2(X) · ZZ-1(ZZ) — XQ-9 는 앞자리 XQ 라 별도 그룹(기준 없음)
assert.equal((await one(`SELECT sat_code FROM products WHERE code='X-2'`)).sat_code, '25174800');
assert.equal((await one(`SELECT sat_code FROM products WHERE code='XQ-9'`)).sat_code, null);
assert.equal((await one(`SELECT sat_code FROM products WHERE code='PRO-TAZA'`)).sat_code, null);
ok('Clave SAT 일괄: 같은 앞자리 제안 · PRO 제외 · 디렉터만 · 8자리 검사 · 적용');

// Clave SAT 붙여넣기 — 미리보기(발행담당) · 적용(디렉터) · 제품코드 > 긴 앞자리 > 짧은 앞자리 · 덮어쓰기
await query(`INSERT INTO products (code, name, sat_code) VALUES ('CBKH-28','a',NULL),('CBT-35','b','11111111'),('CRKH-1','c',NULL),('PRO-CB','p',NULL),('GV-10','g',NULL)`);
const rows = [{ key: 'CB', sat_code: '25174800' }, { key: 'CBKH', sat_code: '25172000' }, { key: 'CRKH-1', sat_code: '25171900', unit: 'H87' }, { key: 'GV', sat_code: '2517' }, { key: 'ZZZ', sat_code: '25174800' }];
r = await call(sup, 'POST', '/api/cfdi/products/satcode-paste', { rows, dry_run: true });
assert.equal(r.code, 200); assert.equal(r.body.summary.change, 2); assert.equal(r.body.summary.invalid, 1); assert.ok(r.body.unmatched.includes('ZZZ'));
assert.equal(r.body.rows.find((x) => x.key === 'CB').kept, 1);
r = await call(sup, 'POST', '/api/cfdi/products/satcode-paste', { rows, dry_run: false });
assert.equal(r.code, 403);
r = await call(dir, 'POST', '/api/cfdi/products/satcode-paste', { rows, dry_run: false, overwrite: true });
assert.equal(r.body.ok, true); assert.equal(r.body.updated, 3);
assert.equal((await one(`SELECT sat_code FROM products WHERE code='CBKH-28'`)).sat_code, '25172000');
assert.equal((await one(`SELECT sat_code FROM products WHERE code='CBT-35'`)).sat_code, '25174800');
assert.deepEqual(await one(`SELECT sat_code, sat_unit FROM products WHERE code='CRKH-1'`), { sat_code: '25171900', sat_unit: 'H87' });
assert.equal((await one(`SELECT sat_code FROM products WHERE code='PRO-CB'`)).sat_code, null);
ok('Clave SAT 붙여넣기: 미리보기 · 디렉터 적용 · 코드>긴 앞자리 · 덮어쓰기 · 단위 · PRO 제외 · 오류/미일치 표시');

// 인쇄본·메일 설정 (0372) — 디렉터만 · 형식 검사 · SMTP 키 등록부
assert.ok(SERVICES.some((s) => s.key === 'smtp' && s.fields.some((f) => f.name === 'SMTP_PASS' && f.secret) && s.fields.some((f) => f.name === 'SMTP_HOST' && !f.secret)));
const pm = { issuer_display_name: 'REFATRIX', issuer_address: 'Pedraplen 133', bank_name: 'BBVA', bank_account: '0119511938', bank_clabe: '012580001195119384', bank_beneficiary: 'Refatrix S de RL de CV',
  inquiry_label: 'Facturación', inquiry_whatsapp: '+52 81 1111 2222', inquiry_email: 'facturacion@refatrix.com.mx', sat_desc: { 25174203: 'Junta de bola', bad: 'x', 123: 'y' },
  mail_from: 'facturacion@refatrix.com.mx', mail_from_name: 'Refatrix Facturación', mail_cc: 'a@refatrix.com.mx; b@refatrix.com.mx', mail_bcc: '', mail_reply_to: 'cobranza@refatrix.com.mx' };
r = await call(sup, 'PUT', '/api/cfdi/settings/print-mail', pm);
assert.equal(r.code, 403);
r = await call(dir, 'PUT', '/api/cfdi/settings/print-mail', { ...pm, bank_clabe: '0125' });
assert.equal(r.code, 400); assert.equal(r.body.error, 'bad_clabe');
r = await call(dir, 'PUT', '/api/cfdi/settings/print-mail', { ...pm, mail_cc: 'a@refatrix.com.mx, nope' });
assert.equal(r.code, 400); assert.match(r.body.note, /nope/);
r = await call(dir, 'PUT', '/api/cfdi/settings/print-mail', pm);
assert.equal(r.code, 200, JSON.stringify(r.body));
const sx = await one(`SELECT mail_cc, mail_bcc, sat_desc, inquiry_whatsapp, bank_clabe FROM cfdi_settings`);
assert.equal(sx.mail_cc, 'a@refatrix.com.mx, b@refatrix.com.mx'); assert.equal(sx.mail_bcc, null); assert.deepEqual(sx.sat_desc, { 25174203: 'Junta de bola' });
r = await call(sup, 'GET', '/api/cfdi/meta');
assert.equal(r.body.mail_ready, false); assert.equal(r.body.settings.mail_from, 'facturacion@refatrix.com.mx');
r = await call(dir, 'POST', '/api/cfdi/mail/test', { to: 'x@y.mx' });
assert.equal(r.code, 409); assert.match(r.body.note, /SMTP/);
r = await call(sup, 'POST', `/api/cfdi/docs/${docId}/abandon`);
assert.equal(r.code, 403);
ok('인쇄본·메일 설정: 디렉터만 · CLABE·메일 형식 검사 · Clave SAT 설명 8자리만 · SMTP 없으면 시험 메일 409 · 정리는 디렉터');

// 매출 확정 목록 「인보이스 출력」: 견적(quote) 권한만 있는 영업 — 자기 가시 팀 고객 인보이스만 인쇄용 3개 API
{
  const tA = await one(`INSERT INTO sales_teams (name, sort_order) VALUES ('Equipo A', 91) RETURNING id`);
  const tB = await one(`INSERT INTO sales_teams (name, sort_order) VALUES ('Equipo B', 92) RETURNING id`);
  const q = await one(`INSERT INTO users (name, role, pin_hash, team_id) VALUES ('Vendedor Q','sales','x',$1) RETURNING id`, [tA.id]);
  await query(`INSERT INTO user_page_access (user_id, page_key, device_req, access) VALUES ($1,'quote','anywhere','edit')`, [q.id]);
  await query(`UPDATE customers SET team_id=$1 WHERE id=$2`, [tA.id, cust.id]);
  const cB = await one(`INSERT INTO customers (code, name, team_id) VALUES ('C-8','Otro equipo',$1) RETURNING id`, [tB.id]);
  const invB = await one(`INSERT INTO sales_invoices (customer_id, inv_date, credit_days, subtotal_mxn, iva_mxn, total_mxn, status) VALUES ($1, CURRENT_DATE, 0, 100, 16, 116, 'posted') RETURNING id`, [cB.id]);
  r = await call(q, 'GET', `/api/cfdi/invoice/${inv.id}`);
  assert.equal(r.code, 200, JSON.stringify(r.body));
  r = await call(q, 'GET', `/api/cfdi/docs/${docId}/file/pdf`);
  assert.notEqual(r.code, 403);
  r = await call(q, 'GET', `/api/cfdi/invoice/${invB.id}`);
  assert.equal(r.code, 403); assert.equal(r.body.error, 'forbidden_team');
  r = await call(q, 'POST', `/api/cfdi/invoice/${invB.id}/draft-pdf`, {});
  assert.equal(r.code, 403); assert.equal(r.body.error, 'forbidden_team');
  r = await call(q, 'GET', '/api/cfdi/docs');
  assert.equal(r.code, 403);
  r = await call(q, 'POST', `/api/cfdi/invoice/${inv.id}/preview`, {});
  assert.equal(r.code, 403);
  r = await call(sup, 'GET', `/api/cfdi/invoice/${invB.id}`);
  assert.equal(r.code, 200);
  ok('인보이스 출력: 견적 권한 영업 = 자기 팀 고객 인쇄 3개 API만 · 다른 팀 403 · CFDI 화면 API 403 · 영업지원 전체');
}

console.log(`\nCFDI 라우트: ${pass} 통과`);
await app.close(); await pool.end(); process.exit(0);
