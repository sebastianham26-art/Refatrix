// =====================================================================
// 0414 · 판촉물(비매출) 견적 — 종단 검증 (실 PostgreSQL)
//   실행: TEST_PG_URL=postgres://... node --test test/quote_promo_e2e.test.mjs
// =====================================================================
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
const PG = process.env.TEST_PG_URL; const SKIP = !PG;
if (PG) process.env.DATABASE_URL = PG;
const T = 'QPT' + Date.now().toString(36).toUpperCase();
let query, app; const ID = {}; const tok = {};
const call = (method, url, who, payload) => app.inject({ method, url, headers: { authorization: 'Bearer ' + tok[who] }, ...(payload !== undefined ? { payload } : {}) });
const one = async (sql, a = []) => (await query(sql, a)).rows[0];
const stock = async (id) => Number((await one(`SELECT stock_qty FROM products WHERE id=$1`, [id])).stock_qty);
const racks = async (id) => (await query(`SELECT rack, qty::float q FROM product_rack_stock WHERE product_id=$1 ORDER BY rack`, [id])).rows.map((r) => `${r.rack}=${r.q}`).join(',');
const DOC = { file_name: 'x.png', mime_type: 'image/png', data: 'data:image/png;base64,AAAA' };
const counts = async () => one(`SELECT (SELECT COUNT(*) FROM sales_invoices)::int inv, (SELECT COUNT(*) FROM transactions)::int txn, (SELECT COUNT(*) FROM stock_shortages WHERE status='open')::int sh, (SELECT COUNT(*) FROM commission_payouts)::int cp`);
async function promoQuote(lines, who = 'dir', extra = {}) {
  const r = await call('POST', '/api/quotes', who, { customer_id: ID.cust, is_promo: true, lines, ...extra });
  return r;
}
after(async () => { if (SKIP) return; await app.close().catch(() => {}); const { pool } = await import('../src/db.js'); await pool.end().catch(() => {}); setTimeout(() => process.exit(), 500).unref(); });

test('boot', { skip: SKIP }, async () => {
  ({ query } = await import('../src/db.js'));
  const { hashPin } = await import('../src/auth.js');
  const mkU = async (role) => Number((await one(`INSERT INTO users (name, role, pin_hash, login_id) VALUES ($1,$2,$3,$4) RETURNING id`, [T + role, role, hashPin('4321'), (T + role).toLowerCase()])).id);
  ID.dir = await mkU('director'); ID.sup = await mkU('sales_support'); ID.sal = await mkU('sales');
  for (const u of [ID.sup, ID.sal]) for (const p of ['quote', 'sales']) await query(`INSERT INTO user_page_access (user_id, page_key) VALUES ($1,$2) ON CONFLICT DO NOTHING`, [u, p]);
  let n = 0; const mkP = async (code, st, cost, price) => Number((await one(`INSERT INTO products (code,name,stock_qty,avg_cost,list_price,ean) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`, [code, code + ' art', st, cost, price, '99' + String(Date.now()).slice(-8) + String(n++).padStart(3, '0')])).id);
  ID.hat = await mkP(`PRO${T}A`, 20, 35, null); ID.bag = await mkP(`PRO${T}B`, 3, 0, 500); ID.part = await mkP(`${T}P`, 10, 100, 500);
  // RFC 없음 · 할인 40% — 판촉물은 RFC 도 할인도 필요 없어야 한다
  ID.cust = Number((await one(`INSERT INTO customers (name, code, credit_days, discount, owner_id, created_by) VALUES ($1,$2,30,40,$3,$3) RETURNING id`, [T + "O'cli", T, ID.dir])).id);
  await query(`INSERT INTO product_rack_stock (product_id, rack, qty) VALUES ($1,'${T}-1',6),($1,'${T}-2',14)`, [ID.hat]);
  const Fastify = (await import('fastify')).default; const jwt = (await import('@fastify/jwt')).default;
  app = Fastify(); await app.register(jwt, { secret: process.env.JWT_SECRET || 'CHANGE_ME_dev_secret' });
  app.removeContentTypeParser('application/json');
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (r, b, d) => { try { d(null, b && b.trim() ? JSON.parse(b) : {}); } catch (e) { e.statusCode = 400; d(e); } });
  for (const f of ['quoteRoutes', 'salesRoutes', 'warehouseRoutes', 'promoQuoteRoutes', 'productRoutes', 'stockRoutes', 'purchaseRoutes', 'devRequestRoutes', 'processKpiRoutes', 'dailySummaryRoutes', 'customerRoutes', 'portalAlertsRoutes'])
    await app.register((await import(`../src/routes/${f}.js`)).default);
  await app.ready();
  for (const k of ['dir', 'sup', 'sal']) tok[k] = app.jwt.sign({ sub: ID[k] });
});

