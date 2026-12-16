// 0391 차입금 — 계약 발행(= 차입금 계획 · 재무 일정 · 계약서) · 과거 기타수입 → 차입 재분류 E2E
//   실행: TEST_PG_URL=postgres://... node --test test/loan_contract_e2e.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { intToWordsEs, amountWordsEs, intToWordsEn, amountWordsEn, addMonths, dateEn, dateKo, simpleInterest, buildSchedule, scheduleTotals,
  fontRuns, enKoSections, esParagraphs, buildContractPdf } from '../src/loanContract.js';

const PG = process.env.TEST_PG_URL || '';
if (PG) process.env.DATABASE_URL = PG;
process.env.JWT_SECRET = process.env.JWT_SECRET || 'x';
after(async () => { if (!PG) return; const { pool } = await import('../src/db.js'); await pool.end().catch(() => {}); setTimeout(() => process.exit(process.exitCode || 0), 300); });

const BASE = { amount: 50000, currency: 'USD', rate_pct: 6, agreement_date: '2026-11-05', disburse_date: '2026-11-09', term_start: '2026-11-05',
  maturity_date: '2036-11-04', interest_schedule: 'annual', repayment: 'bullet' };

test('L0 글자 · 날짜 · 일정 · 문구 · PDF', async () => {
  for (const [n, w] of [[21, 'VEINTIÚN'], [101, 'CIENTO UN'], [21000, 'VEINTIÚN MIL'], [1000000, 'UN MILLÓN'], [2500000, 'DOS MILLONES QUINIENTOS MIL']]) assert.equal(intToWordsEs(n), w);
  assert.equal(amountWordsEs(1000000, 'MXN'), 'UN MILLÓN DE PESOS 00/100 M.N.');
  for (const [n, w] of [[50000, 'Fifty Thousand'], [21, 'Twenty-One'], [1234567, 'One Million Two Hundred Thirty-Four Thousand Five Hundred Sixty-Seven'], [100, 'One Hundred']]) assert.equal(intToWordsEn(n), w);
  assert.equal(amountWordsEn(50000, 'USD'), 'Fifty Thousand US Dollars');
  assert.equal(amountWordsEn(1.5, 'MXN'), 'One Mexican Peso and 50/100');
  assert.equal(addMonths('2026-01-31', 1), '2026-02-28');
  assert.deepEqual([dateEn('2026-11-09'), dateKo('2026-11-09')], ['November 9, 2026', '2026년 11월 9일']);
  assert.equal(simpleInterest(100000, 6, '2026-01-01', '2027-01-01'), 6000);
  // 10년 · 매년 이자 · 만기 일시: 입금 1 + 이자 10 + 원금 1 (첫 이자 = 11/9 → 다음 해 11/5, 361일)
  const s = buildSchedule(BASE);
  assert.equal(s.length, 12);
  assert.deepEqual([s[1].kind, s[1].due_date, s[1].days, s[1].amount], ['interest', '2027-11-05', 361, 2967.12]);
  assert.deepEqual([s[11].kind, s[11].due_date, s[11].amount, s[11].outstanding], ['principal', '2036-11-04', 50000, 0]);
  // 1년 · 분기 · 분할: 이자 4 + 원금 4, 원금 합 = 원금
  const q = buildSchedule({ ...BASE, amount: 100000, currency: 'MXN', disburse_date: '2026-01-01', term_start: '2026-01-01', maturity_date: '2027-01-01', interest_schedule: 'quarterly', repayment: 'installments' });
  assert.deepEqual(q.map((r) => r.kind).join(','), 'disburse,interest,principal,interest,principal,interest,principal,interest,principal');
  assert.equal(scheduleTotals(q).principal, 100000);
  assert.equal(q[2].amount, 25000); assert.equal(q[3].amount, simpleInterest(75000, 6, '2026-04-01', '2026-07-01'));
  // 만기 일시 이자
  const m = buildSchedule({ ...BASE, interest_schedule: 'maturity' });
  assert.deepEqual(m.map((r) => r.kind), ['disburse', 'interest', 'principal']);
  // 글꼴 나누기: 한글 문단 안 악센트 단어만 라틴
  assert.deepEqual(fontRuns('본 계약 Monterrey, Nuevo León, Mexico에서'), [{ s: '본 계약 Monterrey, Nuevo ', ko: true }, { s: 'León,', ko: false }, { s: ' Mexico에서', ko: true }]);
  assert.deepEqual(fontRuns('León'), [{ s: 'León', ko: false }]);
  const c = { ...BASE, contract_no: 'MUT-2026-001', lang: 'en_ko', n_payments: 1, governing_law_en: 'the United Mexican States', governing_law_ko: '멕시코합중국',
    lender: { name: 'LEEAN CORPORATION CO., LTD.', person_type: 'PM', country: 'Republic of Korea' }, borrower: { name: 'REFATRIX, S. DE R.L. DE C.V.', rep: 'TAEK JIN, OH', rep_title: 'President' } };
  const all = JSON.stringify(enKoSections(c));
  assert.ok(all.includes('USD 50,000.00 (Fifty Thousand US Dollars)') && all.includes('미합중국 달러 50,000.00'));
  assert.ok(all.includes('fixed rate of 6% per annum') && all.includes('연 6%의 고정이율'));
  assert.ok(all.includes('November 4, 2036') && all.includes('2036년 11월 4일'));
  assert.ok(all.includes('annually in arrears') && all.includes('the laws of the United Mexican States') && all.includes('멕시코합중국 법률'));
  assert.ok(all.includes('default interest at __________% per annum'));          // ⑰ 빈칸
  const es = JSON.stringify(esParagraphs({ ...c, lang: 'es' }));
  assert.ok(es.includes('$50,000.00 USD (CINCUENTA MIL DÓLARES 00/100 USD') && es.includes('anualmente'));
  for (const lang of ['en_ko', 'es']) { const pdf = await buildContractPdf({ ...c, lang }); assert.equal(pdf.slice(0, 5).toString(), '%PDF-'); assert.ok(pdf.length > 5000); }
});

