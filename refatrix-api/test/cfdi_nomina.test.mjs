// 0386 주급 CFDI(Recibo de nómina) — 금액 → Complemento Nómina 1.2 (DB 없이)
//   CONTPAQi 49주 #008 수령증: Sueldo 5,338.32 · Séptimo 889.72 · IMSS 171.50 · ISR 895.49 · Seguro de vivienda 15 · Préstamo Infonavit 757.57 · Ajuste +0.12
import test from 'node:test';
import assert from 'node:assert/strict';
const N = await import('../src/cfdiNomina.js');

const line = {
  id: 1, employee_id: 8, staff_no: '008', name: 'David Mauricio Casas Rodriguez', rfc: 'card930603533', curp: 'CARD930603HNLSDV07', nss: '47109357724',
  cp_fiscal: '84269', fiscal_name: 'DAVID MAURICIO CASAS RODRIGUEZ', hire_date: '2026-11-30', dept: 'Ninguno', position: 'GERENTE ADMINISTRATIVO',
  daily_rate: 889.72, net: 4388.60, ot_hours: 0,
  nomina: { sd: 889.72, sbc: 933.60, cot_days: 7,
    perc: { sueldo: 5338.32, septimo: 889.72, horas_extra: 0, prima_vac: 0, otras: 0, apoyos: 0, apoyos_det: [], total: 6228.04 },
    ded: { imss: 171.50, isr: 895.49, subsidio_causado: 0, infonavit_seguro: 15, infonavit_credito: 757.57, otras: 0, ajuste_neto: -0.12 } },
};
const run = { status: 'confirmed', period_start: '2026-12-03', period_end: '2026-12-09', pay_date: '2026-12-11' };
const set = { issuer_id: 'iss', employer_reg: 'D511423310', zip: '66603', serie: 'N', state: 'NLE', job_risk: '2' };

test('CONTPAQi 49주 #008 과 같은 수령증', () => {
  const p = N.nominaParts(line);
  assert.equal(p.totals.net, 4388.60);
  assert.equal(p.totals.perc, 6228.04);
  assert.equal(p.daysPaid, 7);
  assert.deepEqual(p.earnings.map((e) => [e.earningTypeCode, e.code, e.taxedAmount]), [['001', '001', 5338.32], ['001', '003', 889.72]]);
  assert.deepEqual(p.deductions.map((d) => [d.deductionTypeCode, d.code, d.amount]), [['001', '052', 171.5], ['002', '045', 895.49], ['004', '014', 15], ['009', '016', 757.57]]);
  assert.deepEqual(p.other.map((o) => [o.otherPaymentTypeCode, o.amount]), [['002', 0], ['999', 0.12]]);
  const ck = N.nominaChecks({ line, run, set, parts: p, env: 'live' });
  assert.deepEqual(ck.errors, []);
  const inv = N.buildNomina({ line, run, set, parts: p, folio: 7, date: '2026-12-11T10:00:00' });
  assert.equal(inv.typeCode, 'N'); assert.equal(inv.number, '7'); assert.equal(inv.recipient.tin, 'CARD930603533');
  assert.equal(inv.recipient.employeeData.seniority, 'P1W'); assert.equal(inv.recipient.employeeData.satPaymentPeriodicityId, '02');
  assert.equal(inv.complement.payroll.paymentDate, '2026-12-11'); assert.equal(inv.recipient.employeeData.baseSalaryForContributions, 933.6);
  assert.equal(inv.recipient.employeeData.integratedDailySalary, 889.72);   // CONTPAQi: SDI 칸 = 일급
  assert.equal(inv.recipient.employeeData.satPayrollStateId, 'NLE');
});

