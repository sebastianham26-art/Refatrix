// 2026-12-17 · SYD 「IT」 접미사 코드(중복 수입 SKU)를 가격 비교에서 제외 — 실 PostgreSQL 종단 테스트
//   실행: PGADMIN_URL=postgres://postgres@localhost:5432/postgres PG_TEMPLATE=<migrations/*.sql 전부 적용한 DB> node test/syd_it_exclude_pg.test.mjs
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import pg from 'pg';
const ADMIN = process.env.PGADMIN_URL || '';
if (!ADMIN || !process.env.PG_TEMPLATE) { console.log('PGADMIN_URL · PG_TEMPLATE 없음 — 건너뜀'); process.exit(0); }
const DB = 'pmtest_sydit1217';
{ const a = new pg.Client({ connectionString: ADMIN }); await a.connect();
  await a.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`); await a.query(`CREATE DATABASE ${DB} TEMPLATE ${process.env.PG_TEMPLATE}`); await a.end(); }
{ const u = new URL(ADMIN); u.pathname = '/' + DB; process.env.DATABASE_URL = u.toString(); }
const { pool, query } = await import('../src/db.js');
const { hashPin } = await import('../src/auth.js');
const PM = await import('../src/priceMaster.js');
const priceMasterRoutes = (await import('../src/routes/priceMasterRoutes.js')).default;
const compPriceRoutes = (await import('../src/routes/compPriceRoutes.js')).default;
let pass = 0, fail = 0;
async function t(name, fn) { try { await fn(); pass++; console.log('  ✔', name); } catch (e) { fail++; console.log('  ✘', name, '\n     ', e.message.split('\n').slice(0, 6).join('\n      ')); } }

await query(`INSERT INTO users (id,name,login_id,role,pin_hash) OVERRIDING SYSTEM VALUE VALUES (1,'Sebastian','seb','director',$1)
  ON CONFLICT (id) DO UPDATE SET role='director', pin_hash=EXCLUDED.pin_hash`, [hashPin('1234')]);
const app = Fastify();
app.decorateRequest('jwtVerify', async function () { this.user = { sub: 1 }; });
app.register(priceMasterRoutes); app.register(compPriceRoutes); await app.ready();
const get = async (u) => { const r = await app.inject({ method: 'GET', url: u }); return { status: r.statusCode, ...r.json() }; };

const prod = async (code, list, syd) => Number((await query(`INSERT INTO products (code,name,list_price,list_price_syd) VALUES ($1,'X',$2,$3) RETURNING id`, [code, list, syd])).rows[0].id);
const P1 = await prod('CB1003', 300, 150);    // 1003002 + 1003002IT → 예전 동기화가 IT(150) 를 잡았던 상태
const P2 = await prod('CL1247', 200, 80);     // 12475475-LIT 만 → IT 로만 이어짐
const P3 = await prod('CK0001', 500, null);   // YS4Z-KIT → 진짜 KIT 코드
await query(`INSERT INTO product_syd_codes (product_id, syd_code) VALUES ($1,'1003002'),($1,'1003002IT'),($2,'12475475-LIT'),($3,'YS4Z-KIT')`, [P1, P2, P3]);
const L = Number((await query(`INSERT INTO syd_price_lists (list_date, file_name, code_count) VALUES ('2026-11-01','f.xlsx',4) RETURNING id`)).rows[0].id);
const item = (code, price) => query(`INSERT INTO syd_price_items (list_id, syd_norm, syd_code, price, familia) VALUES ($1, regexp_replace(upper($2),'[^A-Z0-9]','','g'), $2, $3, 'X')`, [L, code, price]);
await item('1003002', 100); await item('1003002IT', 150); await item('12475475-LIT', 80); await item('YS4Z-KIT', 60);
const sydOf = async (id) => { const v = (await query(`SELECT list_price_syd FROM products WHERE id=$1`, [id])).rows[0].list_price_syd; return v == null ? null : Number(v); };

await t('규칙: IT 로 끝나면 제외 · …KIT 는 제외 아님', async () => {
  for (const c of ['1003002IT', '12475475LIT', '352181SRIT', 'ES2012SIT']) assert.equal(PM.isSydIT(c), true, c);
  for (const c of ['YS4ZKIT', '1003002', 'ITA123', '']) assert.equal(PM.isSydIT(c), false, c);
});
await t('마이그레이션 0396 후 감시가 다시 맞춤: IT 값 빼고 최고가 · IT 로만 이어진 제품은 비움 · KIT 는 반영', async () => {
  assert.equal((await query(`SELECT COUNT(*)::int AS n FROM price_master_settings WHERE key='syd_synced_list'`)).rows[0].n, 0);   // 0396 이 지움
  const r = await PM.syncDueSyd({ today: '2026-12-17' }); assert.equal(r.ran, 1);
  assert.equal(await sydOf(P1), 100); assert.equal(await sydOf(P2), null); assert.equal(await sydOf(P3), 60);
  assert.deepEqual(await PM.syncDueSyd({ today: '2026-12-17' }), { ran: 0 });
});
await t('⑤-2 SYD 가격표: IT 코드는 CTR 연결 · CTR÷SYD 없음 · is_it 표시 · KIT 는 연결', async () => {
  const d = await get('/api/price-master/syd/items'); assert.equal(d.status, 200, JSON.stringify(d));
  const m = Object.fromEntries(d.rows.map((x) => [x.syd_code, x]));
  assert.equal(m['1003002IT'].is_it, true); assert.deepEqual(m['1003002IT'].ctr_codes, []); assert.equal(m['1003002IT'].ratio, null);
  assert.equal(m['12475475-LIT'].is_it, true); assert.deepEqual(m['12475475-LIT'].ctr_codes, []);
  assert.equal(m['1003002'].is_it, false); assert.deepEqual(m['1003002'].ctr_codes, ['CB1003']); assert.equal(m['1003002'].ratio, 3);
  assert.equal(m['YS4Z-KIT'].is_it, false); assert.deepEqual(m['YS4Z-KIT'].ctr_codes, ['CK0001']);
  assert.equal(d.kpi.linked, 2);
});
await t('리스트 리포트(제품별 제안): IT 값 제외', async () => {
  const d = await get('/api/price-master/syd/lists/' + L + '/report?view=all'); assert.equal(d.status, 200, JSON.stringify(d).slice(0, 300));
  const rows = d.rows || d.products || [];
  const p1 = rows.find((x) => x.code === 'CB1003'); assert.ok(p1, JSON.stringify(Object.keys(d)));
  assert.equal(p1.syd_new, 100); assert.ok(!String(p1.syd_codes).includes('IT'));
  assert.ok(!rows.some((x) => x.code === 'CL1247'), 'IT 로만 이어진 제품은 리포트에 없음');
});
await t('④ 제품별 SYD 이력: IT 값 제외', async () => {
  const d = await get('/api/price-master/product?code=CB1003'); assert.equal(d.status, 200, JSON.stringify(d).slice(0, 200));
  assert.equal(d.syd[0].price, 100); assert.equal(d.syd[0].codes, '1003002');
});
await t('📱 가격 비교 검색: SYD 칩에 IT 코드 안 보임 · SYD 가격 = IT 제외 값 · IT 코드로 찾아도 제품은 나옴', async () => {
  let d = await get('/api/price-compare/search?q=CB1003'); assert.equal(d.items[0].syd_codes, '1003002'); assert.equal(d.items[0].prices.SYD, 100);
  d = await get('/api/price-compare/search?q=12475475LIT'); assert.equal(d.items[0].code, 'CL1247'); assert.equal(d.items[0].syd_codes, null); assert.equal(d.items[0].prices.SYD, null);
});

await app.close(); await pool.end();
{ const a = new pg.Client({ connectionString: ADMIN }); await a.connect(); await a.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`); await a.end(); }
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
