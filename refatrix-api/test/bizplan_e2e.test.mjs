// 사업계획(0404) — 규칙 + 실제 PostgreSQL E2E
//   실행: node --test test/bizplan_e2e.test.mjs
//         TEST_PG_URL=postgres://... node --test test/bizplan_e2e.test.mjs   (0404 까지 migrate 된 DB)
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url));
const API = join(HERE, '..'), REPO = join(API, '..');
const PG = process.env.TEST_PG_URL || '';
if (PG) process.env.DATABASE_URL = PG;
else process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgres://x@localhost:1/none';

const B = await import('../src/routes/bizplanRoutes.js');

after(async () => {
  if (!PG) return;
  const { pool } = await import('../src/db.js');
  await pool.end().catch(() => {});
  setTimeout(() => process.exit(process.exitCode || 0), 300);
});

test('A1 검색어 분해 — 차종 + 연식(4자리·2자리)', () => {
  assert.deepEqual(B.splitQuery('Versa 2016'), { tx: ['versa'], yr: 2016 });
  assert.deepEqual(B.splitQuery('jetta 16'), { tx: ['jetta'], yr: 2016 });
  assert.deepEqual(B.splitQuery('Rótula Aveo'), { tx: ['rotula', 'aveo'], yr: null });
});
test('A2 적용차종 파싱', () => {
  assert.deepEqual(B.parseApps('NISSAN March 2011-2025 // NISSAN V-Drive 2020-2025').map((a) => [a.y1, a.y2]), [[2011, 2025], [2020, 2025]]);
});
test('A4 액션 플랜·메뉴 정리 (0408)', () => {
  const a = B.actions12([[{ m: 'D01', n: '  apartar 200 pzas ' }, { m: 'D01', n: 'dup' }, { m: 'bad id!', n: 'x' }], 'x', [{ m: 'K03' }]]);
  assert.equal(a.length, 12); assert.deepEqual(a[0], [{ m: 'D01', n: 'apartar 200 pzas' }]); assert.deepEqual(a[1], []); assert.deepEqual(a[2], [{ m: 'K03', n: '' }]);
  assert.equal(B.actions12([Array.from({ length: 20 }, (_, i) => ({ m: 'N' + i }))])[0].length, 8, '한 달 최대 8개');
  const mn = B.cleanMenu([{ id: 'X1', t: 'kit', es: 'Lanzar amortiguador', ko: '' }, { id: 'X1', t: 'def', es: 'dup' }, { id: 'X2', t: 'zzz', es: 'tipo malo' }, { id: 'X3', t: 'new', ko: '컨사인먼트' }]);
  assert.deepEqual(mn.map((x) => x.id), ['X1', 'X3']);
  assert.deepEqual(B.cleanMenu([{ id: 'D01', del: true }, { id: 'D02', t: 'def', es: 'Visita semanal' }, { id: 'D01', t: 'def', es: 'dup' }]), [{ id: 'D01', del: true }, { id: 'D02', t: 'def', es: 'Visita semanal', ko: 'Visita semanal', res: '', rko: '' }]); assert.equal(mn[0].ko, 'Lanzar amortiguador'); assert.equal(mn[1].es, '컨사인먼트');
});
test('A3 입력 검증 — 12개월·음수 거부·정수', () => {
  assert.deepEqual(B.num12(Array(12).fill('3.6'), { int: true }), Array(12).fill(4));
  assert.throws(() => B.num12([1, 2]));
  assert.throws(() => B.num12(Array(12).fill(-1)));
  assert.equal(B.cleanItems([{ code: ' cq0280l ', qty: Array(12).fill(1) }])[0].code, 'CQ0280L');
});
test('B1 배선 — server.js 등록 · 마이그레이션 · nav 화면키', () => {
  const srv = readFileSync(join(API, 'src/server.js'), 'utf8');
  assert.match(srv, /import bizplanRoutes from '\.\/routes\/bizplanRoutes\.js'/);
  assert.match(srv, /app\.register\(bizplanRoutes\)/);
  assert.match(readFileSync(join(API, 'migrations/0404_bizplan.sql'), 'utf8'), /CREATE UNIQUE INDEX IF NOT EXISTS uq_bizplan_customer_year/);
  assert.match(readFileSync(join(API, 'migrations/0405_bizplan_will.sql'), 'utf8'), /will_flags/);
  assert.match(readFileSync(join(API, 'migrations/0406_bizplan_notes.sql'), 'utf8'), /bizplan_notes/);
  assert.match(readFileSync(join(API, 'migrations/0408_bizplan_actions.sql'), 'utf8'), /action_menu/);
  assert.match(readFileSync(join(API, 'migrations/0409_bizplan_memos.sql'), 'utf8'), /bizplan_memos/);
  assert.match(readFileSync(join(API, 'migrations/0410_bizplan_memo_summaries.sql'), 'utf8'), /bizplan_memo_summaries/);
  assert.throws(() => B.cleanNote('  '));
  { const a = B.scheduleArrivals({ year: 2027,
      shipments: [{ product_id: 1, code: 'CQ0280L', eta: '2027-01-14', qty: 1050 }, { product_id: 2, code: 'X', eta: '2026-12-30', qty: 5 }],
      poLines: [{ product_id: 1, code: 'CQ0280L', ref: '100RA26I1C', order_date: '2026-09-21', open: 800 }, { product_id: 1, code: 'CQ0280L', ref: '100RA26J1C', order_date: '2026-10-01', open: 500 },
        { product_id: 1, code: 'CQ0280L', ref: '100RA26L1C', order_date: '2026-11-20', open: 350 }, { product_id: 3, code: 'Y', ref: 'ABC', order_date: '2026-12-01', open: 7 }] });
    assert.deepEqual(a.CQ0280L.map((e) => [e.ym, e.qty, e.src]), [['2027-01', 1050, 'transit'], ['2027-03', 350, 'po'], ['2027-04', 250, 'po']], 'FIFO: 운송 1050 이 I1C 800 + J1C 250 을 채우고, L1C(100RA26L) 는 3월, J1C 남은 250(도착일 없음) 은 4월');
    assert.deepEqual(a.X.map((e) => e.ym), ['2027-01']); assert.deepEqual(a.Y.map((e) => [e.ym, e.qty]), [['2027-04', 7]]); }
  { const t = B.topByCat([{ code: 'CQ1', name: 'Horquilla der', stock_qty: 5 }, { code: 'CQ2', name: 'HORQUILLA izq', stock_qty: 9 }, { code: 'CB1', name: 'Rótula inferior', stock_qty: 3 }, { code: 'X', name: 'Amortiguador', stock_qty: 99 }], 1);
    assert.equal(t.length, 6); assert.deepEqual(t[0].items.map((x) => x.code), ['CQ2']); assert.equal(t[1].items[0].code, 'CB1'); assert.equal(t[5].items.length, 0); assert.equal(t[0].items[0].ordered, 0); }
  assert.deepEqual(B.prevSalesFrom([{ ym: '2026-03', revenue: '1234.567' }, { ym: '2025-03', revenue: 9 }], 2026), [0, 0, 1234.57, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  assert.deepEqual(B.willFlags(null), { staff: false, scen: true, purchase: true });
  const nav = readFileSync(join(REPO, 'refatrix-nav.js'), 'utf8');
  assert.match(nav, /bizplan:\{file:'refatrix-bizplan\.html'/);
  assert.match(nav, /screens:\['board','boardNotice','boardTodo','wbr','daily','bizplan'\]/);
  const page = readFileSync(join(REPO, 'refatrix-bizplan.html'), 'utf8');
  assert.match(page, /__loginGate/);
  assert.match(page, /\/api\/bizplan\//);
  assert.doesNotMatch(page, /Refaccionaria del Sureste|const seed=/, '목업 예시 데이터가 남아 있으면 안 됨');
});

test('C E2E — 권한 · 저장 · 고객 독점 · 임시번호 · 확정 잠금 · 제품찾기', { skip: !PG }, async () => {
  const { pool } = await import('../src/db.js');
  const { buildApp } = await import('../src/server.js');
  const q = (s, p) => pool.query(s, p);
  const Y = 2031;   // 운영 연도와 겹치지 않는 테스트 연도
  await q(`DELETE FROM bizplan_customers WHERE year=$1`, [Y]); await q(`DELETE FROM bizplan_reps WHERE year=$1`, [Y]); await q(`DELETE FROM bizplan_plans WHERE year=$1`, [Y]); await q(`DELETE FROM bizplan_notes WHERE year=$1`, [Y]);
  const mkUser = async (login, role) => {
    const r = await q(`SELECT id FROM users WHERE login_id=$1`, [login]);
    if (r.rows[0]) return Number(r.rows[0].id);
    return Number((await q(`INSERT INTO users (name, role, pin_hash, login_id) VALUES ($1,$2,'x',$3) RETURNING id`, [login.toUpperCase() + ' BP', role, login])).rows[0].id);
  };
  const dirId = Number((await q(`SELECT id FROM users WHERE role='director' AND deleted_at IS NULL ORDER BY id LIMIT 1`)).rows[0].id);
  const oscar = await mkUser('bp_oscar', 'sales'), maria = await mkUser('bp_maria', 'sales'), luis = await mkUser('bp_luis', 'viewer');
  const cust = async (code, name, disc, days) => {
    const r = await q(`SELECT id FROM customers WHERE code=$1`, [code]);
    if (r.rows[0]) return Number(r.rows[0].id);
    return Number((await q(`INSERT INTO customers (code, name, discount, credit_days) VALUES ($1,$2,$3,$4) RETURNING id`, [code, name, disc, days])).rows[0].id);
  };
  const cA = await cust('BP-0001', 'BP Refaccionaria A', 47, 30);
  const prod = async (code, name, app, list, stock, syd) => {
    let id = (await q(`SELECT id FROM products WHERE code=$1`, [code])).rows[0]?.id;
    if (!id) id = (await q(`INSERT INTO products (code, name, app, list_price, stock_qty, avg_cost) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`, [code, name, app, list, stock, list * 0.15])).rows[0].id;
    if (syd && !(await q(`SELECT 1 FROM product_syd_codes WHERE syd_code=$1`, [syd])).rows[0]) await q(`INSERT INTO product_syd_codes (product_id, syd_code) VALUES ($1,$2)`, [id, syd]);
  };
  await prod('BPQ0001L', 'HORQUILLA', 'NISSAN Versa 2012-2019 // NISSAN March 2011-2025', 1229, 114, 'BP151604');
  await prod('BPQ0002L', 'HORQUILLA', 'NISSAN Versa 2020-2025', 1500, 5, null);
  await prod('BPB0003', 'RÓTULA', 'NISSAN Versa 2012-2019', 291, 64, null);

  const app = buildApp(); await app.ready();
  const tok = (id, role) => app.jwt.sign({ sub: id, role });
  const T = { dir: tok(dirId, 'director'), oscar: tok(oscar, 'sales'), maria: tok(maria, 'sales'), luis: tok(luis, 'viewer') };
  const call = async (who, method, url, payload) => {
    const r = await app.inject({ method, url, payload, headers: { authorization: 'Bearer ' + T[who] } });
    return { code: r.statusCode, body: r.body ? JSON.parse(r.body) : null };
  };
  const months = (n) => Array(12).fill(n);

  // 영업사원 등록(디렉터만)
  assert.equal((await call('oscar', 'PUT', `/api/bizplan/${Y}/reps`, { reps: [{ user_id: oscar }] })).code, 403);
  assert.equal((await call('dir', 'PUT', `/api/bizplan/${Y}/reps`, { reps: [{ user_id: oscar, color: '#0058a3' }, { user_id: maria, color: '#ffdb00' }] })).code, 200);

  // 디렉터 목표·가정값 — 직원 응답엔 가정값 없음, 본인 할당률만
  assert.equal((await call('dir', 'PUT', `/api/bizplan/${Y}/plan`, { dir_total: 1200000, dir_pct: months(100 / 12), rep_alloc: { [oscar]: 60, [maria]: 40 }, params: { fijo: 800000 }, scenario: { s0: 250000 } })).code, 200);
  const gO = await call('oscar', 'GET', `/api/bizplan/${Y}`);
  assert.equal(gO.code, 200); assert.equal(gO.body.me.is_rep, true);
  assert.equal(gO.body.plan.params, undefined, '직원에게 가정값 비공개'); assert.equal(gO.body.plan.rep_alloc, undefined);
  assert.equal(gO.body.plan.my_pct, 60);
  assert.equal(Math.round(gO.body.plan.company_monthly.reduce((a, b) => a + b, 0)), 1200000);
  assert.equal((await call('dir', 'GET', `/api/bizplan/${Y}`)).body.plan.params.fijo, 800000);

  // 오스카: 고객 행 추가·저장 (ERP 마스터는 그대로)
  const add = await call('oscar', 'POST', `/api/bizplan/${Y}/customers`, {});
  assert.equal(add.code, 201); const rowO = add.body.customer.id;
  const v0 = (await call('oscar', 'GET', `/api/bizplan/${Y}/version`)).body.version;
  const sv = await call('oscar', 'PUT', `/api/bizplan/customers/${rowO}`, { mode: 'exist', customer_id: cA, level: 'Oro', discount: 50, pay_days: 45, items: [{ code: 'bpq0001l', qty: months(10) }], extra: months(5000) });
  assert.equal(sv.code, 200); assert.equal(sv.body.customer.items[0].code, 'BPQ0001L'); assert.equal(sv.body.customer.pay_days, 45);
  assert.notEqual(sv.body.version, v0, '저장하면 버전이 바뀜(실시간 동기화)');
  const master = (await q(`SELECT COALESCE(discount_agreed,discount) AS discount, COALESCE(credit_days_agreed,credit_days) AS credit_days FROM customers WHERE id=$1`, [cA])).rows[0];
  const mc = (await call('oscar', 'GET', `/api/bizplan/meta/customers`)).body.customers.find((c) => c.id === cA);
  assert.equal(mc.discount, 47, '마스터 목록 = 약정 할인율'); assert.equal(mc.credit_days, 30);
  assert.equal(Number(master.discount), 47); assert.equal(Number(master.credit_days), 30);

  // 마리아: 남의 행 수정 불가, 같은 고객 선점 불가(이름 안내), 임시 신규고객 번호 유지
  assert.equal((await call('maria', 'PUT', `/api/bizplan/customers/${rowO}`, { mode: 'none' })).code, 403);
  const addM = await call('maria', 'POST', `/api/bizplan/${Y}/customers`, {}); const rowM = addM.body.customer.id;
  const taken = await call('maria', 'PUT', `/api/bizplan/customers/${rowM}`, { mode: 'exist', customer_id: cA });
  assert.equal(taken.code, 409); assert.equal(taken.body.error, 'customer_taken'); assert.equal(taken.body.rep_id, oscar);
  const n1 = (await call('maria', 'PUT', `/api/bizplan/customers/${rowM}`, { mode: 'new', note: 'Taller Escobedo', discount: 10 })).body.customer.tmp_no;
  const n2 = (await call('maria', 'PUT', `/api/bizplan/customers/${rowM}`, { mode: 'new', note: 'Taller Escobedo 2', discount: 10 })).body.customer.tmp_no;
  assert.ok(n1 > 0); assert.equal(n1, n2, '임시번호는 한 번 정해지면 유지');

  // 영업사원이 아닌 직원: 읽기만
  assert.equal((await call('luis', 'GET', `/api/bizplan/${Y}`)).body.customers.length, 2, '전 영업사원 계획 열람');
  assert.equal((await call('luis', 'POST', `/api/bizplan/${Y}/customers`, {})).code, 403);
  // 디렉터는 영업사원 대신 입력 가능
  assert.equal((await call('dir', 'POST', `/api/bizplan/${Y}/customers`, { rep_id: maria })).code, 201);

  // 검증
  assert.equal((await call('oscar', 'PUT', `/api/bizplan/customers/${rowO}`, { mode: 'none', items: [{ code: 'X', qty: [1, 2] }] })).code, 400);

  // 고객이 있는 영업사원은 목록에서 못 뺌
  assert.equal((await call('dir', 'PUT', `/api/bizplan/${Y}/reps`, { reps: [{ user_id: oscar }] })).code, 409);

  // 0407 「Venta adicional」 활동: 금액이 있는 달은 활동을 써야 확정 가능
  // 1226a: 확정은 숫자 확정 — 활동이 비어도 확정되고, 빈 활동 수만 알려 준다
  const mcX = await call('dir', 'POST', `/api/bizplan/${Y}/confirm`, { confirmed: true });
  assert.equal(mcX.code, 200); assert.ok(mcX.body.missing_activity > 0, '빈 활동 수');
  assert.deepEqual(B.missingActivities([{ id: rowO, rep_id: 1, kind: 'rep', extra: [5], extra_notes: [''] }]).length, 1);
  await call('dir', 'POST', `/api/bizplan/${Y}/confirm`, { confirmed: false });
  const actsX = months(0).map((_, i) => (i === 0 ? '  Visita semanal + promo kit  ' : 'Promo ' + (i + 1)));
  const saX = await call('oscar', 'PUT', `/api/bizplan/customers/${rowO}`, { mode: 'exist', customer_id: cA, items: [{ code: 'BPQ0001L', qty: months(10) }], extra: months(5000), extra_notes: actsX });
  assert.equal(saX.code, 200); assert.equal(saX.body.customer.extra_notes[0], 'Visita semanal + promo kit'); assert.equal(saX.body.customer.extra_notes.length, 12);
  const keepX = await call('oscar', 'PUT', `/api/bizplan/customers/${rowO}`, { mode: 'exist', customer_id: cA, items: [{ code: 'BPQ0001L', qty: months(10) }], extra: months(5000) });
  assert.equal(keepX.body.customer.extra_notes[1], 'Promo 2', '보내지 않으면 기존 활동 유지');
  assert.equal(B.notes12(['x'.repeat(400)])[0].length, 300);
  assert.deepEqual(B.missingActivities([{ id: 1, rep_id: 2, kind: 'rep', extra: [100, 0], extra_notes: [''] }, { id: 3, rep_id: 2, kind: 'will', extra: [100], extra_notes: [] }]), [{ id: 1, rep_id: 2, month: 1 }]);

  // 확정하면 잠김, 다시 열면 풀림
  const cfm = await call('dir', 'POST', `/api/bizplan/${Y}/confirm`, { confirmed: true, rows: [{ id: rowO, months: months(7000) }] });
  assert.equal(cfm.code, 200);
  assert.equal((await call('oscar', 'PUT', `/api/bizplan/customers/${rowO}`, { mode: 'exist', customer_id: cA })).code, 409, '확정 뒤 숫자는 잠김');
  // 1227n: 확정 뒤에도 품목 월 메모는 기록 가능(수량은 그대로)
  const g0 = (await call('oscar', 'GET', `/api/bizplan/${Y}`)).body.customers.find((c) => c.id === rowO);
  const inotes = g0.items.map((it, k) => ({ code: it.code, notes: months(0).map((_, i) => (k === 0 && i === 0 ? 'Entrega 15 ene' : '')) }));
  const nr = await call('oscar', 'PUT', `/api/bizplan/customers/${rowO}/activity`, { item_notes: inotes });
  assert.equal(nr.code, 200);
  if (g0.items.length) { assert.equal(nr.body.customer.items[0].notes[0], 'Entrega 15 ene'); assert.deepEqual(nr.body.customer.items[0].qty, g0.items[0].qty, '수량은 그대로'); }
  assert.equal(B.cleanItems([{ code: 'x', qty: months(1), notes: ['', ''] }])[0].notes, undefined, '빈 메모는 저장 안 함');
  // 1226a: 확정 → 영업 › 매출목표 반영 (회사 = 디렉터 월 목표, 고객 = 화면이 보낸 월 금액)
  assert.equal(cfm.body.targets.customers >= 1, true);
  const ymJan = `${Y}-01`;
  const tc = (await pool.query(`SELECT amount FROM target_customer_months WHERE customer_id=$1 AND ym=$2`, [cA, ymJan])).rows[0];
  assert.equal(Number(tc.amount), 7000, '고객 월 목표 반영');
  const mt = (await pool.query(`SELECT amount FROM monthly_targets WHERE ym=$1`, [ymJan])).rows[0];
  assert.ok(mt, '회사 월 목표 반영');
  // 1227d: 실제 매출(세부 진단)
  await pool.query(`DELETE FROM sales_invoices WHERE customer_id=$1 AND EXTRACT(YEAR FROM inv_date)=$2`, [cA, Y]);
  await pool.query(`INSERT INTO sales_invoices (customer_id, inv_date, subtotal_mxn, total_mxn, status, owner_id) VALUES ($1, make_date($2,1,10), 1500, 1740, 'posted', $3)`, [cA, Y, oscar]);
  const ac = await call('dir', 'GET', `/api/bizplan/${Y}/actuals`);
  assert.equal(ac.code, 200); assert.equal(ac.body.scope, 'all');
  assert.equal(ac.body.by_customer[cA][0], 1500); assert.equal(ac.body.by_seller[oscar][0], 1500);
  assert.ok(!(ac.body.unplanned[oscar] && ac.body.unplanned[oscar][0]), '계획 안 고객은 계획 밖에 안 잡힘');
  const acM = await call('maria', 'GET', `/api/bizplan/${Y}/actuals`);
  assert.equal(acM.body.scope, 'mine'); assert.equal(acM.body.by_customer[cA], undefined, '남의 고객 실적은 안 보임');
  // 1228f: 회의 진행자 — 디렉터가 지정한 영업사원은 전체를 보고, 남의 고객 메모·활동도 쓴다(숫자는 불가)
  assert.equal((await call('maria', 'PUT', `/api/bizplan/${Y}/facilitators`, { user_ids: [maria] })).code, 403);
  assert.equal((await call('maria', 'PUT', `/api/bizplan/customers/${rowO}/activity`, { extra_notes: months(0).map(() => 'x') })).code, 403, '지정 전에는 불가');
  const fx = await call('dir', 'PUT', `/api/bizplan/${Y}/facilitators`, { user_ids: [maria, 999999] });
  assert.equal(fx.code, 200); assert.deepEqual(fx.body.facilitators, [maria], '계획의 영업사원만');
  const gm = await call('maria', 'GET', `/api/bizplan/${Y}`);
  assert.equal(gm.body.me.is_facilitator, true); assert.equal(gm.body.me.view_all, true);
  assert.ok(gm.body.customers.some((c) => c.id === rowO), '남의 고객도 보임');
  const fa = await call('maria', 'PUT', `/api/bizplan/customers/${rowO}/activity`, { extra_notes: months(0).map((_, i) => (i === 1 ? 'Junta: seguimiento' : '')) });
  assert.equal(fa.code, 200); assert.equal(fa.body.customer.extra_notes[1], 'Junta: seguimiento');
  assert.equal((await call('maria', 'GET', `/api/bizplan/${Y}/actuals`)).body.scope, 'all');
  await call('dir', 'PUT', `/api/bizplan/${Y}/facilitators`, { user_ids: [] });
  assert.equal((await call('maria', 'GET', `/api/bizplan/${Y}`)).body.me.is_facilitator, false);
  // 1226i: 인트로 진척도 — 로그인한 누구나, 확정된 영업사원 계획 대비
  const it1 = await call('maria', 'GET', `/api/bizplan/${Y}/intro`);
  assert.equal(it1.code, 200); assert.equal(it1.body.confirmed, true);
  const itO = it1.body.reps.find((r) => r.uid === oscar);
  assert.ok(itO && itO.plan >= 7000, '영업사원 이번 달 계획');
  assert.ok(it1.body.company.target > 0 && it1.body.days >= 28);
  assert.equal(B.BIZPLAN_API_BUILD === undefined || typeof it1.body.build === 'string', true);
  // 1226a: 확정 뒤에도 활동 메모·액션 플랜은 입력 가능 + 작성자·시각 도장
  const act1 = await call('oscar', 'PUT', `/api/bizplan/customers/${rowO}/activity`, { extra_notes: months(0).map((_, i) => (i === 2 ? 'Visita + kit March' : 'Promo ' + (i + 1))), actions: Array.from({ length: 12 }, (_, i) => (i === 2 ? [{ m: 'D01', n: 'Apartar', by: 999, at: 'falso' }] : [])) });
  assert.equal(act1.code, 200);
  assert.equal(act1.body.customer.extra_notes[2], 'Visita + kit March');
  assert.ok(act1.body.customer.extra_notes_meta[2].by_name && act1.body.customer.extra_notes_meta[2].at, '활동 메모 작성자·시각');
  const a3 = act1.body.customer.actions[2][0];
  assert.equal(a3.m, 'D01'); assert.notEqual(a3.by, 999, '보낸 도장은 무시'); assert.ok(a3.at && a3.at !== 'falso');
  const act2 = await call('oscar', 'PUT', `/api/bizplan/customers/${rowO}/activity`, { actions: Array.from({ length: 12 }, (_, i) => (i === 2 ? [{ m: 'D01', n: 'Apartar' }, { m: 'K01', n: 'kit' }] : [])) });
  assert.equal(act2.body.customer.actions[2][0].at, a3.at, '그대로인 항목은 도장 유지');
  assert.equal((await call('maria', 'PUT', `/api/bizplan/customers/${rowO}/activity`, { extra_notes: months(0).map(() => 'x') })).code, 403, '남의 고객 활동은 불가');
  await call('dir', 'POST', `/api/bizplan/${Y}/confirm`, { confirmed: false });
  assert.equal((await call('oscar', 'PUT', `/api/bizplan/customers/${rowO}`, { mode: 'exist', customer_id: cA, items: [{ code: 'BPQ0001L', qty: months(10) }] })).code, 200);

  // 제품찾기 — 연식 범위 · 악센트 무시 · SYD
  const s1 = (await call('oscar', 'GET', `/api/bizplan/products/search?q=${encodeURIComponent('versa 2016')}`)).body.items.map((i) => i.code);
  assert.ok(s1.includes('BPQ0001L') && s1.includes('BPB0003')); assert.ok(!s1.includes('BPQ0002L'), '2020-2025 용은 2016에 안 나옴');
  assert.equal(s1[0], 'BPQ0001L', '오르키야 먼저');
  const s2 = (await call('oscar', 'GET', `/api/bizplan/products/search?q=rotula%20versa`)).body.items.map((i) => i.code);
  assert.ok(s2.includes('BPB0003'));
  const rs = (await call('oscar', 'POST', `/api/bizplan/products/resolve`, { codes: ['bp151604', 'BPB0003', 'NOPE'] })).body.items;
  assert.equal(rs.BP151604.code, 'BPQ0001L'); assert.equal(rs.BP151604.via, 'SYD'); assert.equal(rs.BPB0003.stock, 64); assert.equal(rs.NOPE, undefined);

  // 디렉터 의지치(0405) — 고객 + 월 금액만, 디렉터만, 영업사원 할당과 별개, 직원 공개는 토글
  const cB = await cust('BP-0002', 'BP Refaccionaria B', 40, 60);
  assert.equal((await call('oscar', 'POST', `/api/bizplan/${Y}/customers`, { kind: 'will' })).code, 403, '영업사원은 의지치 입력 불가');
  const w = await call('dir', 'POST', `/api/bizplan/${Y}/customers`, { kind: 'will' });
  assert.equal(w.code, 201); assert.equal(w.body.customer.kind, 'will'); const wid = w.body.customer.id;
  const ws = await call('dir', 'PUT', `/api/bizplan/customers/${wid}`, { mode: 'exist', customer_id: cB, extra: months(100000), items: [{ code: 'X', qty: months(1) }], discount: 30, level: 'Oro' });
  assert.equal(ws.code, 200); assert.deepEqual(ws.body.customer.items, [], '의지치는 품목 없음'); assert.equal(ws.body.customer.discount, 0); assert.equal(ws.body.customer.extra[0], 100000);
  const gW = await call('oscar', 'GET', `/api/bizplan/${Y}`);
  assert.equal(Math.round(gW.body.plan.company_monthly.reduce((a, b) => a + b, 0)), 1200000, '회사(배분) 목표는 의지치와 무관');
  assert.equal(gW.body.plan.my_pct, 60);
  assert.equal(gW.body.plan.will_flags.staff, false);
  assert.ok(!gW.body.customers.some((c) => c.kind === 'will'), '기본: 직원에게 의지치 금액 비공개');
  assert.deepEqual(gW.body.will_taken, [cB], '숨겨도 고객 중복 선택은 막도록 id 만');
  const tk = await call('oscar', 'PUT', `/api/bizplan/customers/${rowO}`, { mode: 'exist', customer_id: cB });
  assert.equal(tk.code, 409); assert.equal(tk.body.rep_name, 'Director'); assert.equal(tk.body.will, true);
  assert.equal((await call('oscar', 'PUT', `/api/bizplan/customers/${wid}`, { mode: 'none' })).code, 403);
  assert.equal((await call('oscar', 'PUT', `/api/bizplan/${Y}/will_flags`, { staff: true })).code, 403);
  const fl = await call('dir', 'PUT', `/api/bizplan/${Y}/will_flags`, { staff: true, scen: false, bogus: 1 });
  assert.deepEqual(fl.body.will_flags, { staff: true, scen: false, purchase: true });
  const gW2 = await call('oscar', 'GET', `/api/bizplan/${Y}`);
  assert.ok(gW2.body.customers.some((c) => c.kind === 'will' && c.customer_id === cB)); assert.deepEqual(gW2.body.will_taken, []);
  assert.equal(gW2.body.plan.will_flags.scen, undefined, '직원에겐 staff 토글만');
  assert.deepEqual((await call('dir', 'GET', `/api/bizplan/${Y}`)).body.plan.will_flags, { staff: true, scen: false, purchase: true });
  assert.equal((await call('dir', 'PUT', `/api/bizplan/${Y}/reps`, { reps: [{ user_id: oscar }, { user_id: maria }] })).code, 200, '의지치 행 때문에 영업사원 목록 저장이 막히지 않음');
  await call('dir', 'POST', `/api/bizplan/${Y}/confirm`, { confirmed: true });
  assert.equal((await call('dir', 'PUT', `/api/bizplan/customers/${wid}`, { mode: 'exist', customer_id: cB, extra: months(1) })).code, 409, '확정 후 의지치도 잠김');
  await call('dir', 'POST', `/api/bizplan/${Y}/confirm`, { confirmed: false });
  assert.equal((await call('dir', 'DELETE', `/api/bizplan/customers/${wid}`)).code, 200);

  // 1221u socio = 디렉터 화면 읽기 전용
  { const so = await mkUser('bp_socio', 'socio'); T.socio = tok(so, 'socio');
    const g = await call('socio', 'GET', `/api/bizplan/${Y}`);
    assert.equal(g.code, 200); assert.equal(g.body.me.view_all, true); assert.equal(g.body.me.is_director, false); assert.equal(g.body.me.is_socio, true);
    assert.ok(g.body.plan.params && g.body.plan.rep_alloc && g.body.plan.will_flags.scen !== undefined, '디렉터와 같은 계획 데이터');
    assert.equal((await call('socio', 'PUT', `/api/bizplan/${Y}/plan`, { dir_total: 1 })).code, 403, 'socio 는 수정 불가');
    assert.equal((await call('socio', 'PUT', `/api/bizplan/${Y}/will_flags`, { staff: true })).code, 403);
    assert.equal((await call('socio', 'POST', `/api/bizplan/${Y}/confirm`, { confirmed: true })).code, 403); }
  // 캘린더 메모(0406) — 누구나 작성 · 작성자 표시 · 수정/삭제는 작성자 또는 디렉터
  const note1 = await call('oscar', 'POST', `/api/bizplan/${Y}/notes`, { month: 2, body: '  Visita a Expo Manufactura con 5 clientes  ' });
  assert.equal(note1.code, 201); assert.equal(note1.body.note.body, 'Visita a Expo Manufactura con 5 clientes'); assert.equal(note1.body.note.month, 2);
  assert.ok(note1.body.note.author, '작성자 이름');
  assert.equal((await call('luis', 'POST', `/api/bizplan/${Y}/notes`, { month: 7, body: 'Promo verano' })).code, 201, '조회 권한도 메모 작성 가능');
  assert.equal((await call('oscar', 'POST', `/api/bizplan/${Y}/notes`, { month: 13, body: 'x' })).code, 400);
  assert.equal((await call('oscar', 'POST', `/api/bizplan/${Y}/notes`, { month: 3, body: '   ' })).code, 400);
  assert.equal((await call('oscar', 'POST', `/api/bizplan/${Y}/notes`, { month: 3, body: 'x'.repeat(501) })).code, 400);
  const nid = note1.body.note.id;
  assert.equal((await call('maria', 'PUT', `/api/bizplan/notes/${nid}`, { body: 'hack' })).code, 403, '남의 메모 수정 불가');
  assert.equal((await call('maria', 'DELETE', `/api/bizplan/notes/${nid}`)).code, 403);
  assert.equal((await call('oscar', 'PUT', `/api/bizplan/notes/${nid}`, { body: 'Expo: 8 clientes' })).body.note.body, 'Expo: 8 clientes');
  assert.equal((await call('maria', 'GET', `/api/bizplan/${Y}/arrivals`)).code, 200);
  const st = await call('maria', 'GET', '/api/bizplan/stock/top?per=10'); assert.equal(st.code, 200); assert.equal(st.body.categories.length, 6);
  const gN = await call('maria', 'GET', `/api/bizplan/${Y}`);
  assert.equal(gN.body.prev_sales.year, Y - 1); assert.equal(gN.body.prev_sales.monthly.length, 12);
  assert.deepEqual(gN.body.notes.map((n) => n.month), [2, 7]); assert.equal(gN.body.notes[0].body, 'Expo: 8 clientes');
  const vv = (await call('maria', 'GET', `/api/bizplan/${Y}/version`)).body; assert.equal(vv.build, 'bizplan-api-1228f-fac');
  const v1 = vv.version;
  assert.equal((await call('dir', 'DELETE', `/api/bizplan/notes/${nid}`)).code, 200, '디렉터는 삭제 가능');
  assert.notEqual((await call('maria', 'GET', `/api/bizplan/${Y}/version`)).body.version, v1, '메모 변경 시 version 갱신');
  assert.deepEqual((await call('maria', 'GET', `/api/bizplan/${Y}`)).body.notes.map((n) => n.month), [7]);

  // 0408 액션 플랜 · 메뉴판
  { const acts = Array.from({ length: 12 }, (_, i) => (i === 3 ? [{ m: 'D01', n: 'Apartar CQ1291 al llegar' }, { m: 'K01' }] : []));
    const pa = await call('oscar', 'PUT', `/api/bizplan/customers/${rowO}`, { mode: 'exist', customer_id: cA, level: 'Oro', discount: 50, pay_days: 45, items: [{ code: 'bpq0001l', qty: months(10) }], extra: months(5000), actions: acts });
    assert.equal(pa.code, 200); assert.deepEqual(pa.body.customer.actions[3].map(({ m, n }) => ({ m, n })), [{ m: 'D01', n: 'Apartar CQ1291 al llegar' }, { m: 'K01', n: '' }]); assert.ok(pa.body.customer.actions[3][0].by_name, '액션 작성자');
    const keep = await call('oscar', 'PUT', `/api/bizplan/customers/${rowO}`, { mode: 'exist', customer_id: cA, level: 'Oro', discount: 50, pay_days: 45, items: [{ code: 'bpq0001l', qty: months(10) }], extra: months(5000) });
    assert.equal(keep.body.customer.actions[3].length, 2, 'actions 를 안 보내면 그대로 유지');
    assert.equal((await call('maria', 'PUT', `/api/bizplan/customers/${rowO}`, { mode: 'none', actions: acts })).code, 403, '남의 고객 액션 수정 불가');
    assert.equal((await call('oscar', 'PUT', `/api/bizplan/${Y}/action_menu`, { items: [{ id: 'X1', t: 'kit', es: 'x' }] })).code, 403, '메뉴 추가는 디렉터만');
    const pm = await call('dir', 'PUT', `/api/bizplan/${Y}/action_menu`, { items: [{ id: 'X1', t: 'kit', es: 'Lanzar amortiguador CTR', ko: 'CTR 쇼바 런칭', res: 'Proveedor CTR' }] });
    assert.equal(pm.code, 200);
    const gO = await call('oscar', 'GET', `/api/bizplan/${Y}`);
    assert.deepEqual(gO.body.plan.action_menu.map((x) => x.id), ['X1'], '직원도 메뉴를 받음');
    assert.equal(gO.body.customers.find((c) => c.id === rowO).actions[3][0].m, 'D01');
    assert.equal((await call('socio', 'PUT', `/api/bizplan/${Y}/action_menu`, { items: [] })).code, 403);
    // 1222b: 영업사원 메뉴 추가 · 본인 메뉴만, 남이 안 썼을 때만 수정·삭제
    const add = await call('maria', 'POST', `/api/bizplan/${Y}/action_menu/items`, { t: 'new', es: 'Visita a talleres de Apodaca', ko: '아포다카 정비소 방문', res: 'Maria' });
    assert.equal(add.code, 200); const mid = add.body.id; assert.match(mid, /^NX\d\d$/);
    assert.equal(add.body.action_menu.find((x) => x.id === mid).by_name.length > 0, true, '작성자 이름 저장');
    assert.equal((await call('socio', 'POST', `/api/bizplan/${Y}/action_menu/items`, { t: 'new', es: 'x' })).code, 403, 'socio는 추가 불가');
    assert.equal((await call('maria', 'PUT', `/api/bizplan/${Y}/action_menu/items/${mid}`, { es: 'Visita a talleres de Apodaca y Escobedo' })).code, 200, '아무도 안 쓰면 본인 수정 가능');
    assert.equal((await call('oscar', 'PUT', `/api/bizplan/${Y}/action_menu/items/${mid}`, { es: 'robo' })).code, 403, '남의 메뉴 수정 불가');
    assert.equal((await call('maria', 'PUT', `/api/bizplan/${Y}/action_menu/items/D01`, { es: 'x', t: 'def' })).code, 403, '기본 메뉴는 디렉터만');
    const use = Array.from({ length: 12 }, (_, i) => (i === 5 ? [{ m: mid }] : []));
    assert.equal((await call('oscar', 'PUT', `/api/bizplan/customers/${rowO}`, { mode: 'exist', customer_id: cA, level: 'Oro', discount: 50, pay_days: 45, items: [{ code: 'bpq0001l', qty: months(10) }], extra: months(5000), actions: use })).code, 200);
    const busy = await call('maria', 'PUT', `/api/bizplan/${Y}/action_menu/items/${mid}`, { es: 'cambio' });
    assert.equal(busy.code, 409); assert.equal(busy.body.error, 'menu_in_use', 'Oscar가 쓰는 중이면 수정 불가');
    assert.equal((await call('maria', 'DELETE', `/api/bizplan/${Y}/action_menu/items/${mid}`)).code, 409, '쓰는 중이면 삭제 불가');
    assert.equal((await call('dir', 'PUT', `/api/bizplan/${Y}/action_menu/items/${mid}`, { es: 'Visita a talleres (director)' })).code, 200, '디렉터는 가능');
    const dsx = await call('dir', 'DELETE', `/api/bizplan/${Y}/action_menu/items/D05`);
    assert.equal(dsx.code, 200); assert.deepEqual(dsx.body.action_menu.find((x) => x.id === 'D05'), { id: 'D05', del: true });
    const keepBy = await call('dir', 'PUT', `/api/bizplan/${Y}/action_menu`, { items: dsx.body.action_menu });
    assert.equal(keepBy.body.action_menu.find((x) => x.id === mid).by > 0, true, '디렉터 전체 저장 때 작성자 유지'); }

  // 1222c 회의 메모: 본인만 쓰고 모두 읽음 · 계획 version 은 그대로
  { const v0 = (await call('dir', 'GET', `/api/bizplan/${Y}/version`)).body.version;
    const m1 = await call('oscar', 'PUT', `/api/bizplan/${Y}/memos/me`, { body: 'Reunión: CQ1291 recompra abril\r\nMBS 70→30' });
    assert.equal(m1.code, 200); assert.equal(m1.body.memo.body, 'Reunión: CQ1291 recompra abril\nMBS 70→30');
    assert.equal((await call('socio', 'PUT', `/api/bizplan/${Y}/memos/me`, { body: 'nota del socio' })).code, 200, 'socio도 자기 메모는 씀');
    const all = await call('maria', 'GET', `/api/bizplan/${Y}/memos`);
    assert.equal(all.code, 200); assert.equal(all.body.memos.length, 2, '모두의 메모를 읽음');
    assert.ok(all.body.memos.some((m) => m.body.startsWith('Reunión') && m.name));
    assert.equal((await call('oscar', 'PUT', `/api/bizplan/${Y}/memos/me`, { body: 'x'.repeat(20001) })).code, 413);
    assert.equal((await call('dir', 'GET', `/api/bizplan/${Y}/version`)).body.version, v0, '메모 저장은 계획 version 을 바꾸지 않음');
    // 1222f ✨ 요약: AI 호출을 가짜로 바꿔 검증(존재하지 않는 plan_id·menu 는 버림)
    const AI = await import('../src/bizplanMemoAi.js');
    let seenPrompt = '';
    AI.setBizplanAiCaller(async (p) => { seenPrompt = p; return { ok: true, model: 'fake', text: '```json\n' + JSON.stringify({ resumen: ['MBS baja recompra'], decisiones: ['Comprar CL0477'], pendientes: [], acciones: [{ plan_id: rowO, mes: 4, menu: 'D01', nota: 'Apartar CQ1291', por_que: 'MBS 70→30' }, { plan_id: 999999, mes: 4, menu: 'D01' }, { plan_id: rowO, mes: 4, menu: 'ZZZ' }, { plan_id: rowO, mes: 13, menu: 'D02' }], ko: { resumen: ['MBS 재구매 감소'] } }) + '\n```' }; });
    const menu = [{ id: 'D01', t: 'def', es: 'Apartar stock' }, { id: 'D02', t: 'def', es: 'Visita' }];
    assert.equal((await call('socio', 'POST', `/api/bizplan/${Y}/memos/summary`, { menu })).code, 403, 'socio는 요약 실행 불가');
    const sm = await call('oscar', 'POST', `/api/bizplan/${Y}/memos/summary`, { menu });
    assert.equal(sm.code, 200); assert.ok(seenPrompt.includes('Reunión: CQ1291') && seenPrompt.includes('D01 [def]'));
    assert.deepEqual(sm.body.summary.acciones, [{ plan_id: rowO, mes: 4, menu: 'D01', nota: 'Apartar CQ1291', por_que: 'MBS 70→30', nota_ko: '', por_que_ko: '' }], '잘못된 제안은 버림');
    assert.deepEqual(sm.body.summary.ko.resumen, ['MBS 재구매 감소']);
    const last = await call('maria', 'GET', `/api/bizplan/${Y}/memos/summary`);
    assert.equal(last.body.summary.id, sm.body.summary.id, '모두가 최신 요약을 봄');
    // 1222i 번역
    AI.setBizplanAiCaller(async (p) => (p.includes('arreglo JSON') ? { ok: true, text: '[{"i":0,"nota_ko":"CQ1291 확보","por_que_ko":"MBS 70→30"}]' } : { ok: true, text: '회의: CQ1291 4월 재구매\nMBS 70→30' }));
    const om = (await call('oscar', 'GET', `/api/bizplan/${Y}/memos`)).body.memos.find((m) => m.body.startsWith('Reunión'));
    const trm = await call('maria', 'POST', `/api/bizplan/${Y}/memos/${om.user_id}/translate`);
    assert.equal(trm.code, 200); assert.equal(trm.body.ko, '회의: CQ1291 4월 재구매\nMBS 70→30', '남의 메모도 번역해 읽기');
    const tra = await call('maria', 'POST', `/api/bizplan/${Y}/memos/summary/${sm.body.summary.id}/translate`);
    assert.equal(tra.code, 200); assert.equal(tra.body.summary.acciones[0].nota_ko, 'CQ1291 확보', '액션 제안 번역 저장');
    assert.equal((await call('maria', 'GET', `/api/bizplan/${Y}/memos/summary`)).body.summary.acciones[0].nota_ko, 'CQ1291 확보');
    AI.setBizplanAiCaller(async () => ({ ok: true, text: 'no json' }));
    assert.equal((await call('dir', 'POST', `/api/bizplan/${Y}/memos/summary`, { menu })).code, 502);
    // 1228 날짜별 회의: 메모 · 받아쓰기(분리) · 그날 요약(사실→대안→액션→펜딩) · 확인 체크
    const D = `${Y - 1}-12-28`;
    assert.equal((await call('oscar', 'PUT', `/api/bizplan/${Y}/days/2026-13-40/memo`, { body: 'x' })).code, 400);
    assert.equal((await call('oscar', 'PUT', `/api/bizplan/${Y}/days/${D}/memo`, { body: 'MONCIVAIIS bajó CQ1291: 100→60' })).code, 200);
    assert.equal((await call('dir', 'PUT', `/api/bizplan/${Y}/days/${D}/transcript`, { body: '[10:02] proponen kit Versa para recuperar' })).code, 200);
    const dd = await call('maria', 'GET', `/api/bizplan/${Y}/days/${D}`);
    assert.equal(dd.code, 200); assert.equal(dd.body.memos.length, 1); assert.equal(dd.body.transcripts.length, 1, '받아쓰기는 메모와 따로');
    assert.ok(dd.body.expected.some((x) => x.user_id === oscar));
    let dp = '';
    AI.setBizplanAiCaller(async (p) => { dp = p; return { ok: true, model: 'fake', text: JSON.stringify({ hechos: [{ texto: 'MONCIVAIIS bajó CQ1291', vendedor: 'Oscar', cliente: 'MONCIVAIIS', producto: 'CQ1291', texto_ko: 'CQ1291 감소' }], alternativas: [{ texto: 'Kit Versa' }], acciones: [{ que: 'Ofrecer kit', quien: 'Oscar', cuando: '5 ene', plan_id: rowO, mes: 1, menu: 'D01' }, { que: 'Revisar precio', quien: 'Dir', cuando: 'hoy', plan_id: 999, mes: 1, menu: 'D01' }], pendientes: [{ texto: 'Confirmar stock', responsable: 'Maria' }] }) }; });
    const ds = await call('oscar', 'POST', `/api/bizplan/${Y}/days/${D}/summary`, { menu });
    assert.equal(ds.code, 200); assert.ok(dp.includes('MONCIVAIIS bajó') && dp.includes('kit Versa') && dp.includes('HECHOS'));
    assert.equal(ds.body.summary.hechos[0].producto, 'CQ1291'); assert.equal(ds.body.summary.acciones[0].plan_id, rowO);
    assert.equal(ds.body.summary.acciones[1].plan_id, null, '없는 plan_id 는 일반 액션으로'); assert.equal(ds.body.summary.pendientes[0].responsable, 'Maria');
    const rv = await call('maria', 'POST', `/api/bizplan/${Y}/days/${D}/summary/${ds.body.summary.id}/review`, {});
    assert.equal(rv.body.summary.reviews.length, 1);
    assert.equal((await call('maria', 'POST', `/api/bizplan/${Y}/days/${D}/summary/${ds.body.summary.id}/review`, { ok: false })).body.summary.reviews.length, 0);
    const dl = await call('dir', 'GET', `/api/bizplan/${Y}/days`);
    assert.ok(dl.body.days.some((x) => x.day === D && x.memos === 1 && x.transcripts === 1 && x.summary_at));
    await pool.query(`DELETE FROM bizplan_day_summaries WHERE year=$1`, [Y]); await pool.query(`DELETE FROM bizplan_day_memos WHERE year=$1`, [Y]); await pool.query(`DELETE FROM bizplan_day_transcripts WHERE year=$1`, [Y]);
    AI.setBizplanAiCaller(null);
    await pool.query(`DELETE FROM bizplan_memo_summaries WHERE year=$1`, [Y]);
    await pool.query(`DELETE FROM bizplan_memo_revs WHERE year=$1`, [Y]); await pool.query(`DELETE FROM bizplan_memos WHERE year=$1`, [Y]); }

  // 삭제
  assert.equal((await call('oscar', 'DELETE', `/api/bizplan/customers/${rowO}`)).code, 200);
  await app.close();
});
