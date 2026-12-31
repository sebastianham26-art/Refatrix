// sales_analysis.test.mjs (2026-12-31 · 영업 › 판매분석)
//   A. 단위  B. E2E — TEST_PG_URL 이 있을 때(마이그레이션 끝난 DB) 실제 PostgreSQL + buildApp().inject
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
const PG = process.env.TEST_PG_URL;
if (PG) process.env.DATABASE_URL = PG;
const S = await import('../src/salesAnalysis.js');

test('A1 카테고리 — 6대 + Kit · PRO · Otros', () => {
  assert.equal(S.anaCat('ROTULA INFERIOR', 'CB0336'), 'rotula');
  assert.equal(S.anaCat('HORQUILLA CON ROTULA', 'CQ1'), 'horquilla');
  assert.equal(S.anaCat('BUJE DE HORQUILLA', 'GV0273'), 'buje');
  assert.equal(S.anaCat('BUJE', 'GV0273'), 'buje');
  assert.equal(S.anaCat('KIT VERSA', 'K0001'), 'kit'); assert.equal(S.anaCat('GORRA', 'PRO-CAP'), 'pro');
  assert.equal(S.anaCat('AMORTIGUADOR', 'GY1'), 'etc');
});
test('A2 권한 — 화면 · 고객 범위 · 이익률', () => {
  const p = (role, pages = {}, teamId = 7) => ({ role, pages, teamId, teamAccess: [] });
  assert.equal(S.canOpen(p('director')), true); assert.equal(S.canOpen(p('socio')), true);
  assert.equal(S.canOpen(p('sales', { quote: 'anywhere' })), true); assert.equal(S.canOpen(p('warehouse')), false);
  assert.equal(S.analysisTeams(p('director')), null); assert.equal(S.analysisTeams(p('socio')), null);
  assert.deepEqual(S.analysisTeams(p('sales')), [7]); assert.deepEqual(S.analysisTeams(p('sales', {}, null)), [-1]);
  assert.equal(S.canMargin(p('director')), true); assert.equal(S.canMargin(p('sales', { sales: 'anywhere' })), false);
  assert.equal(S.canMargin(p('socio')), false); assert.equal(S.canMargin(p('socio', { grossprofit: 'anywhere' })), true);
});
test('A3 차종 묶기 — 표기 차이 · 메이커 여럿', () => {
  const { vehicles, apps } = S.buildVehicles([
    { product_id: '1', maker: 'HONDA', model: 'CR-V', year_from: 2010, year_to: 2015 }, { product_id: 2, maker: 'HONDA', model: 'CRV', year_from: 2016, year_to: null },
    { product_id: 2, maker: 'HONDA', model: 'CR-V', year_from: 2010, year_to: 2015 }, { product_id: 1, maker: 'CHEVROLET, GMC', model: 'Aveo I', year_from: 2008, year_to: 2018 }]);
  assert.deepEqual(vehicles.map((v) => v.name), ['HONDA CR-V', 'CHEVROLET Aveo I']); assert.equal(vehicles[1].makers, 'CHEVROLET GMC');
  assert.deepEqual(apps.get(2), [[0, 2016, null], [0, 2010, 2015]]);
});

let app = null, pool = null;
after(async () => {
  if (pool) {
    const P = `(SELECT id FROM products WHERE code LIKE 'SA9%')`;
    for (const s of [`DELETE FROM quotes WHERE memo='SA'`, `DELETE FROM stock_shortages WHERE product_id IN ${P}`, `DELETE FROM sales_invoice_lines WHERE product_id IN ${P}`,
      `DELETE FROM sales_invoices WHERE memo='SA'`, `DELETE FROM product_applications WHERE product_id IN ${P}`, `DELETE FROM products WHERE code LIKE 'SA9%'`,
      `DELETE FROM customers WHERE code LIKE 'SA-%'`, `DELETE FROM user_page_access WHERE user_id IN (SELECT id FROM users WHERE login_id LIKE 'sa_t_%')`,
      `DELETE FROM users WHERE login_id LIKE 'sa_t_%'`, `DELETE FROM sales_teams WHERE name LIKE 'SA-%'`]) await pool.query(s);
  }
  if (app) await app.close();
  if (pool) await pool.end();
  setTimeout(() => process.exit(0), 50).unref();
});

