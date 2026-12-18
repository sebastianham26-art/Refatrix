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
// 12개월 표 — from(YYYY-MM)부터 12개월(예: 2026-04 ~ 2027-03) · rows: 항목(+아기날도) × 12개월, 지급 기록 반영
export function addMonths(ymStr, k) { const i = mIdx(ymStr) + k; return ym(Math.floor(i / 12), (i % 12) + 1); }
export function windowTable(from, items, payments, set, fx) {
  const months = Array.from({ length: 12 }, (_, i) => addMonths(from, i));
  // 0400 같은 달 여러 건 — pays(목록) · paid(합계: amount·amount_mxn · 건수)
  const paysOf = (key, period) => payments.filter((p) => p.key === key && p.period === period);
  const sumPaid = (list) => (list.length ? { amount: r2(list.reduce((s, p) => s + n(p.amount), 0)), amount_mxn: r2(list.reduce((s, p) => s + n(p.amount_mxn), 0)), count: list.length } : null);
  const rows = items.filter((i) => !i.deleted_at).map((it) => {
    const rate = toMxnRate(it.currency, fx);
    const cells = months.map((p) => {
      const due = dueIn(it, p);
      const pays = paysOf('i' + it.id, p);
      return { period: p, due, amount: due ? r2(it.amount) : 0, mxn: due ? r2(n(it.amount) * rate) : 0, pays, paid: sumPaid(pays) };
    });
    return { key: 'i' + it.id, item: it, kind: it.kind, label: it.label, currency: it.currency, cells };
  });
  // 아기날도 — 창 안에 드는 12월마다
  const ags = [];
  for (const y of [...new Set(months.map((p) => Number(p.slice(0, 4))))]) {
    const ag = aguinaldoFor(y, items, set);
    if (ag && months.includes(ag.period)) ags.push(ag);
  }
  if (ags.length) {
    const cur = ags[0].currency, rate = toMxnRate(cur, fx);
    rows.push({ key: 'agui', kind: 'aguinaldo', label: ags.map((a) => `아기날도 ${a.period.slice(0, 4)} (${a.factor}일 · 재직 ${a.days}일)`).join(' · '), currency: cur, agui: ags[ags.length - 1], aguis: ags,
      cells: months.map((p) => { const a = ags.find((x) => x.period === p); const pays = paysOf('agui', p); return { period: p, due: !!a, amount: a ? a.amount : 0, mxn: a ? r2(a.amount * rate) : 0, pays, paid: sumPaid(pays) }; }) });
  }
  for (const r of rows) {
    r.total = r2(r.cells.reduce((s, c) => s + c.amount, 0));
    r.total_mxn = r2(r.cells.reduce((s, c) => s + c.mxn, 0));
    r.paid_total = r2(r.cells.reduce((s, c) => s + (c.paid ? n(c.paid.amount) : 0), 0));
    r.paid_mxn = r2(r.cells.reduce((s, c) => s + (c.paid ? n(c.paid.amount_mxn) : 0), 0));
  }
  const monthTot = months.map((p, i) => ({ period: p,
    plan_mxn: r2(rows.reduce((s, r) => s + r.cells[i].mxn, 0)),
    paid_mxn: r2(rows.reduce((s, r) => s + (r.cells[i].paid ? n(r.cells[i].paid.amount_mxn) : 0), 0)) }));
  const byCur = {};
  for (const r of rows) for (const c of r.cells) if (c.due) byCur[r.currency] = r2((byCur[r.currency] || 0) + c.amount);
  return { from, to: months[11], months, rows, month_totals: monthTot, plan_mxn: r2(monthTot.reduce((s, m) => s + m.plan_mxn, 0)),
    paid_mxn: r2(monthTot.reduce((s, m) => s + m.paid_mxn, 0)), by_currency: byCur, aguinaldo: ags.length ? ags[ags.length - 1] : null };
}
// 기존 호출 호환 — 1~12월
export function yearTable(year, items, payments, set, fx) { return { year, ...windowTable(`${year}-01`, items, payments, set, fx) }; }
// 기본 창 시작 — 입사월(또는 첫 항목 시작월)부터 12개월 단위로, 오늘이 든 창
export function defaultFrom(set, items, today) {
  const base = (set.start_date && set.start_date.slice(0, 7)) || items.map((i) => i.start_month).sort()[0] || today.slice(0, 7);
  const diff = mIdx(today.slice(0, 7)) - mIdx(base);
  return diff <= 0 ? base : addMonths(base, Math.floor(diff / 12) * 12);
}
