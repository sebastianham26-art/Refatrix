// =====================================================================
// baw_column_1214.test.mjs — 2026-12-14 · [REFATRIX-BAW-COLUMN] ERP 제품(CTR) BAW 코드 칸 (0385)
//   A. 순수 — splitBaw · formatBaw · normValue('baw') · mergeDraft(baw 안 보내면 그대로)
//   B. 실제 서버 + PostgreSQL(TEST_PG_URL) — 요청서 6번 시험 ①~⑥ + 추가 점검
//      ① confirm baw "ZZBAW1 // ZZBAW2" → 200 · 응답 baw · 이력 1건 · 색인 2줄
//      ② 같은 제품 baw 없이 scode 만 confirm → baw 유지
//      ③ GET /items?q=zzbaw1(소문자) · zz-baw 1(하이픈 · 공백) → 그 제품
//      ④ 견적 코드 해석 ZZBAW2 → 그 CTR(matched_by xref · xref.source product_baw) · BAW 브랜드 지정도 · GROB 지정이면 안 걸림
//      ⑤ health.routes 에 items.baw · migrations.products_baw
//      ⑥ 시험 값 지우기
//      + rev 다르면 409 · 신규 CTR(create) baw · ERP 제품 수정(PATCH) baw · 이력 · 제품 검색 · 제품찾기 · 엑셀 · 개발요청 자동 매칭
//      + 크로스레퍼런스 마스터 BAW 는 baw_xref 로(baw 는 제품 칸) · 지문(확인완료)은 baw 로 바뀌지 않음
//   실행: TEST_PG_URL=postgres://... node --test --test-concurrency=1 test/baw_column_1214.test.mjs
// =====================================================================
import { test, after } from 'node:test';
import assert from 'node:assert/strict';

const PG = process.env.TEST_PG_URL || '';
if (PG) process.env.DATABASE_URL = PG;
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-baw-1214';
process.env.PRODUCT_PUSH_DEBOUNCE_MS = '20';
const B = await import('../src/bawCodes.js');
const C = await import('../src/pfCatalog.js');

test('A. 순수 규칙', () => {
  assert.deepEqual(B.splitBaw('ba582 //BA582E//  ba-582p ; BA582'), ['BA582', 'BA582E', 'BA-582P']);
  assert.equal(B.formatBaw(' zzbaw1 // ZZBAW2 '), 'ZZBAW1 // ZZBAW2');
  assert.equal(B.formatBaw('  '), '');
  assert.equal(B.normBaw('ba-582 e'), 'BA582E');
  assert.equal(C.normValue('baw', 'ba582//BA582'), 'BA582');
  assert.equal(C.normValue('baw', ''), null);
  assert.ok(C.eqF('baw', 'BA582 // BA582E', 'ba582//ba582e'), '구분자 · 대소문자 달라도 같은 값');
  assert.ok(C.PF_FIELDS.includes('baw'));
  // baw 를 보내지 않으면 수정안에 baw 가 생기지 않는다(= 확인 때 기존 값 그대로)
  const cur = { name: 'X', scode: '1', app: null, oe: null, material: null, pos: null, baw: 'BA1' };
  const m = C.mergeDraft(cur, {}, { scode: '2' }, { scode: '1' });
  assert.deepEqual(Object.keys(m.draft), ['scode']);
  assert.deepEqual(C.staleFields(cur, m.draft, { scode: '1' }), [], 'loaded 에 baw 가 없으면 baw 는 검사하지 않는다');
});