// CONTPAQi 49주 #007 XML: ClaveEntFed YUC(CONTPAQi 값) · SBC 1115.29 / SDI 1062.87 · Infonavit 009 · Ajuste +0.10 → 5,271.40
test('CONTPAQi 49주 #007 — 근무 주 직원별 지정', () => {
  const l7 = { ...line, employee_id: 7, staff_no: '007', hire_date: '2026-11-18', sat_state: 'YUC', daily_rate: 1062.87, net: 5271.40, other_earn_memo: 'Gratificación',
    nomina: { sd: 1062.87, sbc: 1115.29, cot_days: 7,
      perc: { sueldo: 6377.22, septimo: 1062.87, horas_extra: 0, prima_vac: 0, otras: 1036.26, apoyos: 0, apoyos_det: [], total: 8476.35 },
      ded: { imss: 206.79, isr: 1382.94, subsidio_causado: 0, infonavit_seguro: 0, infonavit_credito: 1615.32, otras: 0, ajuste_neto: -0.10 } } };
  const p = N.nominaParts(l7);
  assert.equal(p.totals.perc, 8476.35); assert.equal(p.totals.other, 0.1); assert.equal(p.totals.ded, 3205.05); assert.equal(p.totals.net, 5271.40);
  assert.equal(p.daysPaid, 7);
  const ed = N.buildNomina({ line: l7, run, set, parts: p, folio: 8, date: '2026-12-11T10:00:00' }).recipient.employeeData;
  assert.equal(ed.satPayrollStateId, 'YUC'); assert.equal(ed.seniority, 'P3W');
  assert.equal(ed.baseSalaryForContributions, 1115.29); assert.equal(ed.integratedDailySalary, 1062.87);
});

test('음수 금지 · 0 원 생략 · 점검', () => {
  const l2 = JSON.parse(JSON.stringify(line));
  l2.nomina.perc.otras = -7.04; l2.nomina.perc.total -= 7.04; l2.nomina.ded.infonavit_seguro = 0; l2.nomina.ded.ajuste_neto = 0.05; l2.net = 4388.60 - 7.04 + 15 - 0.12 - 0.05;
  const p = N.nominaParts(l2);
  assert.ok(p.earnings.every((e) => e.taxedAmount >= 0 && e.exemptAmount >= 0));
  assert.ok(p.deductions.some((d) => d.code === '098' && d.amount === 7.04));   // 음수 기타 지급 → 공제
  assert.ok(!p.deductions.some((d) => d.code === '014'));                     // 0 원 생략
  assert.ok(p.deductions.some((d) => d.code === '099' && d.amount === 0.05));  // 반올림 공제
  assert.ok(Math.abs(p.totals.net - Math.round(l2.net * 100) / 100) < 0.006);
  const bad = N.nominaChecks({ line: { ...line, rfc: 'X', curp: '', nss: '1', cp_fiscal: '' }, run: { ...run, status: 'draft' }, set: { ...set, employer_reg: null }, parts: N.nominaParts(line), env: 'test' });
  assert.equal(bad.ok, false);
  assert.ok(bad.errors.length >= 6);
});

test('연장근무 · 프리마 · 영업 지원금', () => {
  const l3 = JSON.parse(JSON.stringify(line));
  Object.assign(l3.nomina.perc, { horas_extra: 300, horas_extra_ex: 150, prima_vac: 500, prima_vac_ex: 500, apoyos_det: [{ key: 'gasolina', label: 'Ayuda gasolina', amount: 690.79, taxable: true }] });
  l3.ot_hours = 5.4;
  const p = N.nominaParts(l3);
  const ot = p.earnings.find((e) => e.earningTypeCode === '019');
  assert.equal(ot.taxedAmount, 150); assert.equal(ot.exemptAmount, 150); assert.equal(ot.overtime[0].extraHours, 5);
  assert.equal(p.earnings.find((e) => e.earningTypeCode === '021').exemptAmount, 500);
  assert.equal(p.earnings.find((e) => e.code === '061').taxedAmount, 690.79);
});

test('자동 발행 시각(몬테레이)', () => {
  assert.deepEqual(N.mtyNow(new Date('2026-12-18T16:30:00Z')), { ymd: '2026-12-18', hm: '10:30', dow: 5 });
  assert.deepEqual(N.nextAutoSlot({ auto: true, dow: 5, time: '10:00' }, new Date('2026-12-16T18:00:00Z')), { date: '2026-12-18', time: '10:00', today: false });
  assert.equal(N.nextAutoSlot({ auto: false, dow: 5, time: '10:00' }), null);
});
