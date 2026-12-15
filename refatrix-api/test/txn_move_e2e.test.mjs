// 0383 거래 구분(이체·환전·SAT·차입·재분류) E2E — 실제 PostgreSQL(전체 마이그레이션 적용 DB) + 라우트 inject
//   실행: TEST_PG_URL=postgres://... node --test test/txn_move_e2e.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { planTransfer, planSat, sanitizeGeneralMeta, matchTransferCandidates } from '../src/txnMove.js';

const PG = process.env.TEST_PG_URL || '';
if (PG) process.env.DATABASE_URL = PG;
process.env.JWT_SECRET = process.env.JWT_SECRET || 'x';
delete process.env.BANXICO_TOKEN;

after(async () => { if (!PG) return; const { pool } = await import('../src/db.js'); await pool.end().catch(() => {}); setTimeout(() => process.exit(process.exitCode || 0), 300); });

test('M0 순수 규칙', () => {
  const mxnA = { id: 1, currency: 'MXN' }, mxnB = { id: 2, currency: 'MXN' }, usd = { id: 3, currency: 'USD' };
  let p = planTransfer({ fromAcc: mxnA, toAcc: mxnB, amountFrom: 100, erpRate: 18 });
  assert.deepEqual([p.fx, p.outRow.amount_mxn, p.inRow.amount, p.inRow.direction], [false, 100, 100, 'in']);
  p = planTransfer({ fromAcc: usd, toAcc: mxnA, amountFrom: 1000, amountTo: 18000, erpRate: 18.2 });
  assert.deepEqual([p.fx, p.outRow.fx_rate, p.outRow.amount_mxn, p.inRow.amount_mxn, p.meta.diff_mxn], [true, 18, 18000, 18000, -200]);
  p = planTransfer({ fromAcc: mxnA, toAcc: usd, amountFrom: 18100, amountTo: 1000, erpRate: 18 });
  assert.deepEqual([p.inRow.fx_rate, p.inRow.amount_mxn, p.meta.diff_mxn], [18.1, 18100, -100]);
  assert.equal(planTransfer({ fromAcc: usd, toAcc: mxnA, amountFrom: 10, erpRate: 18 }).error, 'amount_to_required');
  assert.equal(planTransfer({ fromAcc: mxnA, toAcc: mxnA, amountFrom: 10 }).error, 'same_account');
  const s = planSat([{ tax_type: 'iva', amount: 100 }, { tax_type: 'recargos', amount: 5.5 }], 105.5);
  assert.deepEqual(s.rows.map((r) => [r.cat, r.pl]), [['2050', false], ['7030', true]]);
  assert.equal(planSat([{ tax_type: 'iva', amount: 100 }], 99).error, 'total_mismatch');
  assert.equal(planSat([{ tax_type: 'x', amount: 1 }]).error, 'bad_tax_type');
  assert.equal(sanitizeGeneralMeta('6011', { imss: 10, rcv: 5 }, 16).error, 'split_mismatch');
  assert.deepEqual(sanitizeGeneralMeta('6011', { period: '2026-11', imss: 10, rcv: 5, infonavit: 1 }, 16).meta, { period: '2026-11', imss: 10, rcv: 5, infonavit: 1 });
  assert.deepEqual(sanitizeGeneralMeta('6010', { week: 50 }, 1).meta, { week: 50 });
  assert.equal(sanitizeGeneralMeta('6010', { week: 60 }, 1).error, 'bad_week');
  assert.equal(sanitizeGeneralMeta('6031', { iva: 20 }, 10).error, 'bad_iva');
  assert.equal(sanitizeGeneralMeta('6130', { week: 1 }, 1).meta, null);
  const pairs = matchTransferCandidates([
    { id: 1, direction: 'out', account_id: 1, currency: 'MXN', amount: 500, txn_date: '2026-11-03' },
    { id: 2, direction: 'in', account_id: 2, currency: 'MXN', amount: 500, txn_date: '2026-11-04' },
    { id: 3, direction: 'in', account_id: 2, currency: 'MXN', amount: 500, txn_date: '2026-11-03' },
    { id: 4, direction: 'in', account_id: 1, currency: 'MXN', amount: 500, txn_date: '2026-11-03' },   // 같은 계좌 → 제외
  ]);
  assert.deepEqual(pairs.map((x) => [x.o.id, x.i.id]), [[1, 3]]);
  assert.equal(matchTransferCandidates([{ id: 1, direction: 'out', account_id: 1, currency: 'MXN', amount: 5, txn_date: '2026-11-03' },
    { id: 3, direction: 'in', account_id: 2, currency: 'MXN', amount: 5, txn_date: '2026-11-03' }], new Set(['1|3'])).length, 0);
});