test('B E2E 판매분석 API', { skip: !PG && 'TEST_PG_URL 없음' }, async () => {
  ({ pool } = await import('../src/db.js'));
  const { buildApp } = await import('../src/server.js');
  const { mxToday } = await import('../src/priceMaster.js');
  app = buildApp(); await app.ready();
  const q = async (s, p) => (await pool.query(s, p)).rows; const id = async (s, p) => Number((await q(s, p))[0].id);
  const today = mxToday();
  const T1 = await id(`INSERT INTO sales_teams (name) VALUES ('SA-1') RETURNING id`), T2 = await id(`INSERT INTO sales_teams (name) VALUES ('SA-2') RETURNING id`);
  const U = {};
  for (const [l, role, team] of [['dir', 'director', null], ['soc', 'socio', null], ['v1', 'sales', T1], ['wh', 'warehouse', null], ['gp', 'treasury', T1]]) {
    const u = await id(`INSERT INTO users (login_id,name,role,pin_hash,team_id) VALUES ($1,$1,$2,'x',$3) RETURNING id`, ['sa_t_' + l, role, team]);
    U[l] = { id: u, tok: app.jwt.sign({ sub: u, role }) };
  }
  await q(`INSERT INTO user_page_access (user_id,page_key) VALUES ($1,'quote'),($2,'sales'),($2,'grossprofit')`, [U.v1.id, U.gp.id]);
  const C1 = await id(`INSERT INTO customers (code,name,team_id,owner_id) VALUES ('SA-1','Uno',$1,$2) RETURNING id`, [T1, U.v1.id]);
  const C2 = await id(`INSERT INTO customers (code,name,team_id) VALUES ('SA-2','Dos',$1) RETURNING id`, [T2]);
  const P = {};
  for (const [c, n, s] of [['SA9001', 'ROTULA', 100], ['SA9002', 'HORQUILLA', 10], ['SA9003', 'TORNILLO ESTABILIZADOR', 0], ['SA9004', 'BUJE', 0]])
    P[c] = await id(`INSERT INTO products (code,name,stock_qty) VALUES ($1,$2,$3) RETURNING id`, [c, n, s]);
  await q(`INSERT INTO product_applications (product_id,app_text,maker,model,year_from,year_to) VALUES ($1,'x','NISSAN','Versa',2012,2019),($1,'x','NISSAN','March',2011,2025),($2,'x','NISSAN','Versa',2012,2019)`, [P.SA9001, P.SA9002]);
  const inv = async (c, d, status, lines, del = null) => { const i = await id(`INSERT INTO sales_invoices (customer_id,inv_date,status,memo,deleted_at,folio_no) VALUES ($1,$2,$3,'SA',$4,'F1') RETURNING id`, [c, d, status, del]);
    for (const [p, n] of lines) await q(`INSERT INTO sales_invoice_lines (invoice_id,product_id,qty,list_price,unit_price,line_amount_mxn,applied_unit_cost) VALUES ($1,$2,$3,100,50,$4,30)`, [i, P[p], n, n * 50]); };
  await inv(C1, today, 'posted', [['SA9001', 4], ['SA9001', 6]]);          // 같은 제품 두 줄 → 한 줄로
  await inv(C2, today, 'posted', [['SA9002', 2]]);
  await inv(C1, today, 'delete_pending', [['SA9001', 777]]); await inv(C1, today, 'posted', [['SA9001', 888]], new Date());
  await inv(C1, '2015-01-01', 'posted', [['SA9001', 999]]);
  const quote = async (c, status, p, n, res, exp, ivn = null) => { const i = await id(`INSERT INTO quotes (customer_id,quote_date,status,memo,reserve_expires_at) VALUES ($1,$2,$3,'SA',${exp}) RETURNING id`, [c, today, status]);
    await q(`INSERT INTO quote_lines (quote_id,product_id,qty,reserved_qty) VALUES ($1,$2,$3,$4)`, [i, P[p], n, res]); };
  await quote(C1, 'draft', 'SA9002', 5, 3, `now() + interval '5 hours'`);     // 살아 있는 예약 3
  await quote(C2, 'expired', 'SA9001', 8, 8, `now() - interval '5 days'`);    // 만료 → 예약 아님
  await quote(C1, 'cancelled', 'SA9004', 9, 0, 'NULL'); await quote(C1, 'pricelist', 'SA9004', 9, 0, 'NULL');
  const short = (p, n, r, s) => q(`INSERT INTO stock_shortages (product_id,customer_id,requested_qty,shortage_qty,resolved_qty,status,occurred_at) VALUES ($1,$2,$3,$3,$4,$5,$6)`, [P[p], C1, n, r, s, today]);
  await short('SA9003', 10, 4, 'open'); await short('SA9004', 10, 0, 'cancelled');

  const get = async (u) => { const r = await app.inject({ url: '/api/sales-analysis', headers: u ? { authorization: 'Bearer ' + U[u].tok } : {} }); return { s: r.statusCode, b: r.json() }; };
  assert.equal((await get()).s, 401); assert.equal((await get('wh')).s, 403);
  const d = (await get('dir')).b, ix = (c) => d.products.findIndex((p) => p.code === c), ci = (n) => d.customers.findIndex((c) => c.name === n);
  assert.equal(d.scope, 'all'); assert.equal(d.months.length, 36); assert.equal(d.months[35], today.slice(0, 7)); assert.equal(d.margin, true);
  const mine = d.lines.filter((l) => d.products[l[1]].code.startsWith('SA9'));
  assert.deepEqual(mine.map((l) => l.slice(1)), [[ix('SA9001'), 10, 500, 300], [ix('SA9002'), 2, 100, 60]]);
  assert.deepEqual(d.invoices[mine[0][0]], [today, ci('Uno'), 'F1']);
  assert.equal(d.products[ix('SA9002')].av, 7, '10 − 예약 3'); assert.equal(d.products[ix('SA9001')].av, 100, '만료 예약은 빼지 않음');
  assert.equal(ix('SA9004'), -1, '취소 견적·pricelist·취소 부족만 있는 제품은 없음');
  assert.deepEqual(d.lost.filter((x) => x[1] === ix('SA9003')), [[ci('Uno'), ix('SA9003'), 6, today]]);
  assert.deepEqual(d.quoted.filter((x) => [ix('SA9001'), ix('SA9002')].includes(x[1])).map((x) => [x[0], x[1], x[2], x[4]]).sort(), [[ci('Uno'), ix('SA9002'), 5, 1], [ci('Dos'), ix('SA9001'), 8, 0]].sort());
  assert.deepEqual(d.products[ix('SA9001')].apps.map((a) => d.vehicles[a[0]].name), ['NISSAN Versa', 'NISSAN March']);
  assert.equal(d.customers[ci('Uno')].rep, 'sa_t_v1');
  assert.equal((await get('soc')).b.scope, 'all');  assert.equal((await get('soc')).b.margin, false);
  // 영업사원 — 자기 팀만 · 원가 없음
  const v = (await get('v1')).b; assert.equal(v.scope, 'team'); assert.equal(v.margin, false);
  assert.deepEqual(v.customers.map((c) => c.name), ['Uno']); assert.ok(v.lines.every((l) => l.length === 4)); assert.ok(!JSON.stringify(v).includes('Dos'));
  assert.ok(v.quoted.every((x) => x[0] === 0) && v.lost.every((x) => x[0] === 0));
  const g = (await get('gp')).b; assert.equal(g.margin, true); assert.deepEqual(g.customers.map((c) => c.name), ['Uno']);
  const gz = await app.inject({ url: '/api/sales-analysis', headers: { authorization: 'Bearer ' + U.dir.tok, 'accept-encoding': 'gzip' } });
  assert.equal(gz.headers['content-encoding'], 'gzip');
});