test('① 작성 — PRO 만 · 단가 0 · 부족분/영업단계 없음, 부품이 섞이면 거절', { skip: SKIP }, async () => {
  const c0 = await counts();
  let r = await promoQuote([{ product_id: ID.hat, qty: 2 }, { product_id: ID.part, qty: 1 }]);
  assert.equal(r.statusCode, 400, r.body); assert.equal(r.json().error, 'promo_only_pro'); assert.deepEqual(r.json().codes, [`${T}P`]);
  r = await promoQuote([]); assert.equal(r.json().error, 'promo_no_lines');
  r = await promoQuote([{ code: 'NOEXISTE1', qty: 1 }]); assert.equal(r.json().error, 'promo_only_pro');
  assert.deepEqual(await counts(), c0, '거절된 견적은 아무것도 남기지 않는다');
  const pv = (await call('POST', '/api/quotes/preview', 'dir', { customer_id: ID.cust, is_promo: true, lines: [{ product_id: ID.bag, qty: 1 }] })).json();
  assert.equal(pv.totals.total, 0); assert.equal(pv.lines[0].list_price, 0); assert.deepEqual(pv.promo_bad, []);
  // 가방: 재고 3 · 요청 5 — 정가 500 이 있어도 0원, 부족 기록 없음
  r = await promoQuote([{ product_id: ID.hat, qty: 8 }, { product_id: ID.bag, qty: 5 }]);
  assert.equal(r.statusCode, 200, r.body); ID.q = r.json().id; assert.equal(r.json().is_promo, true);
  const q = await one(`SELECT * FROM quotes WHERE id=$1`, [ID.q]);
  assert.equal(q.is_promo, true); assert.equal(Number(q.total_mxn), 0); assert.equal(Number(q.discount_rate), 0); assert.equal(q.seller_id, null);
  assert.equal(Number((await one(`SELECT SUM(line_total+final_price+list_price) s FROM quote_lines WHERE quote_id=$1`, [ID.q])).s), 0);
  assert.equal(Number((await one(`SELECT COUNT(*) n FROM stock_shortages WHERE source_quote_id=$1`, [ID.q])).n), 0);
  const it = (await call('GET', '/api/quotes?q=' + q.quote_no, 'dir')).json().items[0];
  assert.equal(it.is_promo, true); assert.equal(it.gp, undefined);
});

test('② 관문 — 매출 전환 불가 · 서명 스캔본 필수 · 예약은 유지', { skip: SKIP }, async () => {
  let r = await call('POST', `/api/quotes/${ID.q}/convert`, 'dir', {}); assert.equal(r.statusCode, 409); assert.equal(r.json().error, 'promo_quote');
  r = await call('POST', `/api/quotes/${ID.q}/promo-issue`, 'dir', {}); assert.equal(r.json().error, 'packing_doc_required');
  assert.equal(await stock(ID.hat), 20);
  const other = (await call('POST', '/api/quotes/preview', 'dir', { customer_id: ID.cust, lines: [{ product_id: ID.hat, qty: 20 }] })).json();
  assert.equal(other.lines[0].avail_stock, 12, '판촉물 견적도 재고를 예약한다');
  r = await call('POST', `/api/quotes/${ID.q}/promo-issue`, 'dir', { issue_date: '2999-01-01' }); assert.equal(r.json().error, 'bad_date');
});

