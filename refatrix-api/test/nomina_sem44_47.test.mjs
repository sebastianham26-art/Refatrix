// node test/nomina_sem44_47.test.mjs — CONTPAQi Lista de raya SEM 44~47/2026 (5명) 전 항목 · 반올림 잔액 이월
import assert from 'node:assert/strict';
import { calcNomina } from '../src/nomina.js';
// [code, hire, SD, infonavit seguro, crédito, saldo before SEM44]
const EMP = { '002': ['2026-04-13', 822.36, 0, 0, 0.08], '004': ['2026-05-18', 723.68, 15, 2216.47, 0.04], '005': ['2026-07-27', 592.10, 15, 665.17, 0.08],
  '006': ['2026-09-28', 789.47, 0, 0, 0.04], '007': ['2026-11-18', 1002.89, 15, 1583.67, 0] };
// 주별 [code, sueldo, séptimo, cot_days, ISR, IMSS, ajuste, NETO, obligaciones]
const W = [
  ['2026-10-29', [['002', 4934.16, 822.36, 7, 794.78, 157.76, -0.02, 4804, 1596.33], ['005', 3543.97, 590.66, 7, 448.34, 110.83, -0.11, 2895.4, 1188.36], ['006', 4736.82, 789.47, 7, 745.6, 151.07, 0.02, 4629.6, 1538.1], ['004', 4342.08, 723.68, 7, 647.23, 137.65, 0.01, 2049.4, 1421.61]]],
  ['2026-11-05', [['002', 4934.16, 822.36, 7, 794.78, 157.76, -0.02, 4804, 1596.33], ['005', 3523, 587.17, 7, 443.12, 110.83, 0.05, 2876, 1187.63], ['006', 4736.82, 789.47, 7, 745.6, 151.07, 0.02, 4629.6, 1538.1], ['004', 4342.08, 723.68, 7, 647.23, 137.65, 0.01, 2049.4, 1421.61]]],
  ['2026-11-12', [['002', 4934.16, 822.36, 7, 794.78, 157.76, -0.02, 4804, 1596.33], ['005', 3548.9, 591.48, 7, 449.57, 110.83, 0.01, 2899.8, 1188.53], ['006', 4731.89, 788.65, 7, 744.37, 151.07, -0.1, 4625.2, 1537.93], ['007', 1002.89, 167.15, 1, 0, 27.8, 0.04, 1142.2, 278.72], ['004', 4339.06, 723.18, 7, 646.48, 137.65, 0.04, 2046.6, 1421.51]]],
  ['2026-11-19', [['002', 4934.16, 822.36, 7, 794.78, 157.76, -0.02, 4804, 1596.33], ['005', 3552.6, 592.1, 7, 450.49, 110.83, 0.01, 2903.2, 1188.66], ['006', 4736.82, 789.47, 7, 745.6, 151.07, 0.02, 4629.6, 1538.1], ['007', 6017.34, 1002.89, 7, 1064.7, 194.56, -0.1, 4162.4, 1915.93], ['004', 4336.05, 722.67, 7, 645.73, 137.65, -0.13, 2044, 1421.4]]],
];
const saldo = Object.fromEntries(Object.entries(EMP).map(([k, v]) => [k, v[4]]));
let cnt = 0;
for (const [ps, rows] of W) {
  const pe = new Date(Date.parse(ps + 'T00:00:00Z') + 6 * 864e5).toISOString().slice(0, 10);
  for (const [code, su, se, cot, isr, imss, aj, net, ob] of rows) {
    const [hire, sd, seg, cred] = EMP[code];
    const r = calcNomina({ sd, hire_date: hire, period_start: ps, period_end: pe, cot_days: cot, sueldo: su, septimo: se,
      infonavit_seguro: cot === 7 ? seg : 0, infonavit_credito: cot === 7 ? cred : 0, ajuste_prev: saldo[code] });
    const got = [r.ded.isr, r.ded.imss, r.ded.ajuste_neto, r.net, r.patron.total];
    assert.deepEqual(got, [isr, imss, aj, net, ob], `${ps} ${code}`);
    saldo[code] = r.ded.ajuste_saldo; cnt++;
  }
}
// 마지막 잔액 = HC 30-11-26 「Saldo del ajuste al neto」
assert.deepEqual(saldo, { '002': 0, '004': -0.03, '005': 0.04, '006': 0, '007': -0.06 });
console.log('SEM44~47 ok', cnt);
