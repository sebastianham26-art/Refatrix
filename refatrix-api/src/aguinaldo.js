// 0392 · 아기날도(Aguinaldo) — 「WEEK AGUINALDO」 특별 급여(Nómina extraordinaria)
//   CONTPAQi 2026 Lista de raya(Aguinaldo, 6명)와 같은 방식 — 6명 전부 일치(test/aguinaldo.test.mjs)
//   · 아기날도 = 아기날도 일수(설정, LFT 87 최소 15일) × 일급 SD × 그 해 재직일 ÷ 365
//       재직일 = max(입사일, 1/1) ~ min(퇴사일, 12/31) (양 끝 포함)
//   · 면세 = 30 UMA (LISR 93-XIV) · 과세 = 아기날도 − 면세
//   · ISR = RLISR 174 (Art174):  과세분 ÷ 365 × 30.4 = 월 환산분
//       세율 = [ISR(월 급여 + 월 환산분) − ISR(월 급여)] ÷ 월 환산분 · 월 급여 = SD × 30.4
//       ISR = 과세분 × 세율
//   · IMSS·Infonavit 공제 없음 · Ajuste al neto(반올림)는 주급과 같은 잔액(saldo)을 이어서
import { isrMonthly, umaOn, sbcFor, normParams, roundNet } from './nomina.js';

const n = (v) => { const x = Number(v); return Number.isFinite(x) ? x : 0; };
const r2 = (v) => Math.round((n(v) + Number.EPSILON) * 100) / 100;
const ms = (d) => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10));
const DAYS_MONTH = 30.4;

// 그 해 재직일(양 끝 포함) — 해 안에 재직이 없으면 0
export function aguinaldoDays(year, hire, leave = null) {
  const y = String(year);
  const from = hire && hire > `${y}-01-01` ? hire : `${y}-01-01`;
  const to = leave && leave < `${y}-12-31` ? leave : `${y}-12-31`;
  if (to < from) return 0;
  return Math.floor((ms(to) - ms(from)) / 86400000) + 1;
}

// ISR Art174 — 세율과 금액(과세분이 없으면 0)
export function isrArt174(gravado, sd) {
  const g = r2(gravado);
  if (!(g > 0)) return { isr: 0, rate: 0, prop: 0, ord: r2(n(sd) * DAYS_MONTH) };
  const prop = g / 365 * DAYS_MONTH;
  const ord = n(sd) * DAYS_MONTH;
  const rate = (isrMonthly(ord + prop) - isrMonthly(ord)) / prop;
  return { isr: r2(g * rate), rate, prop: r2(prop), ord: r2(ord) };
}

// 한 직원
//   in: { sd, year, pay_date, hire_date, leave_date, params, sbc_override, other_earn, other_ded, isr_manual, ajuste_prev, days_override }
//   out: 주급 nomina 와 같은 모양(perc·ded·patron·net) + kind:'aguinaldo' + agui{…}
export function calcAguinaldo(inp) {
  const P = normParams(inp.params);
  const sd = r2(inp.sd);
  const factor = n(P.aguinaldo_days) || 15;
  const days = inp.days_override != null && inp.days_override !== '' ? Math.max(0, Math.min(366, n(inp.days_override))) : aguinaldoDays(inp.year, inp.hire_date, inp.leave_date);
  const amount = r2(factor * sd * days / 365);
  const { uma } = umaOn(P, inp.pay_date);
  const exLimit = r2(30 * uma);
  const exento = r2(Math.min(amount, exLimit));
  const gravado = r2(amount - exento);
  const art = isrArt174(gravado, sd);
  const manual = inp.isr_manual != null && inp.isr_manual !== '';
  const isr = manual ? r2(inp.isr_manual) : art.isr;
  const otras = r2(inp.other_earn);
  const otrasD = r2(inp.other_ded);
  const total = r2(amount + otras);
  const raw = r2(total - isr - otrasD);
  const { net, ajuste, saldo } = roundNet(raw, P.net_round, inp.ajuste_prev);
  const sbc = sbcFor(sd, inp.hire_date, inp.pay_date, P, inp.sbc_override);
  return {
    kind: 'aguinaldo', sd, sbc, cot_days: 0,
    agui: { year: Number(inp.year), days, factor, amount, uma, exento_limit: exLimit, exento, gravado, ord_month: art.ord, prop_month: art.prop,
      rate: Math.round(art.rate * 1e6) / 1e6, isr_auto: art.isr, isr_manual: manual },
    perc: { sueldo: 0, septimo: 0, horas_extra: 0, horas_extra_ex: 0, prima_vac: 0, prima_vac_ex: 0, apoyos: 0, apoyos_det: [], otras,
      aguinaldo: amount, aguinaldo_ex: exento, aguinaldo_grav: gravado, total },
    ded: { imss: 0, imss_inv: 0, imss_ces: 0, imss_enf: 0, isr, isr_antes: isr, subsidio_causado: 0, subsidio_aplicado: 0,
      infonavit_seguro: 0, infonavit_credito: 0, otras: otrasD, ajuste_neto: ajuste, ajuste_prev: r2(inp.ajuste_prev), ajuste_saldo: saldo,
      total: r2(isr + otrasD + ajuste) },
    patron: { inv: 0, ces: 0, enf: 0, sar: 0, isn: 0, riesgo: 0, imss: 0, infonavit: 0, guarderia: 0, total: 0 },
    net,
  };
}
