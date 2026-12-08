// =====================================================================
// PISO(바닥 임시 위치) — 수입입고 검수·마감 → 재고 등재 + PISO, 적치 = PISO → 랙 이동  (실 PostgreSQL)
//   디렉터 결정 2026-12-08:
//     ① 검수 후 수량은 랙 적치 전에 재고 등재 → 바로 판매. 랙 위치가 없으면 임시 위치 PISO(바닥).
//     ② 피킹 우선순위는 fast moving 랙 먼저(선입선출) — PISO 는 항상 마지막.
//     ③ 예정수량과 다른 SKU 도 실측 수량으로 등재(보류하지 않음).
//   실행: TEST_PG_URL=postgres://... node --test test/rack_piso_e2e.test.mjs
// =====================================================================
import { test, after } from 'node:test';
import assert from 'node:assert/strict';

const PG = process.env.TEST_PG_URL;
const SKIP = !PG;
if (SKIP) console.log('[skip] TEST_PG_URL 없음 — 실 Postgres 검증 생략');
if (PG) process.env.DATABASE_URL = PG;

let query, app, rs;
const tok = {};
const ID = {};
const TAG = 'PISOTEST';
const PIN = '4321';

async function cleanup() {
  const P = `SELECT id FROM products WHERE code LIKE '${TAG}%'`;
  await query(`DELETE FROM product_rack_moves WHERE product_id IN (${P})`).catch(() => {});
  await query(`DELETE FROM product_rack_stock WHERE product_id IN (${P})`).catch(() => {});
  await query(`DELETE FROM inbound_prestock WHERE product_id IN (${P})`).catch(() => {});
  await query(`DELETE FROM inbound_scans WHERE shipment_id IN (SELECT id FROM inbound_shipments WHERE note LIKE '${TAG}%')`).catch(() => {});
  await query(`DELETE FROM inbound_po_applied WHERE shipment_id IN (SELECT id FROM inbound_shipments WHERE note LIKE '${TAG}%')`).catch(() => {});
  await query(`DELETE FROM inbound_pallet_items WHERE input_code LIKE '${TAG}%'`);
  await query(`DELETE FROM inbound_pallets WHERE order_no LIKE '${TAG}%'`);
  await query(`DELETE FROM inbound_shipments WHERE note LIKE '${TAG}%'`);
  await query(`DELETE FROM rack_kinds WHERE rack LIKE 'PSFM%'`);
  await query(`DELETE FROM audit_log WHERE user_id IN (SELECT id FROM users WHERE login_id LIKE 'pisotest%')`).catch(() => {});
  await query(`DELETE FROM products WHERE code LIKE '${TAG}%'`);
  await query(`DELETE FROM users WHERE login_id LIKE 'pisotest%'`);
}

async function boot() {
  ({ query } = await import('../src/db.js'));
  rs = await import('../src/rackStock.js');
  const { hashPin } = await import('../src/auth.js');
  const Fastify = (await import('fastify')).default;
  const jwt = (await import('@fastify/jwt')).default;
  await cleanup();
  ID.dir = Number((await query(`INSERT INTO users (name, role, pin_hash, login_id) VALUES ('${TAG}디렉터','director',$1,'pisotest_dir') RETURNING id`, [hashPin(PIN)])).rows[0].id);
  const mkP = async (code, stock) => Number((await query(
    `INSERT INTO products (code, name, stock_qty, avg_cost, list_price) VALUES ($1,$2,$3,100,500) RETURNING id`,
    [code, code + ' 부품', stock])).rows[0].id);
  ID.a = await mkP(`${TAG}-A`, 0);
  ID.b = await mkP(`${TAG}-B`, 0);
  ID.c = await mkP(`${TAG}-C`, 0);
  ID.d = await mkP(`${TAG}-D`, 5);
  await query(`INSERT INTO rack_kinds (rack, kind) VALUES ('PSFM-01','fast')`);
  app = Fastify();
  await app.register(jwt, { secret: process.env.JWT_SECRET || 'CHANGE_ME_dev_secret' });
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (r, body, done) => {
    if (!body || !String(body).trim()) return done(null, {});
    try { done(null, JSON.parse(body)); } catch (e) { e.statusCode = 400; done(e); }
  });
  for (const f of ['inboundRoutes', 'rackStockRoutes']) await app.register((await import(`../src/routes/${f}.js`)).default);
  await app.ready();
  tok.dir = app.jwt.sign({ sub: ID.dir });
}

const H = () => ({ authorization: 'Bearer ' + tok.dir });
const post = (url, body) => app.inject({ method: 'POST', url, payload: body || {}, headers: H() });
const racksOf = async (pid) => (await query(`SELECT rack, qty::float AS qty FROM product_rack_stock WHERE product_id=$1 ORDER BY rack`, [pid])).rows
  .map((r) => `${r.rack}=${r.qty}`).join(',');
const stockOf = async (pid) => Number((await query(`SELECT stock_qty FROM products WHERE id=$1`, [pid])).rows[0].stock_qty);