test('M1 API — 이체·환전·SAT·차입·일반 추가정보·묶음 승인/삭제·재분류', { skip: !PG }, async () => {
  const { buildApp } = await import('../src/server.js');
  const { pool } = await import('../src/db.js');
  const app = buildApp(); await app.ready();
  const q = (sql, a) => pool.query(sql, a);
  const mkUser = async (login, role) => Number((await q(`INSERT INTO users (name, role, pin_hash, login_id) VALUES ($1,$2,'x',$1) RETURNING id`, [login, role])).rows[0].id);
  const dir = await mkUser('mvt_dir', 'director');
  const tre = await mkUser('mvt_tre', 'treasury');
  const tok = { dir: app.jwt.sign({ sub: dir, role: 'director' }), tre: app.jwt.sign({ sub: tre, role: 'treasury' }) };
  const api = async (who, method, url, payload) => {
    const r = await app.inject({ method, url, payload, headers: { authorization: 'Bearer ' + tok[who] } });
    return { st: r.statusCode, b: r.json() };
  };
  const ok = async (...a) => { const r = await api(...a); assert.ok(r.st < 300, `${a[2]} ${r.st} ${JSON.stringify(r.b)}`); return r.b; };
  const acc = async (name, cur) => Number((await q(`INSERT INTO accounts (name, type, currency) VALUES ($1,'bank',$2) RETURNING id`, [name, cur])).rows[0].id);
  const bbva = await acc('MVT BBVA MXN', 'MXN'), shin = await acc('MVT Shinhan MXN', 'MXN'), usd = await acc('MVT Shinhan USD', 'USD');
  for (const a of [bbva, shin, usd]) await q(`INSERT INTO user_account_access (user_id, account_id, can_operate, can_detail) VALUES ($1,$2,true,true)`, [tre, a]);
  await q(`INSERT INTO user_page_access (user_id, page_key, device_req, access) VALUES ($1,'transactions','anywhere','edit') ON CONFLICT DO NOTHING`, [tre]);
  await q(`INSERT INTO fx_rates (rate_date, base, quote, rate, source) VALUES ('2026-12-10','USD','MXN',18.2,'open.er-api.com') ON CONFLICT (rate_date, base, quote) DO UPDATE SET rate=18.2`);
  const rows = async (ids) => (await q(`SELECT * FROM transactions WHERE id = ANY($1::bigint[]) ORDER BY id`, [ids])).rows;

  // 거래일 환율 + 출처 (11일 값 없음 → 10일)
  const fr = await ok('dir', 'GET', '/api/fx/rate?date=2026-12-11');
  assert.deepEqual([fr.rate, fr.date, fr.official], [18.2, '2026-12-10', false]);

  // ① 이체 MXN→MXN (디렉터) — 2행·9010·분석 제외·같은 묶음·즉시 반영
  const t1 = await ok('dir', 'POST', '/api/transactions/transfer', { from_account_id: shin, to_account_id: bbva, txn_date: '2026-12-11', amount_from: 100000 });
  assert.equal(t1.fx, false); assert.equal(t1.approved, true);
  let r = await rows(t1.ids);
  assert.deepEqual(r.map((x) => [Number(x.account_id), x.direction, Number(x.amount), x.category_code, x.move_type, x.report_excluded, x.approved]),
    [[shin, 'out', 100000, '9010', 'transfer', true, true], [bbva, 'in', 100000, '9010', 'transfer', true, true]]);
  assert.equal(Number(r[0].move_group_id), Number(r[1].move_group_id));

  // ② 환전 USD→MXN — 두 행 MXN 동일(은행 실제), USD 행 환율 = 은행 환율, ERP 대비 차이 참고값
  const t2 = await ok('dir', 'POST', '/api/transactions/transfer', { from_account_id: usd, to_account_id: shin, txn_date: '2026-12-11', amount_from: 1000, amount_to: 18000 });
  assert.deepEqual([t2.fx, t2.bank_rate, t2.erp_rate, t2.diff_mxn], [true, 18, 18.2, -200]);
  r = await rows(t2.ids);
  assert.deepEqual(r.map((x) => [x.currency, Number(x.amount), Number(x.fx_rate), Number(x.amount_mxn)]), [['USD', 1000, 18, 18000], ['MXN', 18000, 1, 18000]]);
  assert.equal((await api('dir', 'POST', '/api/transactions/transfer', { from_account_id: usd, to_account_id: shin, txn_date: '2026-12-11', amount_from: 10 })).b.error, 'amount_to_required');

  // ③ 재무담당 이체 → 둘 다 미승인 → 한쪽 승인하면 둘 다 승인
  const t3 = await ok('tre', 'POST', '/api/transactions/transfer', { from_account_id: bbva, to_account_id: shin, txn_date: '2026-12-11', amount_from: 500 });
  assert.equal(t3.approved, false);
  await ok('dir', 'POST', `/api/transactions/${t3.ids[1]}/approve`);
  assert.deepEqual((await rows(t3.ids)).map((x) => x.approved), [true, true]);
  // ④ 묶음 직접 수정 불가 · 삭제는 함께
  assert.equal((await api('dir', 'PATCH', `/api/transactions/${t3.ids[0]}`, { amount: 1 })).b.error, 'move_reenter');
  assert.equal((await api('tre', 'POST', `/api/transactions/${t3.ids[0]}/edit-request`, { payload: { amount: 1 } })).b.error, 'move_reenter');
  await ok('dir', 'DELETE', `/api/transactions/${t3.ids[0]}`);
  assert.ok((await rows(t3.ids)).every((x) => x.deleted_at));
  // 미승인 반려도 함께
  const t3b = await ok('tre', 'POST', '/api/transactions/transfer', { from_account_id: bbva, to_account_id: shin, txn_date: '2026-12-11', amount_from: 70 });
  await ok('dir', 'POST', `/api/transactions/${t3b.ids[0]}/reject`);
  assert.ok((await rows(t3b.ids)).every((x) => x.deleted_at));

  // ⑤ SAT — 세목별 행 · IVA/원천/ISR예정 분석 제외 · 가산세만 손익(7030)
  assert.equal((await api('dir', 'POST', '/api/transactions/sat', { account_id: bbva, txn_date: '2026-12-17', lines: [{ tax_type: 'iva', amount: 10 }], total: 11 })).b.error, 'total_mismatch');
  assert.equal((await api('dir', 'POST', '/api/transactions/sat', { account_id: usd, txn_date: '2026-12-17', lines: [{ tax_type: 'iva', amount: 10 }] })).b.error, 'sat_mxn_only');
  const s = await ok('dir', 'POST', '/api/transactions/sat', { account_id: bbva, txn_date: '2026-12-17', period: '2026-11', total: 10294.02,
    lines: [{ tax_type: 'iva', amount: 5314.66 }, { tax_type: 'isr_ret_sal', amount: 1277.81 }, { tax_type: 'ret_hon', amount: 510 }, { tax_type: 'isr_prov', amount: 3042.02 }, { tax_type: 'recargos', amount: 149.53 }] });
  assert.deepEqual([s.ids.length, s.total, s.pl_amount, s.non_pl_amount], [5, 10294.02, 149.53, 10144.49]);
  r = await rows(s.ids);
  assert.deepEqual(r.map((x) => [x.category_code, x.report_excluded, x.move_meta.tax_type]),
    [['2050', true, 'iva'], ['2050', true, 'isr_ret_sal'], ['2050', true, 'ret_hon'], ['2050', true, 'isr_prov'], ['7030', false, 'recargos']]);
  assert.match(r[0].memo, /SAT IVA 납부 .*2026-11/);

  // ⑥ 차입·상환
  assert.equal((await api('dir', 'POST', '/api/transactions/loan', { loan_kind: 'borrow', account_id: usd, txn_date: '2026-12-11', amount: 10 })).b.error, 'counterparty_required');
  const l1 = await ok('dir', 'POST', '/api/transactions/loan', { loan_kind: 'borrow', counterparty: 'Kukhan Jang', account_id: usd, txn_date: '2026-12-11', amount: 3850 });
  assert.deepEqual([l1.direction, l1.category_code, l1.fx_rate, l1.amount_mxn, l1.approved], ['in', '2010', 18.2, 70070, true]);
  const l2 = await ok('tre', 'POST', '/api/transactions/loan', { loan_kind: 'lend', counterparty: 'Recimty Tech', account_id: bbva, txn_date: '2026-12-11', amount: 1000 });
  assert.deepEqual([l2.direction, l2.category_code, l2.approved], ['out', '1310', false]);
  assert.equal((await api('dir', 'PATCH', `/api/transactions/${l2.id}`, { amount: 5 })).b.error, 'move_reenter');

  // ⑦ 일반 — 예약 계정 차단 · 추가정보 저장 · USD 실제 환율 비우면 거래일 ERP 환율
  assert.equal((await api('dir', 'POST', '/api/transactions', { account_id: bbva, txn_date: '2026-12-11', direction: 'out', amount: 1, category_code: '9010', status: 'actual' })).b.error, 'use_move_form');
  assert.equal((await api('dir', 'POST', '/api/transactions', { account_id: bbva, txn_date: '2026-12-11', direction: 'out', amount: 16, category_code: '6011', status: 'actual', move_meta: { imss: 10 } })).b.error, 'split_mismatch');
  const g1 = await ok('dir', 'POST', '/api/transactions', { account_id: bbva, txn_date: '2026-12-12', direction: 'out', amount: 2704.6, category_code: '6010', status: 'actual', move_meta: { week: 50 } });
  assert.deepEqual((await rows([g1.id]))[0].move_meta, { week: 50 });
  const g2 = await ok('dir', 'POST', '/api/transactions', { account_id: usd, txn_date: '2026-12-11', direction: 'out', amount: 100, currency: 'USD', fx_rate: null, category_code: '6130', status: 'actual' });
  assert.equal(g2.fx_rate, 18.2);

  // ⑧ 목록 — 구분·상대 계좌·필터
  const lst = await ok('dir', 'GET', `/api/transactions?account_id=${bbva}&limit=50`);
  const tin = lst.items.find((x) => Number(x.id) === t1.ids[1]);
  assert.deepEqual([tin.move_type, tin.move_other_account, tin.move_group_id > 0], ['transfer', 'MVT Shinhan MXN', true]);
  const satOnly = await ok('dir', 'GET', '/api/transactions?move_type=sat&limit=50');
  assert.ok(satOnly.items.length === 5 && satOnly.items.every((x) => x.move_type === 'sat'));

  // ⑨ 재분류 — 기존 수입·지출 쌍 → 후보 → 묶기 → 되돌리기
  const o = await ok('dir', 'POST', '/api/transactions', { account_id: shin, txn_date: '2026-11-03', direction: 'out', amount: 250000, category_code: '6130', status: 'actual' });
  const i = await ok('dir', 'POST', '/api/transactions', { account_id: bbva, txn_date: '2026-11-04', direction: 'in', amount: 250000, category_code: '4020', status: 'actual' });
  assert.equal((await api('tre', 'GET', '/api/transactions/transfer-candidates?from=2026-10-01')).b.error, 'director_only');
  const cand = await ok('dir', 'GET', '/api/transactions/transfer-candidates?from=2026-10-01');
  const pr = cand.items.find((x) => x.out.id === Number(o.id));
  assert.ok(pr && pr.in.id === Number(i.id) && pr.gap_days === 1, JSON.stringify(cand.items));
  const lk = await ok('dir', 'POST', '/api/transactions/link-transfer', { out_id: o.id, in_id: i.id });
  r = await rows([o.id, i.id]);
  assert.deepEqual(r.map((x) => [x.category_code, x.move_type, x.report_excluded, x.move_meta.prev_category]), [['9010', 'transfer', true, '6130'], ['9010', 'transfer', true, '4020']]);
  assert.equal((await ok('dir', 'GET', '/api/transactions/transfer-candidates?from=2026-10-01')).items.some((x) => x.out.id === Number(o.id)), false);
  // 등록 때 만든 이체는 되돌리기 불가, 재분류 묶음은 가능
  assert.equal((await api('dir', 'POST', '/api/transactions/unlink-transfer', { group_id: Number((await rows([t1.ids[0]]))[0].move_group_id) })).b.error, 'not_linked_group');
  await ok('dir', 'POST', '/api/transactions/unlink-transfer', { group_id: lk.group_id });
  r = await rows([o.id, i.id]);
  assert.deepEqual(r.map((x) => [x.category_code, x.move_type, x.move_group_id, x.report_excluded]), [['6130', 'general', null, false], ['4020', 'general', null, false]]);
  // 환전 직접 묶기(통화 다름) — USD 행 MXN 을 은행 실제 MXN 으로
  const uo = await ok('dir', 'POST', '/api/transactions', { account_id: usd, txn_date: '2026-10-29', direction: 'out', amount: 2500, currency: 'USD', fx_rate: 18.5, category_code: '6130', status: 'actual' });
  const mi = await ok('dir', 'POST', '/api/transactions', { account_id: shin, txn_date: '2026-10-29', direction: 'in', amount: 45450.3, category_code: '4020', status: 'actual' });
  const lk2 = await ok('dir', 'POST', '/api/transactions/link-transfer', { out_id: uo.id, in_id: mi.id });
  assert.equal(lk2.fx, true);
  r = await rows([uo.id]);
  assert.deepEqual([Number(r[0].amount_mxn), Number(r[0].fx_rate), Number(r[0].move_meta.prev_amount_mxn)], [45450.3, 18.18012, 46250]);
  await ok('dir', 'POST', '/api/transactions/unlink-transfer', { group_id: lk2.group_id });
  r = await rows([uo.id]);
  assert.deepEqual([Number(r[0].amount_mxn), Number(r[0].fx_rate)], [46250, 18.5]);
  // 「아님」
  await ok('dir', 'POST', '/api/transactions/transfer-dismiss', { out_id: o.id, in_id: i.id });
  assert.equal((await ok('dir', 'GET', '/api/transactions/transfer-candidates?from=2026-10-01')).items.some((x) => x.out.id === Number(o.id)), false);

  // ⑩ 계좌 잔액 — 이체는 잔액만 움직임(BBVA: +100000 SAT −10294.02 급여 −2704.60 재분류 +250000 대여 미승인 0)
  const accs = await ok('dir', 'GET', '/api/accounts');
  const bb = (accs.items || accs).find((a) => Number(a.id) === bbva);
  assert.ok(bb, 'account listed');
  await app.close();
});
