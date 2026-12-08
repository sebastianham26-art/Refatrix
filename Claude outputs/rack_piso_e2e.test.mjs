// =====================================================================
// PISO(바닥 임시 위치) — 하차 → 검수 확정 = 자동 재고 등재 + PISO, 적치 = PISO → 랙 이동  (실 PostgreSQL)
//   디렉터 결정 2026-12-08:
//     ① 검수 후 수량은 랙 적치 전에 재고 등재 → 바로 판매. 랙 위치가 없으면 임시 위치 PISO(바닥).
//     ② 피킹 우선순위는 fast moving 랙 먼저(선입선출) — PISO 는 항상 마지막.
//     ③ 예정수량과 다른 SKU 도 실측 수량으로 등재(보류하지 않음).
//     ④ (같은 날 추가) 디렉터 PIN 마감 없이, 검수 확정만 하면 자동 재고 등재. 재확정은 차이만 반영.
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
  await query(`DELETE FROM purchase_order_lines WHERE input_code LIKE '${TAG}%'`).catch(() => {});
  await query(`DELETE FROM purchase_orders WHERE ref_no LIKE '${TAG}%'`).catch(() => {});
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
  ID.e = await mkP(`${TAG}-E`, 0);
  ID.f = await mkP(`${TAG}-F`, 0);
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

/** 하차만 된 팔렛(검수 전) + 스캔 기록 → 검수 확정 API */
async function mkUnloaded(label, items) {
  const sh = Number((await query(`INSERT INTO inbound_shipments (invoice_no, note) VALUES ($1,$2) RETURNING id`,
    [`${TAG}-${label}`, `${TAG} ${label}`])).rows[0].id);
  const pals = [];
  for (const [n, list] of items.entries()) {
    const pal = Number((await query(
      `INSERT INTO inbound_pallets (shipment_id, order_no, pl_no, status, cartons_expected, qty_expected)
       VALUES ($1,$2,$3,'unloaded',0,0) RETURNING id`, [sh, `${TAG}-PO-${label}`, String(n + 1)])).rows[0].id);
    const ids = [];
    for (const it of list) ids.push(Number((await query(
      `INSERT INTO inbound_pallet_items (pallet_id, shipment_id, input_code, product_id, cartons, qty, scanned_cartons, put_cartons)
       VALUES ($1,$2,$3,$4,$5,$6,0,0) RETURNING id`, [pal, sh, it.code, it.pid, it.cartons, it.qty])).rows[0].id));
    pals.push({ id: pal, ids });
  }
  return { sh, pals };
}
const scanBoxes = (sh, pal, code, n) => query(
  `INSERT INTO inbound_scans (shipment_id, pallet_id, code, qty) SELECT $1,$2,$3,NULL FROM generate_series(1,$4)`, [sh, pal, code, n]);
const confirm = (sh, pal) => post(`/api/inbound/${sh}/pallets/${pal}/confirm`, {});
const shipStatus = async (sh) => (await query(`SELECT status FROM inbound_shipments WHERE id=$1`, [sh])).rows[0].status;