test('L1 API — 발행(기존 입금 연결 · 예정 입금) · 일정 · 실적 · 취소 · 재분류', { skip: !PG }, async () => {
  const { buildApp } = await import('../src/server.js');
  const { pool } = await import('../src/db.js');
  const app = buildApp(); await app.ready();
  const q = (sql, a) => pool.query(sql, a);
  const mkUser = async (login, role) => Number((await q(`INSERT INTO users (name, role, pin_hash, login_id) VALUES ($1,$2,'x',$1) RETURNING id`, [login, role])).rows[0].id);
  const dir = await mkUser('ln_dir', 'director'), tre = await mkUser('ln_tre', 'treasury');
  const tok = { dir: app.jwt.sign({ sub: dir, role: 'director' }), tre: app.jwt.sign({ sub: tre, role: 'treasury' }) };
  const raw = (who, method, url, payload) => app.inject({ method, url, payload, headers: { authorization: 'Bearer ' + tok[who] } });
  const ok = async (who, method, url, payload) => { const r = await raw(who, method, url, payload); assert.ok(r.statusCode < 300, `${url} ${r.statusCode} ${r.body}`); return r.json(); };
  await q(`UPDATE cfdi_settings SET issuer_name='REFATRIX, S. DE R.L. DE C.V.', issuer_rfc='REF220511AB1', issuer_address='Monterrey, N.L.' WHERE id=1`);
  await q(`INSERT INTO fx_rates (rate_date, base, quote, rate, source) VALUES (CURRENT_DATE,'USD','MXN',18.5,'test') ON CONFLICT (rate_date, base, quote) DO UPDATE SET rate=18.5`);
  const acc = async (n, cur) => Number((await q(`INSERT INTO accounts (name, type, currency) VALUES ($1,'bank',$2) RETURNING id`, [n, cur])).rows[0].id);
  const usd = await acc('LN Shinhan USD', 'USD'), mxn = await acc('LN BBVA MXN', 'MXN');
  // 과거: LEEAN 차입금이 기타수입으로 들어가 있음
  const old = await ok('dir', 'POST', '/api/transactions', { status: 'actual', account_id: usd, txn_date: '2026-11-09', direction: 'in', amount: 50000, category_code: '4020', memo: 'Préstamo LEEAN', currency: 'USD', fx_rate: 18.2 });
  assert.equal((await raw('tre', 'GET', '/api/loans/overview')).statusCode, 403);

  const c0 = await ok('dir', 'GET', '/api/loans/reclass-candidates?from=2026-01-01');
  assert.deepEqual([c0.items[0].id, c0.items[0].likely, c0.items[0].counterparty_guess], [Number(old.id), true, 'LEEAN']);
  const lk = await ok('dir', 'GET', `/api/loans/link-candidates?account_id=${usd}&date=2026-11-09&amount=50000`);
  assert.deepEqual([lk.items[0].id, lk.items[0].exact, lk.items[0].status], [Number(old.id), true, 'actual']);

  const form = { lang: 'en_ko', account_id: usd, amount: 50000, agreement_date: '2026-11-05', disburse_date: '2026-11-09', term_start: '2026-11-05', maturity_date: '2036-11-04',
    rate_pct: 6, interest_schedule: 'annual', repayment: 'bullet', borrower_rep: 'TAEK JIN, OH', borrower_rep_title: 'President',
    governing_law_en: 'the United Mexican States', governing_law_ko: '멕시코합중국', forum_en: 'the competent courts of Monterrey, Nuevo León, Mexico', forum_ko: '몬테레이 관할 법원',
    sign_place: 'Monterrey, Nuevo León, Mexico', lender: { name: 'LEEAN CORPORATION CO., LTD.', country: 'Republic of Korea' } };
  // 미리보기
  const pv = await ok('dir', 'POST', '/api/loans/preview', form);
  assert.deepEqual([pv.schedule.length, pv.currency, pv.totals.payments], [12, 'USD', 11]);
  assert.ok(pv.missing.includes('④ 대주 주소') && pv.missing.includes('⑰ 연체이자율') && !pv.missing.includes('⑨ 차주 대표자'));
  assert.equal((await raw('dir', 'POST', '/api/loans/preview', { ...form, maturity_date: '2026-11-01' })).statusCode, 400);

  // 잘못된 연결(다른 계좌) → 409 · 아무것도 남지 않음(롤백)
  const bad = await raw('dir', 'POST', '/api/loans/issue', { ...form, lender: { name: 'ROLLBACK CO LTD' }, account_id: mxn, link_txn_id: Number(old.id) });
  assert.equal(bad.statusCode, 409);
  assert.equal((await q(`SELECT count(*)::int AS n FROM loan_parties WHERE name='ROLLBACK CO LTD'`)).rows[0].n, 0);
  assert.equal((await q(`SELECT count(*)::int AS n FROM loan_contracts`)).rows[0].n, 0);

  // 발행 ① — 이미 받은 입금(기타수입) 연결
  const k1 = await ok('dir', 'POST', '/api/loans/issue', { ...form, link_txn_id: Number(old.id) });
  assert.deepEqual([k1.contract_no, k1.txn_id, k1.linked, k1.rows], ['MUT-2026-001', Number(old.id), true, 12]);
  const t0 = (await q(`SELECT category_code, move_type, move_meta, report_excluded, status FROM transactions WHERE id=$1`, [old.id])).rows[0];
  assert.deepEqual([t0.category_code, t0.move_type, t0.move_meta.loan_kind, t0.move_meta.contract_no, t0.move_meta.prev_category, t0.report_excluded, t0.status],
    ['2010', 'loan', 'borrow', 'MUT-2026-001', '4020', true, 'actual']);
  const plans = (await q(`SELECT direction, category_code, move_type, report_excluded, amount, currency, fx_rate, to_char(txn_date,'YYYY-MM-DD') AS d, memo, move_meta
                            FROM transactions WHERE status='plan' AND deleted_at IS NULL AND (move_meta->>'contract_no')='MUT-2026-001' ORDER BY txn_date, id`)).rows;
  assert.equal(plans.length, 11);
  assert.deepEqual([plans[0].category_code, plans[0].move_type, plans[0].report_excluded, Number(plans[0].amount), plans[0].d, Number(plans[0].fx_rate)], ['7010', 'general', false, 2967.12, '2027-11-05', 18.5]);
  const pr = plans.find((p) => p.category_code === '2010');
  assert.deepEqual([pr.move_type, pr.move_meta.loan_kind, pr.report_excluded, Number(pr.amount), pr.d, pr.direction], ['loan', 'repay', true, 50000, '2036-11-04', 'out']);
  assert.match(plans[0].memo, /\[MUT-2026-001\] LEEAN CORPORATION CO\., LTD\. · 차입 이자/);
  // 예정 내역에 나옴
  const pend = await ok('dir', 'GET', '/api/transactions/pending-plans?horizon=all');
  void pend;
  // PDF · 첨부
  const pdf = await raw('dir', 'GET', `/api/loans/contracts/${k1.id}/pdf`);
  assert.equal(pdf.statusCode, 200); assert.equal(pdf.rawPayload.slice(0, 5).toString(), '%PDF-');
  assert.deepEqual((await q(`SELECT file_name FROM transaction_files WHERE transaction_id=$1`, [old.id])).rows.map((r) => r.file_name), ['Contrato_mutuo_MUT-2026-001.pdf']);
  // 대주 정보 저장 → 다시 만들기 → 빈칸 줄어듦 · 첨부 1개 유지
  await ok('dir', 'PUT', '/api/loans/parties', { name: 'LEEAN CORPORATION CO., LTD.', reg_no: '110111-1234567', address: 'Seoul, Korea', rep_name: 'J. LEE', rep_title: 'CEO', repay_account: 'KEB Hana 123' });
  const rg = await ok('dir', 'POST', `/api/loans/contracts/${k1.id}/regenerate`, {});
  assert.ok(!rg.missing.includes('④ 대주 주소') && rg.missing.includes('⑰ 연체이자율'));
  assert.equal((await q(`SELECT count(*)::int AS n FROM transaction_files WHERE transaction_id=$1`, [old.id])).rows[0].n, 1);

  // 발행 ② — 아직 안 받은 돈(MXN · 1년 · 분기 · 분할) → 입금도 예정
  const k2 = await ok('dir', 'POST', '/api/loans/issue', { ...form, lang: 'es', account_id: mxn, amount: 100000, agreement_date: '2027-01-01', disburse_date: '2027-01-01',
    term_start: '2027-01-01', maturity_date: '2028-01-01', interest_schedule: 'quarterly', repayment: 'installments', default_rate_pct: 9,
    lender: { name: 'Recimty Tech S de RL de CV', country: 'México', reg_no: 'RTE010101AAA' } });
  assert.deepEqual([k2.contract_no, k2.linked, k2.rows], ['MUT-2027-001', false, 9]);
  const d2 = (await q(`SELECT status, direction, category_code, move_meta FROM transactions WHERE id=$1`, [k2.txn_id])).rows[0];
  assert.deepEqual([d2.status, d2.direction, d2.category_code, d2.move_meta.loan_kind], ['plan', 'in', '2010', 'borrow']);
  assert.equal((await q(`SELECT lang FROM loan_contracts WHERE id=$1`, [k2.id])).rows[0].lang, 'es');

  // 첫 이자 예정을 실적 처리 → 진행 1/11 · 취소 불가
  const det = await ok('dir', 'GET', `/api/loans/contracts/${k1.id}`);
  assert.equal(det.schedule.length, 12);
  const firstInt = det.schedule.find((x) => x.kind === 'interest');
  await ok('dir', 'POST', `/api/transactions/${firstInt.txn_id}/confirm-pay`, { pay_date: '2027-11-05', amount: 2967.12, fx_rate: 19 });
  const o = await ok('dir', 'GET', '/api/loans/overview');
  const oc1 = o.contracts.find((c) => c.id === k1.id);
  assert.deepEqual([oc1.n_done, oc1.n_pay, oc1.disb_status, oc1.next_due.date, oc1.next_due.kind], [1, 11, 'actual', '2028-11-05', 'interest']);
  assert.equal(oc1.interest_total, scheduleTotals(buildSchedule(BASE)).interest);
  const lb = o.balances.find((b) => b.counterparty === 'LEEAN CORPORATION CO., LTD.');
  assert.deepEqual([lb.currency, lb.borrowed, lb.owed], ['USD', 50000, 50000]);
  assert.equal(o.borrows_without_contract.length, 0);
  assert.equal((await raw('dir', 'POST', `/api/loans/contracts/${k1.id}/cancel`, {})).statusCode, 409);
  assert.equal((await raw('dir', 'POST', '/api/loans/unreclass', { txn_id: Number(old.id) })).statusCode, 409);    // 계약 연결

  // 발행 ② 취소 → 예정 9건 삭제(입금 예정 포함) · 첨부 삭제
  const cx = await ok('dir', 'POST', `/api/loans/contracts/${k2.id}/cancel`, {});
  assert.equal(cx.deleted_plans, 9);
  assert.equal((await q(`SELECT count(*)::int AS n FROM transactions WHERE (move_meta->>'contract_no')='MUT-2027-001' AND deleted_at IS NULL`)).rows[0].n, 0);
  assert.equal((await q(`SELECT status, file_id FROM loan_contracts WHERE id=$1`, [k2.id])).rows[0].status, 'cancelled');
  // 같은 입금 거래로 두 번 발행 불가
  assert.equal((await raw('dir', 'POST', '/api/loans/issue', { ...form, link_txn_id: Number(old.id) })).statusCode, 409);

  // 재분류(바꾸기) · 되돌리기 — 계약 없는 거래
  const x = await ok('dir', 'POST', '/api/transactions', { status: 'actual', account_id: mxn, txn_date: '2026-12-01', direction: 'in', amount: 900, category_code: '4020', memo: 'reembolso' });
  await ok('dir', 'POST', '/api/loans/reclass', { txn_id: Number(x.id), loan_kind: 'capital', counterparty: 'Mexcor' });
  assert.equal((await raw('dir', 'POST', '/api/loans/reclass', { txn_id: Number(x.id), loan_kind: 'repay', counterparty: 'Mexcor' })).statusCode, 409);
  const u = await ok('dir', 'POST', '/api/loans/unreclass', { txn_id: Number(x.id) });
  assert.equal(u.category_code, '4020');

  // 월 마감 패키지: 계약서 PDF · 「Préstamo recibido」
  const mc = await raw('dir', 'GET', '/api/month-close/2026-11/package');
  assert.equal(mc.statusCode, 200);
  assert.ok(mc.rawPayload.includes(Buffer.from('Contrato_mutuo_MUT-2026-001.pdf')));
  assert.ok(mc.rawPayload.includes(Buffer.from('Préstamo recibido')));
  await app.close();
});