test('③ 포장 — 지시서 · 창고 목록 🎁 · 스캔 · 포장완료', { skip: SKIP }, async () => {
  let r = await call('POST', `/api/quotes/${ID.q}/packing-printed`, 'dir', {}); assert.equal(r.statusCode, 200, r.body);
  assert.equal(r.json().picks[ID.hat].reduce((a, x) => a + x.qty, 0), 8);
  const pq = (await call('GET', '/api/warehouse/packing-queue', 'dir')).json().items.find((x) => x.quote_id === Number(ID.q)); assert.equal(pq.is_promo, true);
  // 출력 뒤에는 구분을 못 바꾼다
  r = await call('PUT', `/api/quotes/${ID.q}`, 'dir', { customer_id: ID.cust, is_promo: false, lines: [{ product_id: ID.hat, qty: 8 }] }); assert.equal(r.json().error, 'promo_locked');
  const box = (await call('POST', `/api/warehouse/packing/${ID.q}/box`, 'dir', {})).json();
  for (const [pid, qty] of [[`PRO${T}A`, 8], [`PRO${T}B`, 3]]) for (let i = 0; i < qty; i++) { r = await call('POST', `/api/warehouse/packing/${ID.q}/add`, 'dir', { box_id: box.box_id || box.id, ctr_code: pid }); assert.equal(r.json().result, 'ok', r.body); }
  const ready = (await call('GET', '/api/warehouse/sales/packing-ready', 'sup')).json().items.find((x) => x.quote_id === Number(ID.q)); assert.equal(ready.is_promo, true);
  r = await call('POST', `/api/quotes/${ID.q}/packing-doc`, 'dir', DOC); assert.equal(r.statusCode, 200, r.body);
  assert.ok((await one(`SELECT packed_at FROM quotes WHERE id=$1`, [ID.q])).packed_at);
  assert.equal((await call('GET', `/api/quotes/${ID.q}/convert-preview`, 'dir')).json().packed, true);
  r = await call('POST', `/api/warehouse/ship/${ID.q}/complete`, 'dir', {}); assert.equal(r.json().error, 'promo_not_issued');
});

test('④ 출고 확정 — 재고·랙만 차감, 인보이스·입금예정·커미션 없음, 동시에 눌러도 한 번', { skip: SKIP }, async () => {
  const c0 = await counts();
  const rs = await Promise.all([1, 2, 3].map(() => call('POST', `/api/quotes/${ID.q}/promo-issue`, 'sup', {})));
  assert.deepEqual(rs.map((x) => x.statusCode).sort(), [200, 409, 409], rs.map((x) => x.body).join('\n'));
  const ok = rs.find((x) => x.statusCode === 200).json();
  assert.equal(ok.total_qty, 11); assert.deepEqual(ok.missing.map((m) => [m.code, m.missing]), [[`PRO${T}B`, 2]]);
  assert.equal(await stock(ID.hat), 12); assert.equal(await stock(ID.bag), 0);
  assert.equal((await racks(ID.hat)).split(',').reduce((a, x) => a + Number(x.split('=')[1]), 0), 12);
  assert.deepEqual(await counts(), c0, '매출·입금예정·부족분·커미션 기록이 늘지 않는다');
  const q = await one(`SELECT status, invoice_id FROM quotes WHERE id=$1`, [ID.q]); assert.equal(q.status, 'promo_issued'); assert.equal(q.invoice_id, null);
  const mv = await one(`SELECT move_type, qty::float, source, sales_invoice_id FROM stock_movements WHERE product_id=$1`, [ID.hat]); assert.deepEqual(mv, { move_type: 'out', qty: 8, source: 'promo', sales_invoice_id: null });
  for (const [m, u, b] of [['PUT', '', { customer_id: ID.cust, lines: [{ product_id: ID.hat, qty: 1 }] }], ['POST', '/status', { status: 'cancelled' }], ['POST', '/delete-request', { reason: 'x' }], ['POST', '/packing-printed', {}]])
    assert.equal((await call(m, `/api/quotes/${ID.q}${u}`, 'dir', b)).json().error, 'promo_issued', m + u);
  // 다른 견적의 가용재고 = 현재고 전부(예약이 남아 이중으로 빠지지 않는다)
  assert.equal((await call('POST', '/api/quotes/preview', 'dir', { customer_id: ID.cust, lines: [{ product_id: ID.hat, qty: 20 }] })).json().lines[0].avail_stock, 12);
  // 창고 출고: SAT 없이 라벨 데이터 · 출고완료
  const sh = (await call('GET', `/api/warehouse/ship/${ID.q}`, 'dir')).json(); assert.equal(sh.is_promo, true); assert.equal(sh.promo_issued, true); assert.equal(sh.total_qty, 11);
  assert.ok(!(await call('GET', '/api/warehouse/packing-queue', 'dir')).json().items.some((x) => x.quote_id === Number(ID.q)));
  assert.equal((await call('POST', `/api/warehouse/ship/${ID.q}/complete`, 'dir', {})).statusCode, 200);
  // 재고 이력 라벨
  assert.equal((await call('GET', `/api/purchases/review/${ID.hat}/movements`, 'dir')).json().items[0].source, '판촉');
});