/** 검수 확정된 팔렛 1개 + 항목들: items [{pid, code, cartons, qty, scanned, put}] */
async function mkShipment(label, items) {
  const sh = Number((await query(`INSERT INTO inbound_shipments (invoice_no, note) VALUES ($1,$2) RETURNING id`,
    [`${TAG}-${label}`, `${TAG} ${label}`])).rows[0].id);
  const pal = Number((await query(
    `INSERT INTO inbound_pallets (shipment_id, order_no, pl_no, status, cartons_expected, qty_expected, checked_at)
     VALUES ($1,$2,'1','checked',0,0, now()) RETURNING id`, [sh, `${TAG}-PO-${label}`])).rows[0].id);
  const ids = [];
  for (const it of items) {
    ids.push(Number((await query(
      `INSERT INTO inbound_pallet_items (pallet_id, shipment_id, input_code, product_id, cartons, qty, scanned_cartons, put_cartons)
       VALUES ($1,$2,$3,$4,$5,$6,$7,0) RETURNING id`, [pal, sh, it.code, it.pid, it.cartons, it.qty, it.scanned])).rows[0].id));
  }
  return { sh, pal, ids };
}
const putaway = (s, item, delta, rack) => post(`/api/inbound/${s.sh}/pallets/${s.pal}/putaway`,
  { items: [{ item_id: item, put_delta: delta, ...(rack ? { rack } : {}) }] });

test('boot', { skip: SKIP }, async () => { await boot(); assert.equal(await rs.rackStockReady(), true); });

test('① 마감(랙 적치 전) → 재고 등재 + PISO, 적치 = PISO → 랙 이동, 적치 취소 = 랙 → PISO', { skip: SKIP }, async () => {
  const s = await mkShipment('A', [{ pid: ID.a, code: `${TAG}-A`, cartons: 3, qty: 48, scanned: 3 }]);
  const r = await post(`/api/inbound/${s.sh}/close`, { pin: PIN });
  assert.equal(r.statusCode, 200, r.body);
  const j = r.json();
  assert.equal(j.ok, true, r.body);
  assert.equal(j.stock_applied, 48);
  assert.equal(j.piso_applied, 48);
  assert.equal(await stockOf(ID.a), 48, '랙 적치 전에 판매 가능 재고');
  assert.equal(await racksOf(ID.a), 'PISO=48');
  await putaway(s, s.ids[0], 2, 'B5-1');
  assert.equal(await racksOf(ID.a), 'B5-1=32,PISO=16', '2카톤 랙으로 → PISO 에서 빠짐');
  await putaway(s, s.ids[0], -1);
  assert.equal(await racksOf(ID.a), 'B5-1=16,PISO=32', '1카톤 내림 → 바닥으로 돌아감');
  await putaway(s, s.ids[0], 5, 'B5-1');
  assert.equal(await racksOf(ID.a), 'B5-1=48', '전부 적치 → PISO 0(행 삭제)');
  assert.equal(await stockOf(ID.a), 48, '위치 이동만 — 재고 수량 불변');
});

test('② 일부 적치 후 마감 → 적치 안 된 분량만 PISO (랙 합 = 재고, 이중 계산 없음)', { skip: SKIP }, async () => {
  const s = await mkShipment('B', [{ pid: ID.b, code: `${TAG}-B`, cartons: 3, qty: 48, scanned: 3 }]);
  await putaway(s, s.ids[0], 1, 'C2-1');
  assert.equal(await racksOf(ID.b), 'C2-1=16', '마감 전 적치는 지금처럼 랙에만');
  const r = (await post(`/api/inbound/${s.sh}/close`, { pin: PIN })).json();
  assert.equal(r.piso_applied, 32);
  assert.equal(await racksOf(ID.b), 'C2-1=16,PISO=32');
  assert.equal(await stockOf(ID.b), 48);
  await putaway(s, s.ids[0], 2, 'C2-1');
  assert.equal(await racksOf(ID.b), 'C2-1=48');
});

test('③ 예정과 다른 수량도 실측으로 등재(보류 없음) — 3카톤 예정 · 2카톤 검수', { skip: SKIP }, async () => {
  const s = await mkShipment('C', [{ pid: ID.c, code: `${TAG}-C`, cartons: 3, qty: 30, scanned: 2 }]);
  const r = (await post(`/api/inbound/${s.sh}/close`, { pin: PIN })).json();
  assert.equal(r.stock_applied, 20);
  assert.equal(r.piso_applied, 20);
  assert.equal(await stockOf(ID.c), 20);
  assert.equal(await racksOf(ID.c), 'PISO=20');
  await putaway(s, s.ids[0], 5, 'D1-1');
  assert.equal(await racksOf(ID.c), 'D1-1=20', '검수 카톤(2)까지만 적치');
});

test('④ 피킹 순서 — fast 랙 → 일반 랙 → PISO 마지막(수량이 많아도), 판매 차감도 같은 순서', { skip: SKIP }, async () => {
  // D: 기존 재고 5 (fast 2 + 일반 3) + 입고 PISO 40
  await query(`UPDATE products SET stock_qty = 45 WHERE id=$1`, [ID.d]);
  const meta = { reason: 'count', userId: ID.dir };
  await rs.setRackQty(null, ID.d, 'PSFM-01', 2, meta);
  await rs.setRackQty(null, ID.d, 'A9-1', 3, meta);
  await rs.setRackQty(null, ID.d, 'PISO', 40, meta);
  const plan = await rs.planPick(null, ID.d, 10, { strict: true });
  assert.deepEqual(plan.map((p) => [p.rack, p.qty]), [['PSFM-01', 2], ['A9-1', 3], ['PISO', 5]]);
  const small = await rs.planPick(null, ID.d, 4, { strict: true });
  assert.deepEqual(small.map((p) => [p.rack, p.qty]), [['PSFM-01', 2], ['A9-1', 2]], 'PISO 는 랙이 모자랄 때만');
});

after(async () => {
  if (SKIP) return;
  try { await cleanup(); } catch (e) { console.error('cleanup', e.message); }
  try { await app.close(); } catch (_) {}
  const { pool } = await import('../src/db.js');
  await pool.end();
});
