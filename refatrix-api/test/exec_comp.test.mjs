// 0398 임원 보수 계산 — 주기·통화·아기날도(세금 없음)
import test from 'node:test';
import assert from 'node:assert/strict';
const E = await import('../src/execComp.js');
const items = [
  { id: 1, kind: 'salary', label: '급여', currency: 'MXN', amount: 140000, freq: 'monthly', start_month: '2026-04' },
  { id: 2, kind: 'housing', label: '주택', currency: 'MXN', amount: 45000, freq: 'monthly', start_month: '2026-04' },
  { id: 3, kind: 'tuition', label: '학비 A', child_name: 'A', currency: 'USD', amount: 6000, freq: 'semiannual', start_month: '2026-08' },
  { id: 4, kind: 'other', label: '1회', currency: 'KRW', amount: 1000000, freq: 'once', start_month: '2026-05' },
];
const fx = { usd_mxn: 18, usd_krw: 1400 };
test('아기날도 — 세후 14만 · 4/1 입사 · 15일 = 52,045.75', () => {
  const a = E.aguinaldoFor(2026, items, { start_date: '2026-04-01', agui_days: 15, agui_md: '12-17' });
  assert.equal(a.daily, 4605.26); assert.equal(a.days, 275); assert.equal(a.amount, 52045.75); assert.equal(a.pay_date, '2026-12-17');
});
test('한 해 표 — 주기·환산·지급 기록', () => {
  const pays = [{ key: 'i1', period: '2026-04', amount_mxn: 140000 }];
  const t = E.yearTable(2026, items, pays, { start_date: '2026-04-01', agui_days: 15 }, fx);
  const row = (k) => t.rows.find((r) => r.key === k);
  assert.equal(row('i1').cells.filter((c) => c.due).length, 9);
  assert.deepEqual(row('i3').cells.filter((c) => c.due).map((c) => c.period), ['2026-08']);
  assert.equal(row('i3').cells[7].mxn, 108000);
  assert.equal(row('i4').cells[4].mxn, Math.round(1000000 * 18 / 1400 * 100) / 100);
  assert.equal(row('agui').cells[11].amount, 52045.75);
  assert.equal(t.paid_mxn, 140000);
  assert.equal(t.by_currency.MXN, 140000 * 9 + 45000 * 9 + 52045.75);
  const t27 = E.yearTable(2027, items, [], { start_date: '2026-04-01', agui_days: 15 }, fx);
  assert.deepEqual(t27.rows.find((r) => r.key === 'i3').cells.filter((c) => c.due).map((c) => c.period), ['2027-02', '2027-08']);
  assert.equal(t27.aguinaldo.days, 365);
});
test('12개월 창 — 2026-04 ~ 2027-03 · 항목별 합계', () => {
  const t = E.windowTable('2026-04', items, [{ key: 'i1', period: '2026-04', amount: 140000, amount_mxn: 140000 }], { start_date: '2026-04-01', agui_days: 15 }, fx);
  assert.equal(t.to, '2027-03');
  const row = (k) => t.rows.find((r) => r.key === k);
  assert.equal(row('i1').total, 140000 * 12); assert.equal(row('i1').paid_total, 140000);
  assert.equal(row('i3').total, 12000);   // 2026-08, 2027-02
  assert.equal(row('agui').total, 52045.75); assert.equal(row('agui').cells[8].period, '2026-12');
  assert.equal(E.defaultFrom({ start_date: '2026-04-01' }, items, '2026-12-18'), '2026-04');
  assert.equal(E.defaultFrom({ start_date: '2026-04-01' }, items, '2027-05-02'), '2027-04');
  assert.equal(E.defaultFrom({ start_date: '2026-04-01' }, items, '2026-01-02'), '2026-04');
});