test('⑤ 출고 내역 — 원가는 디렉터만, 영업은 자기 팀만', { skip: SKIP }, async () => {
  const d = (await call('GET', '/api/promo-issues', 'dir')).json(); const mine = d.items.filter((x) => x.quote_id === Number(ID.q));
  assert.equal(mine.length, 2); assert.equal(mine.find((x) => x.code.endsWith('A')).cost, 280); assert.equal(mine.find((x) => x.code.endsWith('B')).cost, null);
  const s = await call('GET', '/api/promo-issues', 'sup'); assert.equal(s.statusCode, 200, s.body); assert.equal(s.json().can_cost, false); assert.ok(s.json().items.every((x) => !('cost' in x)));
  const v = await call('GET', '/api/promo-issues', 'sal'); assert.equal(v.statusCode, 200, v.body); assert.ok(!v.json().items.some((x) => x.quote_id === Number(ID.q)));
  assert.equal((await call('GET', '/api/promo-issues?from=2000-01-01&to=2000-12-31', 'dir')).json().items.length, 0);
  assert.equal((await call('GET', '/api/promo-issues?from=xx', 'dir')).statusCode, 400);
});

test('⑥ 출고 취소 — 디렉터만 · 사유 필수 · 같은 랙으로 복원 · 다시 확정 가능', { skip: SKIP }, async () => {
  assert.equal((await call('POST', `/api/quotes/${ID.q}/promo-cancel`, 'sup', { reason: 'x' })).statusCode, 403);
  assert.equal((await call('POST', `/api/quotes/${ID.q}/promo-cancel`, 'dir', {})).json().error, 'reason_required');
  assert.equal((await call('POST', `/api/quotes/${ID.q}/promo-cancel`, 'dir', { reason: '오출고' })).statusCode, 200);
  assert.equal(await stock(ID.hat), 20); assert.equal(await stock(ID.bag), 3); assert.equal(await racks(ID.hat), `${T}-1=6,${T}-2=14`);
  assert.equal((await call('POST', `/api/quotes/${ID.q}/promo-cancel`, 'dir', { reason: 'x' })).json().error, 'not_issued');
  assert.equal((await one(`SELECT status FROM quotes WHERE id=$1`, [ID.q])).status, 'confirmed');
  assert.equal((await call('POST', `/api/quotes/${ID.q}/promo-issue`, 'dir', {})).statusCode, 200);
  assert.equal(await stock(ID.hat), 12);
  assert.equal((await call('POST', `/api/quotes/${ID.q}/promo-cancel`, 'dir', { reason: '두번째' })).statusCode, 200);
  assert.equal(await racks(ID.hat), `${T}-1=6,${T}-2=14`, '두 번 확정·취소해도 랙 수량이 정확하다');
  assert.equal(await stock(ID.hat), 20);
});

