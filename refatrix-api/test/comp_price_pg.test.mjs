// 2026-12-16 · 가격 마스터 ⑤-3 경쟁사 BAW · GROB 가격 리스트(0394) — 실 PostgreSQL 종단 테스트
//   실행: PGADMIN_URL=postgres://postgres@localhost:5432/postgres PG_TEMPLATE=<migrations/*.sql 전부 적용한 DB> node test/comp_price_pg.test.mjs
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import pg from 'pg';
const ADMIN = process.env.PGADMIN_URL || '';
if (!ADMIN || !process.env.PG_TEMPLATE) { console.log('PGADMIN_URL · PG_TEMPLATE 없음 — 건너뜀'); process.exit(0); }
const DB = 'pmtest_comp1216';
{ const a = new pg.Client({ connectionString: ADMIN }); await a.connect();
  await a.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`); await a.query(`CREATE DATABASE ${DB} TEMPLATE ${process.env.PG_TEMPLATE}`); await a.end(); }
{ const u = new URL(ADMIN); u.pathname = '/' + DB; process.env.DATABASE_URL = u.toString(); }
const { pool, query } = await import('../src/db.js');
const { hashPin } = await import('../src/auth.js');
const compPriceRoutes = (await import('../src/routes/compPriceRoutes.js')).default;
const { setXrefMasterReady, invalidateXrefMaster } = await import('../src/xrefMaster.js');
const { mxToday } = await import('../src/priceMaster.js');
let pass = 0, fail = 0;
async function t(name, fn) { try { await fn(); pass++; console.log('  ✔', name); } catch (e) { fail++; console.log('  ✘', name, '\n     ', e.message.split('\n').slice(0, 8).join('\n      ')); } }

await query(`INSERT INTO users (id,name,login_id,role,pin_hash) OVERRIDING SYSTEM VALUE VALUES (1,'Sebastian','seb','director',$1)
  ON CONFLICT (id) DO UPDATE SET role='director', pin_hash=EXCLUDED.pin_hash`, [hashPin('1234')]);
const app = Fastify();
app.decorateRequest('jwtVerify', async function () { this.user = { sub: Number(this.headers['x-uid'] || 1) }; });
app.register(compPriceRoutes); await app.ready();
const call = async (method, url, payload, uid) => { const r = await app.inject({ method, url, payload, headers: uid ? { 'x-uid': String(uid) } : {} }); return { status: r.statusCode, ...r.json() }; };
const get = (u) => call('GET', u);
const post = (u, b) => call('POST', u, b);

// ── 제품 · 대응품번 · 교차참조 ──
const prod = async (code, list, syd) => Number((await query(`INSERT INTO products (code,name,list_price,list_price_syd) VALUES ($1,'X '||$1,$2,$3) RETURNING id`, [code, list, syd || null])).rows[0].id);
const P1 = await prod('CQ0728R', 1031, 1140); const P2 = await prod('CB0011', 344); const P3 = await prod('CB0099', 500); const P4 = await prod('CTRX', 800);
const PD = await prod('DEL1', 999); await query(`UPDATE products SET deleted_at=now() WHERE id=$1`, [PD]);
await query(`INSERT INTO product_syd_codes (product_id, syd_code) VALUES ($1,'54500-8H310'),($2,'1026018'),($3,'K-9647')`, [P1, P2, PD]);
await query(`INSERT INTO product_xref_codes (product_id, xref_code, norm_code, brand) VALUES ($1,'G-4368','G4368','GROB1'),($2,'SU-042','SU042','BAW')`, [P3, P1]);

// ── 크로스레퍼런스 마스터(활성 버전) ──
const vid = Number((await query(`INSERT INTO xref_master_versions (filename, is_active) VALUES ('m.xlsx', TRUE) RETURNING id`)).rows[0].id);
const mrow = async (n, codes) => {
  await query(`INSERT INTO xref_master_rows (version_id, row_no, codes) VALUES ($1,$2,$3)`, [vid, n, JSON.stringify(codes)]);
  for (const [b, list] of Object.entries(codes)) for (const c of list)
    await query(`INSERT INTO xref_master_codes (version_id, row_no, brand, code, norm_code) VALUES ($1,$2,$3,$4, regexp_replace(upper($4),'[^A-Z0-9]','','g'))`, [vid, n, b, c]);
};
await mrow(2, { SYD: ['54500-8H310'], BAW: ['SU042'], GROB: ['2509007'] });
await mrow(3, { SYD: ['1026018'], BAW: ['SU050', 'SU-050B'] });
await mrow(4, { CTR: ['CTRX'], BAW: ['SU077'] });
await mrow(5, { SYD: ['9999'], BAW: ['SU999'] });            // SYD 가 ERP 에 없음 → 연결 없음
await mrow(6, { SYD: ['K-9647'], BAW: ['SU900'] });          // 연결 제품 삭제됨 → 연결 없음
setXrefMasterReady(true); invalidateXrefMaster();

const up = (brand, list_date, rows, file_name = 'f.xlsx') => post('/api/price-master/comp/lists', { brand, list_date, file_name, rows });

await t('리스트 없음 → status 비어 있음 · items list:null', async () => {
  const s = await get('/api/price-master/comp/status'); assert.equal(s.status, 200, JSON.stringify(s)); assert.equal(s.ready, true);
  assert.deepEqual(s.brands.map((b) => [b.brand, b.list_id]), [['BAW', null], ['GROB', null], ['VAZLO', null], ['KYB', null], ['MOOG', null]]);
  const d = await get('/api/price-master/comp/items?brand=BAW'); assert.equal(d.list, null); assert.equal(d.rows.length, 0);
});
await t('검증: 브랜드 · 날짜 · 미래 · 빈 줄', async () => {
  assert.equal((await up('SYD', '2026-09-01', [{ code: 'A', price: 1 }])).status, 400);
  assert.equal((await up('XYZ', '2026-09-01', [{ code: 'A', price: 1 }])).error, 'bad_brand');
  assert.equal((await up('BAW', '2026/09/01', [{ code: 'A', price: 1 }])).error, 'bad_date');
  assert.equal((await up('BAW', '2099-01-01', [{ code: 'A', price: 1 }])).error, 'future_date');
  const r = await up('BAW', '2026-09-01', [{ code: '', price: 1 }, { code: 'A', price: 0 }]); assert.equal(r.error, 'no_rows'); assert.equal(r.errors.length, 2);
  assert.equal((await get('/api/price-master/comp/items?brand=SYD')).status, 400);
  assert.equal(Number((await query(`SELECT COUNT(*) FROM comp_price_lists`)).rows[0].count), 0);
});

let B1, B2, G1, B0;
await t('BAW 첫 리스트 — 중복 · 오류 · CTR 연결 수 · 브랜드 별칭(baw)', async () => {
  const r = await up('baw', '2026-09-01', [
    { code: 'SU042', price: 100, familia: 'horquilla', descripcion: 'Horquilla  x-trail' }, { code: 'SU050', price: '200' },
    { code: 'su-042', price: 999 }, { code: 'SU999', price: 50 }, { code: 'SU900', price: 70 }, { code: 'SUBAD', price: 'abc' }]);
  assert.equal(r.status, 200, JSON.stringify(r)); B1 = r.id;
  assert.equal(r.brand, 'BAW'); assert.equal(r.codes, 4); assert.equal(r.dup, 1); assert.equal(r.error_count, 1);
  assert.equal(r.prev_list_id, null); assert.equal(r.up, null); assert.equal(r.linked, 2); assert.equal(r.is_latest, true);
  const it = (await query(`SELECT code, price, familia, descripcion FROM comp_price_items WHERE list_id=$1 AND code_norm='SU042'`, [B1])).rows[0];
  assert.deepEqual([it.code, Number(it.price), it.familia, it.descripcion], ['SU042', 100, 'HORQUILLA', 'HORQUILLA X-TRAIL']);
});
await t('BAW 두번째 리스트 — 앞 리스트 비교(인상 · 인하 · 신규 · 사라짐)', async () => {
  const r = await up('BAW', '2026-11-01', [{ code: 'SU042', price: 110 }, { code: 'SU050', price: 180 }, { code: 'SU-050B', price: 250 },
    { code: 'SU077', price: 300 }, { code: 'SU900', price: 70 }]);
  B2 = r.id; assert.equal(r.prev_list_id, B1);
  assert.deepEqual([r.up, r.down, r.same, r.new, r.gone], [1, 1, 1, 2, 1]); assert.equal(r.linked, 4);
});
await t('GROB 리스트는 BAW 와 따로 비교(첫 리스트) · 교차참조 GROB1 = GROB', async () => {
  const r = await up('GROB', '2026-10-01', [{ code: '2509007', price: 90 }, { code: 'G4368', price: 400 }, { code: 'G0000', price: 10 }]);
  G1 = r.id; assert.equal(r.prev_list_id, null); assert.equal(r.linked, 2);
  const l = await get('/api/price-master/comp/lists?brand=GROB'); assert.deepEqual(l.items.map((x) => x.id), [G1]);
  const b = await get('/api/price-master/comp/lists?brand=BAW'); assert.deepEqual(b.items.map((x) => [x.id, x.prev_list_id]), [[B2, B1], [B1, null]]);
  assert.equal(b.items[0].by_name, (await query(`SELECT name FROM users WHERE id=1`)).rows[0].name);
});
await t('가격표: 최신 기본 · 비교 · CTR 연결(마스터 · 교차참조) · CTR÷BAW · KPI', async () => {
  const d = await get('/api/price-master/comp/items?brand=BAW');
  assert.equal(d.list.id, B2); assert.equal(d.list.prev_id, B1); assert.equal(d.list.prev_date, '2026-09-01');
  assert.deepEqual(d.kpi, { codes: 5, linked: 4, avg_price: 182, up: 1, down: 1, new: 2 });
  const r = Object.fromEntries(d.rows.map((x) => [x.code, x]));
  assert.deepEqual(r.SU042.ctr_codes, ['CQ0728R']); assert.deepEqual(r.SU042.via, ['master']); assert.equal(r.SU042.change, 0.1);
  assert.equal(r.SU042.ctr_list, 1031); assert.equal(r.SU042.ratio, 9.3727);
  assert.deepEqual(r['SU-050B'].ctr_codes, ['CB0011']); assert.equal(r['SU-050B'].is_new, true);
  assert.deepEqual(r.SU077.ctr_codes, ['CTRX']);                  // 마스터 CTR 칸
  assert.deepEqual(r.SU900.ctr_codes, []); assert.equal(r.SU900.change, 0);   // 연결 제품이 삭제됨
  assert.deepEqual(d.familias.map((f) => f.v), ['__none__']);
  const g = await get('/api/price-master/comp/items?brand=GROB');
  const gr = Object.fromEntries(g.rows.map((x) => [x.code, x]));
  assert.deepEqual(gr.G4368.ctr_codes, ['CB0099']); assert.deepEqual(gr.G4368.via, ['xref']); assert.deepEqual(gr['2509007'].ctr_codes, ['CQ0728R']);
  assert.equal(g.kpi.new, null);
});
await t('보기 · 검색 · Familia · 정렬 · 페이지', async () => {
  const codes = async (qs) => (await get('/api/price-master/comp/items?brand=BAW&' + qs)).rows.map((r) => r.code).sort();
  assert.deepEqual(await codes('view=linked'), ['SU-050B', 'SU042', 'SU050', 'SU077']); assert.deepEqual(await codes('view=unlinked'), ['SU900']);
  assert.deepEqual(await codes('view=up'), ['SU042']); assert.deepEqual(await codes('view=down'), ['SU050']);
  assert.deepEqual(await codes('view=new'), ['SU-050B', 'SU077']); assert.deepEqual(await codes('view=same'), ['SU900']);
  assert.deepEqual(await codes('q=su050b'), ['SU-050B']); assert.deepEqual(await codes('q=cb0011'), ['SU-050B', 'SU050']);
  assert.deepEqual(await codes('q=--'), []); assert.deepEqual(await codes('familia=__none__'), ['SU-050B', 'SU042', 'SU050', 'SU077', 'SU900']);
  assert.deepEqual(await codes('list_id=' + B1 + '&familia=HORQUILLA'), ['SU042']);
  let d = await get('/api/price-master/comp/items?brand=BAW&sort=price&dir=desc'); assert.deepEqual(d.rows.map((r) => r.code), ['SU077', 'SU-050B', 'SU050', 'SU042', 'SU900']);
  d = await get('/api/price-master/comp/items?brand=BAW&sort=chg&dir=asc'); assert.deepEqual(d.rows.map((r) => r.code), ['SU050', 'SU900', 'SU042', 'SU-050B', 'SU077']);   // 변동 없는 신규는 뒤
  d = await get('/api/price-master/comp/items?brand=BAW&sort=price&dir=desc&offset=1&limit=2'); assert.deepEqual(d.rows.map((r) => r.code), ['SU-050B', 'SU050']); assert.equal(d.total, 5);
  assert.equal((await get('/api/price-master/comp/items?brand=GROB&list_id=' + B1)).status, 404);   // 다른 브랜드 리스트
});
await t('코드 이력 · 연결 CTR', async () => {
  const d = await get('/api/price-master/comp/items/history?brand=BAW&code=su-042');
  assert.equal(d.code, 'SU042'); assert.deepEqual(d.history.map((h) => [h.list_date, h.price]), [['2026-11-01', 110], ['2026-09-01', 100]]);
  assert.deepEqual(d.ctr.map((c) => [c.code, c.via]), [['CQ0728R', 'master']]);
  const n = await get('/api/price-master/comp/items/history?brand=BAW&code=SU077'); assert.deepEqual(n.history.map((h) => h.price), [300, null]);
  assert.equal((await get('/api/price-master/comp/items/history?brand=BAW&code=--')).status, 400);
});
await t('가격 비교(앱용): CTR · SYD List + BAW · GROB 최신가(여럿이면 가장 높은 값) · 없는 코드', async () => {
  const d = await get('/api/price-master/comp/compare?codes=CQ0728R,cb0011,CB0099,CTRX,NOPE');
  assert.equal(d.status, 200, JSON.stringify(d)); assert.deepEqual(d.brands, ['BAW', 'GROB']); assert.deepEqual(d.not_found, ['NOPE']);
  const m = Object.fromEntries(d.items.map((x) => [x.code, x]));
  assert.equal(m.CQ0728R.list_price, 1031); assert.equal(m.CQ0728R.list_price_syd, 1140);
  assert.equal(m.CQ0728R.competitors.BAW.price, 110); assert.equal(m.CQ0728R.competitors.BAW.list_date, '2026-11-01');
  assert.equal(m.CQ0728R.competitors.GROB.price, 90); assert.equal(m.CQ0728R.competitors.GROB.code, '2509007');
  assert.equal(m.CB0011.competitors.BAW.price, 250); assert.equal(m.CB0011.competitors.BAW.code, 'SU-050B');
  assert.equal(m.CB0011.competitors.GROB.price, null);
  assert.equal(m.CB0099.competitors.GROB.price, 400); assert.equal(m.CTRX.competitors.BAW.price, 300);
  assert.equal((await get('/api/price-master/comp/compare?codes=')).status, 400);
});
await t('옛 리스트를 나중에 올림 → 그 뒤 리스트의 비교 대상이 옛 리스트로 다시 맞춰짐', async () => {
  const r = await up('BAW', '2026-08-01', [{ code: 'SU042', price: 90 }, { code: 'SU050', price: 200 }]);
  B0 = r.id; assert.equal(r.prev_list_id, null); assert.equal(r.is_latest, false);
  const L = Object.fromEntries((await get('/api/price-master/comp/lists?brand=BAW')).items.map((x) => [x.id, x]));
  assert.equal(L[B1].prev_list_id, B0); assert.deepEqual([L[B1].up, L[B1].same, L[B1].new], [1, 1, 2]);
  assert.equal(L[B2].prev_list_id, B1);
});
await t('삭제: PIN 틀림 403 · 맞으면 삭제 · 뒤 리스트 다시 비교 · 최신가 바뀜', async () => {
  assert.equal((await call('DELETE', '/api/price-master/comp/lists/' + B1, { pin: '0000' })).status, 403);
  const r = await call('DELETE', '/api/price-master/comp/lists/' + B1, { pin: '1234' }); assert.equal(r.status, 200, JSON.stringify(r));
  assert.equal(r.brand, 'BAW'); assert.equal(r.latest, B2);
  const L = Object.fromEntries((await get('/api/price-master/comp/lists?brand=BAW')).items.map((x) => [x.id, x]));
  assert.equal(L[B2].prev_list_id, B0); assert.deepEqual([L[B2].up, L[B2].down, L[B2].new, L[B2].gone], [1, 1, 3, 0]);
  assert.equal(Number((await query(`SELECT COUNT(*) FROM comp_price_items WHERE list_id=$1`, [B1])).rows[0].count), 0);   // CASCADE
  assert.equal((await call('DELETE', '/api/price-master/comp/lists/' + B1, { pin: '1234' })).status, 404);
  await call('DELETE', '/api/price-master/comp/lists/' + B2, { pin: '1234' });
  const c = await get('/api/price-master/comp/compare?codes=CQ0728R'); assert.equal(c.items[0].competitors.BAW.price, 90);   // 남은 최신 = 08-01
  const s = await get('/api/price-master/comp/status');
  assert.deepEqual(s.brands.slice(0, 2).map((b) => [b.brand, b.list_date, b.lists]), [['BAW', '2026-08-01', 1], ['GROB', '2026-10-01', 1]]);
});
await t('오늘 날짜는 받음 · 제품 마스터 가격은 그대로', async () => {
  assert.equal((await up('GROB', mxToday(), [{ code: 'G4368', price: 420 }])).status, 200);
  const p = (await query(`SELECT list_price, list_price_syd FROM products WHERE id=$1`, [P1])).rows[0];
  assert.deepEqual([Number(p.list_price), Number(p.list_price_syd)], [1031, 1140]);
});

// ── 📱 간편 모드 가격 비교 검색 (1216b) ──
await query(`INSERT INTO users (id,name,login_id,role,pin_hash) OVERRIDING SYSTEM VALUE VALUES (2,'Vendedor','v1','sales',$1),(3,'Otro','o1','sales',$1) ON CONFLICT (id) DO NOTHING`, [hashPin('9999')]);
await query(`INSERT INTO user_page_access (user_id, page_key, device_req) VALUES (2,'quote','anywhere') ON CONFLICT DO NOTHING`);
await query(`INSERT INTO product_applications (product_id, app_text) VALUES ($1,'NISSAN X-Trail 2008-2013'),($1,'NISSAN Rogue 2008-2013')`, [P1]);
const srch = (q, uid) => call('GET', '/api/price-compare/search?q=' + encodeURIComponent(q), null, uid);
await t('검색: CTR 코드(앞부분) · 적용차종 · 4개 브랜드 리스트가', async () => {
  const d = await srch('cq0728'); assert.equal(d.status, 200, JSON.stringify(d));
  assert.equal(d.items.length, 1); const it = d.items[0];
  assert.equal(it.code, 'CQ0728R'); assert.deepEqual(it.match, { via: 'ctr', brand: 'CTR', code: 'CQ0728R' });
  assert.equal(it.aplicacion, 'NISSAN X-Trail 2008-2013 // NISSAN Rogue 2008-2013'); assert.equal(it.syd_codes, '54500-8H310');
  assert.deepEqual(it.prices, { CTR: 1031, SYD: 1140, BAW: 90, GROB: null });   // 최신 GROB 리스트(오늘)에 2509007 없음 → 가격 없음
});
await t('검색: SYD 코드(기호 무시) · BAW 코드(마스터) · GROB 코드(교차참조 GROB1)', async () => {
  let d = await srch('545008H310'); assert.deepEqual(d.items.map((x) => [x.code, x.match.via]), [['CQ0728R', 'syd']]);
  d = await srch('su-077'); assert.deepEqual(d.items.map((x) => [x.code, x.match.via, x.match.brand]), [['CTRX', 'xref', 'BAW']]);
  d = await srch('G4368'); assert.deepEqual(d.items.map((x) => [x.code, x.match.brand]), [['CB0099', 'GROB']]);
  assert.equal(d.items[0].prices.GROB, 420);
  d = await srch('ZZZ999'); assert.equal(d.items.length, 0);
  assert.equal((await srch('a-')).status, 400);
});
await t('권한: 견적 권한 영업사원은 검색 가능 · 권한 없으면 403 · 가격 마스터 API 는 여전히 막힘', async () => {
  assert.equal((await srch('cq0728', 2)).status, 200);
  assert.equal((await srch('cq0728', 3)).status, 403);
  assert.equal((await call('GET', '/api/price-master/comp/compare?codes=CQ0728R', null, 2)).status, 403);
  await query(`INSERT INTO user_page_access (user_id, page_key, device_req) VALUES (3,'pricecompare','anywhere')`);
  assert.equal((await srch('cq0728', 3)).status, 200);
});

// ── 1216c · 브랜드별 할인률(회사 공통 고정) ──
await t('할인률: 기본 SYD 23 · BAW 10 · GROB 30 · CTR 49 · 영업사원도 읽음 · 검색 응답에 포함', async () => {
  const d = await call('GET', '/api/price-compare/discounts', null, 2); assert.equal(d.status, 200, JSON.stringify(d));
  assert.deepEqual([d.SYD, d.BAW, d.GROB, d.CTR, d.can_edit, d.stored], [23, 10, 30, 49, false, true]);
  assert.equal((await call('GET', '/api/price-compare/discounts')).can_edit, true);
  assert.equal((await srch('cq0728', 2)).discounts.GROB, 30);
});
await t('할인률 변경: 디렉터만 · 범위 검사 · 바꾼 값은 다음 조회에도 그대로(모든 사용자)', async () => {
  assert.equal((await call('PUT', '/api/price-compare/discounts', { GROB: 25 }, 2)).status, 403);
  assert.equal((await call('PUT', '/api/price-compare/discounts', { GROB: 95 })).error, 'bad_discount');
  assert.equal((await call('PUT', '/api/price-compare/discounts', {})).error, 'no_values');
  const r = await call('PUT', '/api/price-compare/discounts', { GROB: 28.5, CTR: '47' }); assert.equal(r.status, 200, JSON.stringify(r));
  assert.deepEqual([r.SYD, r.BAW, r.GROB, r.CTR], [23, 10, 28.5, 47]);
  const d = await call('GET', '/api/price-compare/discounts', null, 2);
  assert.deepEqual([d.SYD, d.BAW, d.GROB, d.CTR], [23, 10, 28.5, 47]); assert.ok(d.updated_at); assert.ok(d.by_name);
  assert.equal((await srch('G4368', 3)).discounts.CTR, 47);
});

// ── 1216f · 일괄 % 인상·인하(적용일 예약) ──
const { syncDueSyd, mxToday: today0 } = await import('../src/priceMaster.js');
const { currentCompListId, compPricesFor } = await import('../src/compPrice.js');
const addDays = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10);
const TODAY = today0(), FUT = addDays(TODAY, 5);
const adj = (b) => call('POST', '/api/price-master/comp/adjust', { pin: '1234', ...b });
await t('일괄 %: 검증 — 브랜드 · 0% · 범위 · 지난 날짜 · PIN · 기준 리스트 없음', async () => {
  assert.equal((await adj({ brand: 'XYZ', pct: 5 })).error, 'bad_brand');
  assert.equal((await adj({ brand: 'BAW', pct: 0 })).error, 'bad_pct');
  assert.equal((await adj({ brand: 'BAW', pct: -60 })).error, 'bad_pct');
  assert.equal((await adj({ brand: 'BAW', pct: 5, effective_date: '2020-01-01' })).error, 'past_date');
  assert.equal((await adj({ brand: 'BAW', pct: 5, pin: '0000' })).status, 403);
  assert.equal((await adj({ brand: 'KYB', pct: 5 })).error, 'no_base_list');
  assert.equal((await call('POST', '/api/price-master/comp/adjust', { brand: 'BAW', pct: 5, pin: '9999' }, 2)).status, 403);   // 영업사원(가격 마스터 권한 없음)
});
await t('BAW +10% 오늘부터 → 새 리스트(기준 08-01 × 1.1) · 바로 비교 · 앱 가격 반영', async () => {
  const r = await adj({ brand: 'baw', pct: 10, note: 'aviso BAW' }); assert.equal(r.status, 200, JSON.stringify(r));
  assert.deepEqual([r.brand, r.list_date, r.codes, r.pct, r.scheduled, r.base_list_date], ['BAW', TODAY, 2, 10, false, '2026-08-01']);
  const L = (await get('/api/price-master/comp/lists?brand=BAW')).items[0];
  assert.equal(L.id, r.id); assert.equal(L.adj_pct, 10); assert.equal(L.file_name, '일괄 +10%'); assert.match(L.note, /일괄 \+10% \(기준 리스트 2026-08-01\) · aviso BAW/);
  assert.deepEqual([L.up, L.down, L.same, L.new, L.gone], [2, 0, 0, 0, 0]); assert.equal(L.scheduled, false);
  const c = await get('/api/price-master/comp/compare?codes=CQ0728R'); assert.equal(c.items[0].competitors.BAW.price, 99);   // 90 × 1.1
});
let GF;
await t('GROB −5% 미래 날짜 → 예약(오늘은 그대로) · 목록에 「예정」 · 그날이 되면 반영', async () => {
  const r = await adj({ brand: 'GROB', pct: -5, effective_date: FUT }); assert.equal(r.status, 200, JSON.stringify(r));
  GF = r.id; assert.equal(r.scheduled, true); assert.equal(r.base_list_date, TODAY);
  assert.equal((await get('/api/price-compare/search?q=G4368')).items[0].prices.GROB, 420);   // 아직 오늘 리스트
  const up = (await get('/api/price-compare/search?q=G4368')).upcoming; assert.deepEqual(up.find((x) => x.brand === 'GROB'), { brand: 'GROB', date: FUT, adj_pct: -5 });
  const L = (await get('/api/price-master/comp/lists?brand=GROB')).items; assert.equal(L[0].id, GF); assert.equal(L[0].scheduled, true);
  assert.equal((await get('/api/price-master/comp/items?brand=GROB')).list.scheduled, false);   // 가격표 기본 = 지금 유효한 리스트
  assert.equal((await get('/api/price-master/comp/items?brand=GROB&list_id=' + GF)).rows.find((x) => x.code === 'G4368').price, 399);
  assert.equal(await currentCompListId(query, 'GROB', FUT), GF);
  // 적용일의 앱 가격(compPricesFor 는 오늘 기준 — 날짜를 당겨 확인)
  await query(`UPDATE comp_price_lists SET list_date = $2 WHERE id = $1`, [GF, TODAY]);
  assert.equal((await compPricesFor(['CB0099'], ['GROB'])).get('CB0099').GROB.price, 399);
  await query(`UPDATE comp_price_lists SET list_date = $2 WHERE id = $1`, [GF, FUT]);
});
await t('SYD +5% 오늘 → 제품 SYD List 즉시 · SYD −10% 미래 → 감시가 적용일에 제품 SYD List 갱신', async () => {
  const sl = Number((await query(`INSERT INTO syd_price_lists (list_date, file_name, code_count) VALUES ('2026-11-01','s.xlsx',2) RETURNING id`)).rows[0].id);
  await query(`INSERT INTO syd_price_items (list_id, syd_norm, syd_code, price, familia) VALUES ($1,'545008H310','54500-8H310',1140,'HORQ'),($1,'1026018','1026018',250,'ROT')`, [sl]);
  let r = await adj({ brand: 'SYD', pct: 5 }); assert.equal(r.status, 200, JSON.stringify(r));
  assert.equal(r.synced >= 1, true);
  assert.equal(Number((await query(`SELECT list_price_syd FROM products WHERE id=$1`, [P1])).rows[0].list_price_syd), 1197);
  assert.equal(Number((await query(`SELECT list_price_syd FROM products WHERE id=$1`, [P2])).rows[0].list_price_syd), 262.5);
  r = await adj({ brand: 'SYD', pct: -10, effective_date: FUT }); assert.equal(r.scheduled, true); assert.equal(r.synced, 0);
  assert.equal(Number((await query(`SELECT list_price_syd FROM products WHERE id=$1`, [P1])).rows[0].list_price_syd), 1197);   // 아직
  assert.deepEqual(await syncDueSyd({ today: TODAY }), { ran: 0 });                          // 오늘은 할 일 없음
  const d = await syncDueSyd({ today: FUT }); assert.equal(d.ran, 1);                         // 적용일
  assert.equal(Number((await query(`SELECT list_price_syd FROM products WHERE id=$1`, [P1])).rows[0].list_price_syd), 1077.3);
  assert.deepEqual(await syncDueSyd({ today: FUT }), { ran: 0 });                             // 한 번만
});

await app.close(); await pool.end();
{ const a = new pg.Client({ connectionString: ADMIN }); await a.connect(); await a.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`); await a.end(); }
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
