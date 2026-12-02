// node test/nomina.test.mjs — CONTPAQi Lista de raya SEM 47/2026 재현
import assert from 'node:assert/strict';
import { calcNomina, isrPeriod, sbcFor, roundNet } from '../src/nomina.js';
const P = { net_round: 0 };
const S = [
  // code, SD, sbc_override, seguro, credito, expected
  ['002', 822.36, null, 0, 0, { inv: 37.75, ces: 67.95, enf: 52.06, imss: 157.76, isr: 794.78, perc: 5756.52, p: [105.71, 453.82, 312.57, 120.81, 172.70, 68.30, 872.10, 302.02, 60.40, 1596.33] }],
  ['005', 592.10, null, 15, 665.17, { inv: 27.18, ces: 48.93, enf: 34.72, imss: 110.83, isr: 450.49, perc: 4144.70, p: [76.11, 326.75, 264.37, 86.98, 124.34, 49.17, null, 217.45, 43.49, 1188.66] }],
  ['006', 789.47, null, 0, 0, { inv: 36.24, ces: 65.24, enf: 49.59, imss: 151.07, isr: 745.60, perc: 5526.29, p: [101.48, 435.67, 305.69, 115.98, 165.79, 65.56, null, 289.94, 57.99, 1538.10] }],
  ['007', 1002.89, null, 15, 1583.67, { inv: 46.04, ces: 82.87, enf: 65.65, imss: 194.56, isr: 1064.70, perc: 7020.23, p: [128.91, 553.44, 350.37, 147.33, 210.61, 83.29, null, 368.32, 73.66, 1915.93] }],
  ['004', 722.6743, 759.37, 15, 2216.47, { inv: 33.22, ces: 59.80, enf: 44.63, imss: 137.65, isr: 645.73, perc: 5058.72, p: [93.02, 399.36, 291.91, 106.31, 151.76, 60.10, null, 265.78, 53.16, 1421.40] }],
];
for (const [code, sd, ov, seg, cred, e] of S) {
  const r = calcNomina({ sd, hire_date: '2026-03-01', period_start: '2026-11-19', period_end: '2026-11-25', sbc_override: ov, cot_days: 7, period_days: 7,
    sueldo: Math.round(sd * 6 * 100) / 100, septimo: Math.round((Math.round(sd * 7 * 100) / 100 - Math.round(sd * 6 * 100) / 100) * 100) / 100,
    infonavit_seguro: seg, infonavit_credito: cred, params: P });
  assert.equal(r.perc.total, e.perc, code + ' perc');
  assert.equal(r.ded.imss_inv, e.inv, code + ' inv'); assert.equal(r.ded.imss_ces, e.ces, code + ' ces'); assert.equal(r.ded.imss_enf, e.enf, code + ' enf');
  assert.equal(r.ded.imss, e.imss, code + ' imss'); assert.equal(r.ded.isr, e.isr, code + ' isr'); assert.equal(r.ded.subsidio_causado, 0);
  const pk = ['inv', 'ces', 'enf', 'sar', 'isn', 'riesgo', 'imss', 'infonavit', 'guarderia', 'total'];
  pk.forEach((k, i) => { if (e.p[i] != null) assert.equal(r.patron[k], e.p[i], code + ' patron ' + k); });
  console.log('ok', code, 'SBC', r.sbc, 'net', r.net);
}
// 반올림(0.20)
assert.deepEqual(roundNet(4803.98, 0.2), { net: 4804, ajuste: -0.02, saldo: -0.02 });
assert.deepEqual(roundNet(2903.21, 0.2, 0.05), { net: 2903.2, ajuste: 0.01, saldo: 0.06 });
assert.deepEqual(roundNet(2046.64, 0.2, 0.06), { net: 2046.6, ajuste: 0.04, saldo: 0.1 });   // 2046.70 정확히 절반 → 내림
assert.deepEqual(roundNet(2043.87, 0.2, 0.06), { net: 2044, ajuste: -0.13, saldo: -0.07 });
// 저임금: 고용보조금
const low = calcNomina({ sd: 315.04, hire_date: '2026-01-05', period_start: '2026-11-19', period_end: '2026-11-25', cot_days: 7, sueldo: 1890.24, septimo: 315.04, params: P });
assert.ok(low.ded.subsidio_causado > 120 && low.ded.isr < low.ded.isr_antes, 'subsidio');
assert.equal(low.sbc, sbcFor(315.04, '2026-01-05', '2026-11-25', P));
// 상한 25 UMA
assert.equal(sbcFor(5000, '2020-01-01', '2026-11-25', P), 2932.75);
assert.equal(isrPeriod(0), 0);
console.log('nomina ok');