test('⑦ 판매 ↔ 판촉물 변경 · 복제', { skip: SKIP }, async () => {
  let r = await call('POST', '/api/quotes', 'dir', { customer_id: ID.cust, lines: [{ product_id: ID.bag, qty: 9 }] }); const id = r.json().id;
  assert.equal((await one(`SELECT COUNT(*)::int n FROM stock_shortages WHERE source_quote_id=$1 AND status='open'`, [id])).n, 1);
  const body = { customer_id: ID.cust, lines: [{ product_id: ID.bag, qty: 9 }] };
  r = await call('PUT', `/api/quotes/${id}`, 'dir', { ...body, is_promo: true }); assert.equal(r.statusCode, 200, r.body);
  assert.equal(Number((await one(`SELECT total_mxn FROM quotes WHERE id=$1`, [id])).total_mxn), 0);
  assert.equal((await one(`SELECT COUNT(*)::int n FROM stock_shortages WHERE source_quote_id=$1 AND status='open'`, [id])).n, 0, '판매일 때 적힌 부족분은 정리');
  await call('PUT', `/api/quotes/${id}`, 'dir', body); assert.equal((await one(`SELECT is_promo FROM quotes WHERE id=$1`, [id])).is_promo, true, '키를 안 보내면 구분 유지');
  const cl = (await call('POST', `/api/quotes/${id}/clone`, 'dir', {})).json(); assert.equal((await one(`SELECT is_promo FROM quotes WHERE id=$1`, [cl.id])).is_promo, true);
  await call('PUT', `/api/quotes/${id}`, 'dir', { ...body, is_promo: false });
  assert.equal(Number((await one(`SELECT subtotal_mxn FROM quotes WHERE id=$1`, [id])).subtotal_mxn), 4500, '정가 500 × 9 로 다시 계산(할인은 고객 서류 관문이 0으로 둔다)');
  assert.equal((await call('POST', `/api/quotes/${id}/promo-issue`, 'dir', {})).json().error, 'not_promo_quote');
  await query(`UPDATE quotes SET status='cancelled' WHERE id IN ($1,$2)`, [id, cl.id]);
});

test('⑧ 집계 — 판촉물 견적이 요약·미결·지연·KPI 에 안 잡힌다', { skip: SKIP }, async () => {
  const { computeQuoteSummary } = await import('../src/quoteSummary.js'); const { collectPending } = await import('../src/pendingItems.js');
  const { buildStageCohorts } = await import('../src/stageCohorts.js'); const { buildMonthlyReport } = await import('../src/monthlyReport.js').then((m) => m, () => ({}));
  const s0 = await computeQuoteSummary({ all: true }); const o0 = (await call('GET', '/api/quotes/open-count', 'dir')).json().open;
  const r = await promoQuote([{ product_id: ID.hat, qty: 1 }]); const id = r.json().id;
  await query(`UPDATE quotes SET created_at=now()-interval '20 days', reserve_expires_at=now()+interval '1 day' WHERE id=$1`, [id]);
  assert.deepEqual(await computeQuoteSummary({ all: true }), s0);
  assert.equal((await call('GET', '/api/quotes/open-count', 'dir')).json().open, o0);
  assert.ok(!(await collectPending(new Date().toISOString().slice(0, 10))).some((x) => x.ref_id === Number(id)));
  await buildStageCohorts({ role: 'director', userId: ID.dir }, null, { allTeams: true });
  for (const u of ['/api/process-kpi', `/api/customers/${ID.cust}/monthly-summary?year=2026`]) assert.ok((await call('GET', u, 'dir')).statusCode < 500, u);
  const { runQuoteNotifyJob } = await import('../src/quoteWaNotify.js'); await runQuoteNotifyJob();
  const { sweepStageAlerts } = await import('../src/stageAlerts.js'); await sweepStageAlerts();
  assert.equal((await one(`SELECT COUNT(*)::int n FROM quote_stage_alerts WHERE quote_id=$1`, [id])).n, 0);
  await query(`UPDATE quotes SET status='cancelled' WHERE id=$1`, [id]);
});

