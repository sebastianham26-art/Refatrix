// 0392 아기날도 — CONTPAQi 「Lista de Raya Aguinaldo 2026」(Periodo extraordinario 11/12/2026) 6명과 같은지
import test from 'node:test';
import assert from 'node:assert/strict';
const A = await import('../src/aguinaldo.js');

// [번호, 일급 SD, 입사일, CONTPAQi 아기날도, CONTPAQi ISR Art174]
const CASES = [
  ['002', 822.36, '2026-04-13', 8888.25, 1146.81],
  ['004', 723.68, '2026-05-18', 6780.78, 696.65],
  ['005', 592.10, '2026-07-27', 3844.59, 69.48],
  ['006', 789.47, '2026-09-28', 3082.18, 0],
  ['007', 1062.87, '2026-11-18', 1921.90, 0],
  ['008', 889.72, '2026-11-30', 1170.04, 0],
];

test('CONTPAQi 2026 아기날도 6명 — 금액·ISR Art174', () => {
  for (const [no, sd, hire, ag, isr] of CASES) {
    const r = A.calcAguinaldo({ sd, year: 2026, pay_date: '2026-12-11', hire_date: hire });
    assert.equal(r.perc.aguinaldo, ag, no + ' aguinaldo');
    assert.equal(r.ded.isr, isr, no + ' isr');
    assert.equal(r.agui.exento, Math.min(ag, 3519.30), no + ' exento');
    assert.equal(r.ded.imss, 0);
  }
});

test('재직일 · 반올림 잔액 · 수동', () => {
  assert.equal(A.aguinaldoDays(2026, '2026-07-27'), 158);
  assert.equal(A.aguinaldoDays(2026, '2020-01-05'), 365);
  assert.equal(A.aguinaldoDays(2026, '2026-03-01', '2026-03-31'), 31);
  assert.equal(A.aguinaldoDays(2026, '2027-01-02'), 0);
  // #005: 3844.59 − 69.48 = 3775.11 → 0.20 단위 반올림(잔액 −0.11 이면 3775.00, CONTPAQi 와 같음)
  const r = A.calcAguinaldo({ sd: 592.10, year: 2026, pay_date: '2026-12-11', hire_date: '2026-07-27', ajuste_prev: -0.11 });
  assert.equal(r.net, 3775.00); assert.equal(r.ded.ajuste_neto, 0.11);
  const m = A.calcAguinaldo({ sd: 592.10, year: 2026, pay_date: '2026-12-11', hire_date: '2026-07-27', isr_manual: 70, other_earn: 100, other_ded: 50, days_override: 100 });
  assert.equal(m.ded.isr, 70); assert.equal(m.agui.days, 100); assert.equal(m.perc.total, m.perc.aguinaldo + 100);
});

// CONTPAQi #005 Aguinaldo XML(Serie 2026 Folio 1)과 같은 Complemento
test('아기날도 CFDI — CONTPAQi #005 수령증과 같은 코드', async () => {
  const N = await import('../src/cfdiNomina.js');
  const nm = A.calcAguinaldo({ sd: 592.10, year: 2026, pay_date: '2026-12-11', hire_date: '2026-07-27', ajuste_prev: -0.11 });
  const line = { id: 5, employee_id: 5, staff_no: '005', name: 'X', rfc: 'XAXX010101AB1', curp: 'XAXX010101HNLXXX01', nss: '12345678901', cp_fiscal: '64610',
    hire_date: '2026-07-27', daily_rate: 592.10, net: nm.net, nomina: nm };
  const p = N.nominaParts(line);
  assert.deepEqual(p.earnings, [{ earningTypeCode: '002', code: '024', concept: 'Aguinaldo', taxedAmount: 325.29, exemptAmount: 3519.30 }]);
  assert.deepEqual(p.deductions.map((d) => [d.deductionTypeCode, d.code, d.amount]), [['002', '043', 69.48], ['004', '099', 0.11]]);
  assert.equal(p.totals.net, 3775.00); assert.equal(p.daysPaid, 1);
  const run = { status: 'confirmed', period_start: '2026-12-11', period_end: '2026-12-11', pay_date: '2026-12-11', kind: 'aguinaldo' };
  const set = { issuer_id: 'iss', employer_reg: 'D511423310', zip: '66603', serie: 'N', state: 'NLE', job_risk: '2' };
  const inv = N.buildNomina({ line, run, set, parts: p, folio: 9, date: '2026-12-11T10:00:00' });
  assert.equal(inv.complement.payroll.payrollTypeCode, 'E');
  assert.equal(inv.recipient.employeeData.satPaymentPeriodicityId, '99');
  assert.equal(inv.recipient.employeeData.seniority, 'P19W');
  assert.equal(inv.complement.payroll.initialPaymentDate, '2026-12-11');
  assert.deepEqual(N.nominaChecks({ line, run, set, parts: p, env: 'live' }).errors, []);
});