test('B. 요청서 6번 시험 + 추가 점검', { skip: !PG && 'TEST_PG_URL 없음' }, async (t) => {
  const { query, pool } = await import('../src/db.js');
  const TAG = 'BWZ' + String(Date.now() % 9000 + 1000).replace(/\d/g, (d) => 'ABCDEFGHIJ'[d]);
  const MINE = `SELECT id FROM products WHERE code LIKE '${TAG}%'`;
  async function cleanup() {
    await query(`DELETE FROM product_dev_requests WHERE input_code LIKE 'ZZBAW%' OR input_code LIKE '${TAG}%'`).catch(() => {});
    for (const tb of ['pf_catalog_confirms', 'pf_catalog_review', 'pf_catalog_creates', 'product_change_log', 'product_factory_log', 'product_syd_codes',
      'product_applications', 'product_oe_codes', 'product_xref_codes', 'product_baw_codes'])
      await query(`DELETE FROM ${tb} WHERE product_id IN (${MINE})`).catch(() => {});
    await query(`DELETE FROM crm_customer_outbox WHERE entity='product'`).catch(() => {});
    await query(`DELETE FROM products WHERE id IN (${MINE})`).catch(() => {});
    await query(`DELETE FROM users WHERE login_id LIKE 'bwdir%'`).catch(() => {});
  }
  after(async () => { await cleanup().catch((e) => console.error('cleanup', e.message)); await pool.end().catch(() => {}); setTimeout(() => process.exit(process.exitCode || 0), 300); });

  const SV = await import('../src/surveyViewer.js');
  const keepLog = SV.platformApi.log;
  SV.platformApi.log = async (tok) => (tok.startsWith('aaaaaaaa') ? { ok: true } : { ok: false, invalid: true });
  t.after(() => { SV.platformApi.log = keepLog; });
  const { buildApp } = await import('../src/server.js');
  const app = buildApp(); await app.ready();
  t.after(() => app.close());
  const call = (h, method, url, payload) => app.inject({ method, url, payload, headers: h });
  const one = async (sql, a) => (await query(sql, a)).rows[0];
  await cleanup();

  const lg = await call({}, 'POST', '/api/pf-catalog/login', { token: 'aaaaaaaa-1111-4111-8111-111111111111', name: 'CTR Kim', user_key: 'k1' });
  assert.equal(lg.statusCode, 200, lg.body);
  const H = { authorization: 'Bearer ' + lg.json().token };
  const dir = await one(`INSERT INTO users (name, role, pin_hash, login_id) VALUES ('BW Dir','director','x',$1) RETURNING id`, ['bwdir' + TAG.toLowerCase()]);
  const D = { authorization: 'Bearer ' + app.jwt.sign({ sub: Number(dir.id), role: 'director' }) };

  const p = await one(`INSERT INTO products (code, name, scode, app, list_price, stock_qty) VALUES ($1,'ROTULA',$2,'KIA Rio 2018',100,5) RETURNING id, baw`, [TAG + '1', TAG + 'S1']);
  assert.equal(p.baw, '', '기본값 빈 문자열');
  await query(`INSERT INTO product_syd_codes (product_id, syd_code) VALUES ($1,$2)`, [p.id, TAG + 'S1']);
  const pid = Number(p.id);
  const item = async () => (await call(H, 'GET', `/api/pf-catalog/items/${pid}`)).json();

  // ⑤ health
  let r = await call({}, 'GET', '/api/pf-catalog/health');
  assert.equal(r.statusCode, 200);
  assert.ok(r.json().routes.includes('items.baw'), 'routes.items.baw');
  assert.equal(r.json().migrations.products_baw, true);
  assert.equal(r.json().version, '2026-12-15');   // 12-15 sample-results(BAW 칸 그대로)

  // 목록 · 상세 — baw 칸(빈 값) · 미검토
  let it = await item();
  assert.equal(it.baw, ''); assert.equal(it.status, 'pending');
  const rev0 = it.rev;

  // ① confirm baw
  const loaded = { name: it.name, scode: it.scode, app: it.app, oe: it.oe, material: it.material, baw: it.baw };
  r = await call(H, 'POST', `/api/pf-catalog/items/${pid}/confirm`, {
    fields: { ...loaded, baw: 'ZZBAW1 // zzbaw2' }, resolve: {}, note: 'BAW 카탈로그 · 판정 적용 · BAW ZZBAW2 · CTR Kim', loaded, rev: rev0 });
  assert.equal(r.statusCode, 200, r.body);
  let j = r.json();
  assert.equal(j.item.baw, 'ZZBAW1 // ZZBAW2', '응답 baw');
  assert.deepEqual(Object.keys(j.applied), ['baw']);
  assert.deepEqual(j.applied.baw, { from: '', to: 'ZZBAW1 // ZZBAW2' });
  assert.notEqual(j.item.rev, rev0, 'rev 바뀜');
  assert.equal((await one(`SELECT baw FROM products WHERE id=$1`, [pid])).baw, 'ZZBAW1 // ZZBAW2');
  assert.deepEqual((await query(`SELECT baw_norm FROM product_baw_codes WHERE product_id=$1 ORDER BY 1`, [pid])).rows.map((x) => x.baw_norm), ['ZZBAW1', 'ZZBAW2']);
  let hist = (await query(`SELECT source, changes FROM product_change_log WHERE product_id=$1 ORDER BY id`, [pid])).rows;
  assert.equal(hist.length, 1, '이력 1건');
  assert.equal(hist[0].source, 'platform');
  assert.deepEqual(hist[0].changes.baw, { from: '', to: 'ZZBAW1 // ZZBAW2' });
  assert.equal(hist[0].changes._pf.to, 'CTR Kim');
  const cf = await one(`SELECT note FROM pf_catalog_confirms WHERE product_id=$1 ORDER BY id DESC LIMIT 1`, [pid]);
  assert.match(cf.note, /BAW 카탈로그/);
  it = await item();
  assert.equal(it.status, 'ok');
  assert.ok(it.history.some((h) => h.parts.some((x) => x.field === 'baw')), '상세 이력에 baw');

  // 같은 rev 로 다시 → 409 + message · current
  r = await call(H, 'POST', `/api/pf-catalog/items/${pid}/confirm`, { fields: { baw: 'ZZBAW3' }, loaded: { baw: '' }, rev: rev0 });
  assert.equal(r.statusCode, 409, r.body);
  assert.equal(r.json().error, 'stale_review'); assert.ok(r.json().message); assert.equal(r.json().current.baw, 'ZZBAW1 // ZZBAW2');
  await call(H, 'DELETE', `/api/pf-catalog/items/${pid}/draft`);

  // ② baw 없이 scode 만 → baw 유지
  it = await item();
  r = await call(H, 'POST', `/api/pf-catalog/items/${pid}/confirm`, {
    fields: { name: it.name, scode: TAG + 'S1 // ' + TAG + 'S2', app: it.app, oe: it.oe, material: it.material },
    loaded: { name: it.name, scode: it.scode, app: it.app, oe: it.oe, material: it.material }, rev: it.rev, note: 'SYD 카탈로그' });
  assert.equal(r.statusCode, 200, r.body);
  assert.deepEqual(Object.keys(r.json().applied), ['scode']);
  assert.equal(r.json().item.baw, 'ZZBAW1 // ZZBAW2', 'baw 유지');
  assert.equal((await query(`SELECT 1 FROM product_baw_codes WHERE product_id=$1`, [pid])).rows.length, 2, '색인 유지');

  // ERP 에서 BAW 만 고쳐도 SYD 카탈로그 확인완료는 그대로(지문에 baw 없음)
  // ③ q 검색 — 소문자 · 하이픈 · 공백
  for (const q of ['zzbaw1', 'zz-baw 2', 'ZZBAW']) {
    r = await call(H, 'GET', `/api/pf-catalog/items?q=${encodeURIComponent(q)}&active=all&limit=50`);
    assert.equal(r.statusCode, 200, r.body);
    assert.ok(r.json().items.some((x) => x.id === pid), 'q=' + q);
  }
  r = await call(H, 'GET', `/api/pf-catalog/items?q=zzbaw1&active=all&fields=code,baw`);
  assert.deepEqual(Object.keys(r.json().items.find((x) => x.id === pid)).sort(), ['baw', 'code', 'id', 'rev']);
  assert.ok('baw_xref' in (await call(H, 'GET', `/api/pf-catalog/items?q=zzbaw1&active=all`)).json().items[0], '마스터 BAW 는 baw_xref');

  // ④ 견적 코드 해석
  r = await call(D, 'GET', `/api/quotes/resolve-code?code=ZZBAW2`);
  assert.equal(r.statusCode, 200, r.body);
  j = r.json();
  assert.equal(j.matches.length, 1); assert.equal(j.matches[0].ctr_code, TAG + '1');
  assert.equal(j.matches[0].matched_by, 'xref'); assert.equal(j.source, 'xref');
  assert.deepEqual(j.matches[0].xref, { brand: 'BAW', code: 'ZZBAW2', syd: null, source: 'product_baw' });
  r = await call(D, 'GET', `/api/quotes/resolve-code?code=zz-baw2&brand=BAW`);
  assert.equal(r.json().matches[0]?.ctr_code, TAG + '1', 'BAW 브랜드 지정 · 하이픈');
  r = await call(D, 'GET', `/api/quotes/resolve-code?code=ZZBAW2&brand=GROB`);
  assert.equal(r.json().matches.length, 0, 'GROB 를 고르면 BAW 칸은 보지 않는다');
  // 견적 화면 제품 검색(자동완성)
  r = await call(D, 'GET', `/api/quotes/search-code?q=zzbaw1`);
  assert.equal(r.statusCode, 200, r.body); assert.ok((r.json().items || []).some((x) => Number(x.product_id) === pid), 'quote search ' + r.body.slice(0, 200));

  // 개발요청 자동 매칭 — 예전에 ZZBAW2 로 들어온 미완료 개발요청 → 개발완료(그 CTR)
  const DM = await import('../src/devMatchSweep.js');
  const cust = await one(`SELECT id FROM customers LIMIT 1`);
  let dr = null;
  try {
    dr = await one(`INSERT INTO product_dev_requests (input_code, status, customer_id) VALUES ('ZZBAW2','received',$1) RETURNING id`, [cust ? cust.id : null]);
  } catch (e) { console.error('dev request insert skipped:', e.message); }
  if (dr) {
    await DM.sweepDevRequestMatches({ userId: Number(dir.id) });
    const d2 = await one(`SELECT status, result_ctr_code FROM product_dev_requests WHERE id=$1`, [dr.id]);
    assert.equal(d2.status, 'developed'); assert.equal(d2.result_ctr_code, TAG + '1');
  }

  // ERP 제품 화면 — 상세(master) · 수정(PATCH) · 이력 · 목록 검색 · 엑셀
  r = await call(D, 'GET', `/api/products/${pid}/master`);
  assert.equal(r.json().baw, 'ZZBAW1 // ZZBAW2'); assert.equal(r.json().baw_ready, true);
  r = await call(D, 'PATCH', `/api/products/${pid}`, { baw: 'zzbaw1//ZZBAW3' });
  assert.equal(r.statusCode, 200, r.body); assert.deepEqual(r.json().changed, ['baw']);
  assert.deepEqual((await query(`SELECT baw_norm FROM product_baw_codes WHERE product_id=$1 ORDER BY 1`, [pid])).rows.map((x) => x.baw_norm), ['ZZBAW1', 'ZZBAW3']);
  hist = (await query(`SELECT source, changes FROM product_change_log WHERE product_id=$1 ORDER BY id DESC LIMIT 1`, [pid])).rows[0];
  assert.equal(hist.source, 'manual'); assert.deepEqual(hist.changes.baw, { from: 'ZZBAW1 // ZZBAW2', to: 'ZZBAW1 // ZZBAW3' });
  r = await call(D, 'PATCH', `/api/products/${pid}`, { name: 'ROTULA' });
  assert.equal((await one(`SELECT baw FROM products WHERE id=$1`, [pid])).baw, 'ZZBAW1 // ZZBAW3', 'baw 안 보내면 그대로');
  assert.equal((await item()).status, 'ok', 'BAW 수정은 SYD 카탈로그 확인완료를 뒤집지 않는다');
  r = await call(D, 'GET', `/api/products?q=zz-baw3&limit=20`);
  assert.equal(r.statusCode, 200, r.body);
  const row = r.json().items.find((x) => Number(x.id) === pid);
  assert.ok(row, '제품 검색 BAW'); assert.equal(row.baw, 'ZZBAW1 // ZZBAW3');
  assert.deepEqual(row.xref_hit, { brand: 'BAW', code: 'ZZBAW3', syd: null, source: 'product_baw' });
  r = await call(D, 'GET', `/api/finder/search?q=zzbaw3`);
  assert.ok(r.json().items.some((x) => Number(x.product_id ?? x.id) === pid || x.ctr === TAG + '1'), '제품찾기 ' + r.body.slice(0, 200));
  r = await call(D, 'GET', `/api/products/master-export`);
  assert.equal(r.json().items.find((x) => x.code === TAG + '1').baw, 'ZZBAW1 // ZZBAW3', '엑셀 BAW 열');

  // 신규 CTR 생성(create) — baw 오면 저장, 없으면 빈 값
  r = await call(H, 'POST', '/api/pf-catalog/items', { code: TAG + '2', name: 'TERMINAL', scode: TAG + 'S9', baw: 'zzbaw9 // ZZBAW9', category: 'tre' });
  assert.equal(r.statusCode, 201, r.body);
  assert.equal(r.json().item.baw, 'ZZBAW9');
  const p2 = Number(r.json().item.id);
  assert.equal((await query(`SELECT 1 FROM product_baw_codes WHERE product_id=$1 AND baw_norm='ZZBAW9'`, [p2])).rows.length, 1);
  r = await call(H, 'POST', '/api/pf-catalog/items', { code: TAG + '3', name: 'BUJE', category: 'bush' });
  assert.equal(r.statusCode, 201, r.body); assert.equal(r.json().item.baw, '');

  // 같은 BAW 가 두 CTR 에 — 막지 않는다 · 견적은 후보 2개
  r = await call(D, 'PATCH', `/api/products/${p2}`, { baw: 'ZZBAW9 // ZZBAW3' });
  assert.equal(r.statusCode, 200, r.body);
  r = await call(D, 'GET', `/api/quotes/resolve-code?code=ZZBAW3`);
  assert.equal(r.json().matches.length, 2, '한 BAW → 여러 CTR 허용');

  // ⑥ 시험 값 지우기 — confirm 으로 비운다(빈 값 = '')
  it = await item();
  r = await call(H, 'POST', `/api/pf-catalog/items/${pid}/confirm`, { fields: { baw: '' }, loaded: { baw: it.baw }, rev: it.rev, note: '시험 값 지우기' });
  assert.equal(r.statusCode, 200, r.body);
  assert.equal(r.json().item.baw, '');
  assert.equal((await one(`SELECT baw FROM products WHERE id=$1`, [pid])).baw, '');
  assert.equal((await query(`SELECT 1 FROM product_baw_codes WHERE product_id=$1`, [pid])).rows.length, 0);
  r = await call(D, 'GET', `/api/quotes/resolve-code?code=ZZBAW1`);
  assert.equal(r.json().matches.length, 0, '지우면 매칭도 없음');
});