test('⑨ 과거 0원 매출 정리 — 재고 불변 · 인보이스·입금예정 제거 · 취소하면 복원', { skip: SKIP }, async () => {
  await query(`UPDATE customers SET rfc=$2 WHERE id=$1`, [ID.cust, 'QPT' + String(Date.now()).slice(-6) + 'AB1']);
  let r = await call('POST', '/api/quotes', 'dir', { customer_id: ID.cust, lines: [{ product_id: ID.hat, qty: 4 }] }); const id = r.json().id;
  await call('POST', `/api/quotes/${id}/packing-printed`, 'dir', {}); await call('POST', `/api/quotes/${id}/packing-doc`, 'dir', DOC);
  r = await call('POST', `/api/quotes/${id}/convert`, 'dir', { seller_id: ID.sal }); assert.equal(r.statusCode, 200, r.body); const inv = r.json().invoice_id;
  const st = await stock(ID.hat), rk = await racks(ID.hat); assert.equal(st, 16);
  // 부품이 섞인 매출은 대상이 아니다
  r = await call('POST', '/api/sales', 'dir', { customer_id: ID.cust, inv_date: '2026-12-30', seller_id: ID.sal, lines: [{ product_id: ID.hat, qty: 1 }, { product_id: ID.part, qty: 1 }] }); assert.equal(r.statusCode, 200, r.body); const mix = r.json().id;
  assert.equal((await call('GET', '/api/promo-issues/legacy', 'sup')).statusCode, 403);
  const L = (await call('GET', '/api/promo-issues/legacy', 'dir')).json().items;
  const me = L.find((x) => x.invoice_id === Number(inv)); assert.ok(me && me.movable, JSON.stringify(me)); assert.match(me.lines, /×4$/); assert.ok(!L.some((x) => x.invoice_id === Number(mix)));
  assert.equal((await call('POST', `/api/promo-issues/legacy/${mix}/move`, 'dir', {})).statusCode, 404);
  const txn = (await one(`SELECT txn_id FROM sales_invoices WHERE id=$1`, [inv])).txn_id;
  r = await call('POST', `/api/promo-issues/legacy/${inv}/move`, 'dir', {}); assert.equal(r.statusCode, 200, r.body);
  assert.equal(await stock(ID.hat), 15); assert.notEqual(rk, ''); // mix 1개만 추가로 빠짐
  assert.equal((await one(`SELECT status FROM sales_invoices WHERE id=$1`, [inv])).status, 'deleted'); assert.ok((await one(`SELECT deleted_at FROM transactions WHERE id=$1`, [txn])).deleted_at);
  assert.equal((await call('POST', `/api/promo-issues/legacy/${inv}/move`, 'dir', {})).statusCode, 404, '두 번 옮겨지지 않는다');
  const items = (await call('GET', '/api/promo-issues', 'dir')).json().items;
  assert.deepEqual(items.filter((x) => x.quote_id === Number(id)).map((x) => [x.kind, x.qty]), [['moved', 4]]);
  assert.ok(items.some((x) => x.kind === 'sale' && x.qty === 1 && x.customer_id === ID.cust), '일반 매출에 0원으로 동봉된 PRO 도 내역에 보인다');
  r = await call('POST', `/api/quotes/${id}/promo-cancel`, 'dir', { reason: '정리 확인' }); assert.equal(r.statusCode, 200, r.body);
  assert.equal(await stock(ID.hat), 19); assert.equal((await racks(ID.hat)).split(',').reduce((a, x) => a + Number(x.split('=')[1]), 0), 19);
});
test('⑩ 마감월 원가·실제 SAT 번호가 있으면 옮기지 않는다', { skip: SKIP }, async () => {
  const mk = async () => { const r = await call('POST', '/api/sales', 'dir', { customer_id: ID.cust, inv_date: '2026-01-15', seller_id: ID.sal, lines: [{ product_id: ID.hat, qty: 1 }] }); assert.equal(r.statusCode, 200, r.body); return r.json().id; };
  const a = await mk(); await query(`UPDATE sales_invoices SET sat_no=$2 WHERE id=$1`, [a, T + '-SAT']);
  let r = await call('POST', `/api/promo-issues/legacy/${a}/move`, 'dir', {}); assert.equal(r.json().error, 'blocked');
  const b = await mk(); const had = (await query(`SELECT 1 FROM period_closings WHERE period='2026-01'`)).rows.length;
  if (!had) await query(`INSERT INTO period_closings (period) VALUES ('2026-01')`);
  r = await call('POST', `/api/promo-issues/legacy/${b}/move`, 'dir', {}); assert.equal(r.json().error, 'blocked'); assert.match(r.json().note, /마감/);
  if (!had) await query(`DELETE FROM period_closings WHERE period='2026-01'`);
  r = await call('POST', `/api/promo-issues/legacy/${b}/move`, 'dir', {}); assert.equal(r.statusCode, 200, r.body); assert.equal(r.json().quote_no, null, '견적 없이 등록된 매출도 옮긴다');
});