test('⑤ 검수 확정만으로 자동 재고 등재(PIN 없음) → PISO, 적치하면 랙번호 · 마지막 팔렛에서 선적 마감', { skip: SKIP }, async () => {
  const E = `${TAG}-E`;
  const po = Number((await query(`INSERT INTO purchase_orders (ref_no) VALUES ($1) RETURNING id`, [`${TAG}-PO-AUTO`])).rows[0].id);
  const pl = Number((await query(
    `INSERT INTO purchase_order_lines (po_id, product_id, input_code, qty, unit_cost_usd, amount_usd) VALUES ($1,$2,$3,64,1,64) RETURNING id`,
    [po, ID.e, E])).rows[0].id);
  const s = await mkUnloaded('AUTO', [[{ pid: ID.e, code: E, cartons: 2, qty: 32 }], [{ pid: ID.e, code: E, cartons: 2, qty: 32 }]]);
  const p1 = s.pals[0], p2 = s.pals[1];
  await scanBoxes(s.sh, p1.id, E, 2);
  const r = await confirm(s.sh, p1.id);
  assert.equal(r.statusCode, 200, r.body);
  const j = r.json();
  assert.equal(j.ok, true, r.body);
  assert.equal(j.receipt.stock_applied, 32, '검수 확정 = 재고 등재');
  assert.equal(j.receipt.piso_applied, 32);
  assert.equal(await stockOf(ID.e), 32);
  assert.equal(await racksOf(ID.e), 'PISO=32');
  assert.notEqual(await shipStatus(s.sh), 'closed', '팔렛이 남아 있으면 선적은 아직 마감 아님');
  // 이미 재고에 등재된 팔렛은 검수 리셋 불가(재고 역반영 없는 초기화 방지)
  assert.equal((await post(`/api/inbound/${s.sh}/reset-check`, { pallet_ids: [p1.id] })).json().error, 'received');
  // 재고 등재된 팔렛이 있는 선적은 삭제 불가
  assert.equal((await app.inject({ method: 'DELETE', url: `/api/inbound/${s.sh}`, payload: { pin: PIN }, headers: H() })).json().error, 'bad_state');
  // 적치 → 랙번호
  const pw = await post(`/api/inbound/${s.sh}/pallets/${p1.id}/putaway`, { items: [{ item_id: p1.ids[0], put_delta: 1, rack: 'E1-1' }] });
  assert.equal(pw.statusCode, 200, pw.body);
  assert.equal(await racksOf(ID.e), 'E1-1=16,PISO=16');
  // 두 번째(마지막) 팔렛 — 1박스만 검수(부족) → 등재 16, 선적 closed
  await scanBoxes(s.sh, p2.id, E, 1);
  const j2 = (await confirm(s.sh, p2.id)).json();
  assert.equal(j2.receipt.stock_applied, 16);
  assert.equal(j2.receipt.first, true);
  assert.equal(await shipStatus(s.sh), 'closed', '전 팔렛 등재 → 마감');
  assert.equal(await stockOf(ID.e), 48);
  assert.equal(await racksOf(ID.e), 'E1-1=16,PISO=32');
  assert.equal(Number((await query(`SELECT received_qty FROM purchase_order_lines WHERE id=$1`, [pl])).rows[0].received_qty), 48, '구매 received_qty');
  // 빠진 박스 발견 → 추가 스캔 후 재확정: 차이(+16)만
  await scanBoxes(s.sh, p2.id, E, 1);
  const j3 = (await confirm(s.sh, p2.id)).json();
  assert.equal(j3.receipt.stock_applied, 16, '재확정은 차이만');
  assert.equal(j3.receipt.pallets_received, 0);
  assert.equal(await stockOf(ID.e), 64);
  assert.equal(await racksOf(ID.e), 'E1-1=16,PISO=48');
  assert.equal(Number((await query(`SELECT received_qty FROM purchase_order_lines WHERE id=$1`, [pl])).rows[0].received_qty), 64);
  // 같은 상태로 다시 확정 — 변화 없음(멱등)
  const j4 = (await confirm(s.sh, p2.id)).json();
  assert.equal(j4.receipt.stock_applied, 0);
  assert.equal(await stockOf(ID.e), 64);
  // 마감 버튼(보조 경로)은 반영할 게 없음
  assert.equal((await post(`/api/inbound/${s.sh}/close`, { pin: PIN })).json().error, 'nothing_new');
});

test('⑥ 재확정으로 수량이 줄면 재고·PISO·구매·선반영 풀도 차이만큼 줄어든다', { skip: SKIP }, async () => {
  const F = `${TAG}-F`;
  const s = await mkUnloaded('DOWN', [[{ pid: ID.f, code: F, cartons: 3, qty: 30 }]]);
  const p = s.pals[0];
  await scanBoxes(s.sh, p.id, F, 3);
  assert.equal((await confirm(s.sh, p.id)).json().receipt.stock_applied, 30);
  const pre0 = Number((await query(`SELECT qty FROM inbound_prestock WHERE product_id=$1`, [ID.f])).rows[0].qty);
  // 잘못 찍은 1박스 취소(void) 후 재확정
  await query(`UPDATE inbound_scans SET voided_at=now() WHERE id = (SELECT max(id) FROM inbound_scans WHERE pallet_id=$1)`, [p.id]);
  const j = (await confirm(s.sh, p.id)).json();
  assert.equal(j.receipt.stock_applied, -10);
  assert.equal(j.receipt.piso_applied, -10);
  assert.equal(await stockOf(ID.f), 20);
  assert.equal(await racksOf(ID.f), 'PISO=20');
  const pre1 = Number((await query(`SELECT qty FROM inbound_prestock WHERE product_id=$1`, [ID.f])).rows[0].qty);
  assert.equal(pre1, pre0 - 10);
});

after(async () => {
  if (SKIP) return;
  try { await cleanup(); } catch (e) { console.error('cleanup', e.message); }
  try { await app.close(); } catch (_) {}
  const { pool } = await import('../src/db.js');
  await pool.end();
});
