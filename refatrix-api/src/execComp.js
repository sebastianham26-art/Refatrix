// 0398 · 인사 › 🔒 임원 보수 — 계산(순수 함수)
//   항목마다 통화·주기가 다름: 시작월부터 주기마다 같은 금액. 세금·IMSS 없음(실수령 고정액).
//   아기날도 = 아기날도 일수 × (월 급여 ÷ 30.4) × 그 해 재직일 ÷ 365 — 인사모듈 아기날도와 같은 식, 세금 없음
import { aguinaldoDays } from './aguinaldo.js';

const n = (v) => { const x = Number(v); return Number.isFinite(x) ? x : 0; };
export const r2 = (v) => Math.round((n(v) + Number.EPSILON) * 100) / 100;
export const FREQ_STEP = { monthly: 1, bimonthly: 2, quarterly: 3, semiannual: 6, annual: 12, once: 0 };
export const FREQ_LABEL = { monthly: '매월', bimonthly: '2개월마다', quarterly: '3개월마다', semiannual: '6개월마다', annual: '매년', once: '1회' };
export const KIND_LABEL = { salary: '급여', tuition: '학비', housing: '주택보조', other: '기타', aguinaldo: '아기날도' };
const mIdx = (ym) => Number(ym.slice(0, 4)) * 12 + Number(ym.slice(5, 7)) - 1;
const ym = (y, m) => `${y}-${String(m).padStart(2, '0')}`;

// 그 달에 지급 예정인가
export function dueIn(item, period) {
  const p = mIdx(period), s = mIdx(item.start_month);
  if (p < s) return false;
  if (item.end_month && p > mIdx(item.end_month)) return false;
  const step = FREQ_STEP[item.freq];
  if (!step) return p === s;
  return (p - s) % step === 0;
}
// 1 통화 = ? MXN
export function toMxnRate(cur, fx) {
  if (cur === 'MXN') return 1;
  if (cur === 'USD') return n(fx.usd_mxn);
  if (cur === 'KRW') return n(fx.usd_krw) > 0 ? n(fx.usd_mxn) / n(fx.usd_krw) : 0;
  return 0;
}
// 아기날도 — 그 해 12월에 지급되는 급여 항목 기준(월 환산), 급여 통화
export function aguinaldoFor(year, items, set) {
  const dec = ym(year, 12);
  const sal = items.filter((i) => i.kind === 'salary' && !i.deleted_at && mIdx(i.start_month) <= mIdx(dec) && (!i.end_month || mIdx(i.end_month) >= mIdx(ym(year, 1))));
  if (!sal.length) return null;
  // 같은 통화끼리 월 환산 합(주기 ÷ 개월 수)
  const cur = sal[sal.length - 1].currency;
  const monthly = r2(sal.filter((i) => i.currency === cur).reduce((s, i) => s + n(i.amount) / (FREQ_STEP[i.freq] || 12), 0));
  const daily = Math.floor(monthly / 30.4 * 100) / 100;   // 월 ÷30.4 (인사모듈과 같음, 버림)
  const start = set.start_date || sal.map((i) => i.start_month + '-01').sort()[0];
  const days = aguinaldoDays(year, start, null);
  const factor = n(set.agui_days) || 15;
  return { currency: cur, monthly, daily, days, factor, amount: r2(factor * daily * days / 365), period: dec, pay_date: `${year}-${set.agui_md || '12-17'}` };
}
// 한 해 표 — rows: 항목(+아기날도) × 12개월, 지급 기록 반영
export function yearTable(year, items, payments, set, fx) {
  const months = Array.from({ length: 12 }, (_, i) => ym(year, i + 1));
  const payOf = (key, period) => payments.find((p) => p.key === key && p.period === period) || null;
  const rows = items.filter((i) => !i.deleted_at).map((it) => {
    const rate = toMxnRate(it.currency, fx);
    const cells = months.map((p) => {
      const due = dueIn(it, p);
      const paid = payOf('i' + it.id, p);
      return { period: p, due, amount: due ? r2(it.amount) : 0, mxn: due ? r2(n(it.amount) * rate) : 0, paid };
    });
    return { key: 'i' + it.id, item: it, kind: it.kind, label: it.label, currency: it.currency, cells };
  });
  const ag = aguinaldoFor(year, items, set);
  if (ag) {
    const rate = toMxnRate(ag.currency, fx);
    rows.push({ key: 'agui', kind: 'aguinaldo', label: `아기날도 ${year} (${ag.factor}일 · 재직 ${ag.days}일)`, currency: ag.currency, agui: ag,
      cells: months.map((p) => ({ period: p, due: p === ag.period, amount: p === ag.period ? ag.amount : 0, mxn: p === ag.period ? r2(ag.amount * rate) : 0, paid: payOf('agui', p) })) });
  }
  const monthTot = months.map((p, i) => ({ period: p,
    plan_mxn: r2(rows.reduce((s, r) => s + r.cells[i].mxn, 0)),
    paid_mxn: r2(rows.reduce((s, r) => s + (r.cells[i].paid ? n(r.cells[i].paid.amount_mxn) : 0), 0)) }));
  const byCur = {};
  for (const r of rows) for (const c of r.cells) if (c.due) byCur[r.currency] = r2((byCur[r.currency] || 0) + c.amount);
  return { year, months, rows, month_totals: monthTot, plan_mxn: r2(monthTot.reduce((s, m) => s + m.plan_mxn, 0)),
    paid_mxn: r2(monthTot.reduce((s, m) => s + m.paid_mxn, 0)), by_currency: byCur, aguinaldo: ag };
}
