// 0369 영업 지원금 — 월 × 7 ÷ 30.4, 재직일 비례, ISR 과세/비과세, SBC 포함
import test from 'node:test';
import assert from 'node:assert/strict';
import { calcNomina, apoyosFor } from '../src/nomina.js';

const ALLOW = { items: [
  { key: 'gasolina', label: 'Ayuda gasolina', monthly: 3000, taxable: true, sbc: false },
  { key: 'mantenimiento', label: 'Mantenimiento vehicular', monthly: 1000, taxable: true, sbc: false },
  { key: 'telefono', label: 'Ayuda teléfono', monthly: 500, taxable: true, sbc: false }], employees: [5] };
const base = { sd: 592.10, hire_date: '2026-07-27', period_start: '2026-11-26', period_end: '2026-12-02', cot_days: 7, period_days: 7, sueldo: 3552.6, septimo: 592.1 };

test('영업 지원금', () => {
  const ap = apoyosFor(ALLOW, 5);
  assert.deepEqual(ap.apoyos.map((a) => a.amount), [690.79, 230.26, 115.13]);
  assert.equal(ap.total, 1036.18);
  assert.equal(apoyosFor(ALLOW, 4).total, 0);                       // 대상 아님
  assert.equal(apoyosFor(ALLOW, 5, 3 / 7).total, 444.07);           // 재직 3일
  const r0 = calcNomina(base), r1 = calcNomina({ ...base, apoyos: ap.apoyos, sbc_extra: ap.sbc_extra });
  assert.equal(r1.perc.total, Math.round((r0.perc.total + 1036.18) * 100) / 100);
  assert.ok(r1.ded.isr > r0.ded.isr);                               // 과세
  assert.equal(r1.ded.imss, r0.ded.imss);                           // SBC 미포함
  const ex = apoyosFor({ ...ALLOW, items: ALLOW.items.map((i) => ({ ...i, taxable: false, sbc: true })) }, 5);
  const r2 = calcNomina({ ...base, apoyos: ex.apoyos, sbc_extra: ex.sbc_extra });
  assert.equal(r2.ded.isr, r0.ded.isr);                             // 비과세
  assert.ok(r2.ded.imss > r0.ded.imss && r2.sbc > r0.sbc);           // SBC 포함
});
