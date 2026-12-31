// sales_analysis_front.test.mjs (2026-12-31) — refatrix-salesanalysis.html jsdom 동작(fetch 목업)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { monthKeys } from '../src/salesTrend.js';
import { ANA_CATS } from '../src/salesAnalysis.js';
const HTML = readFileSync(new URL('../../refatrix-salesanalysis.html', import.meta.url), 'utf8').replace(/<script src="refatrix-nav[^"]+"><\/script>/, '').replace(/<!-- __loginGate -->[\s\S]*?<\/script>/, '');
const p = (code, name, cat, av, apps, x = {}) => ({ code, name, syd: 'S-' + code, cat, off: 0, av, inc: 0, eta: null, pair: -1, apps, ...x });
// 차종 0 Versa · 1 March
const DATA = (margin = true) => ({ today: '2026-12-31', months: monthKeys('2026-12', 36), rebuy_months: 6, quote_months: 12, scope: 'all', margin, cats: ANA_CATS,
  vehicles: [{ name: 'NISSAN Versa', makers: 'NISSAN' }, { name: 'NISSAN March', makers: 'NISSAN' }],
  products: [p('CB1', 'ROTULA', 'rotula', 50, [[0, 2012, 2019], [1, 2011, 2025]]), p('CE2L', 'TERMINAL EXTERIOR L', 'terminal_ext', 30, [[0, 2012, 2019]], { pair: 2 }), p('CE2R', 'TERMINAL EXTERIOR R', 'terminal_ext', 12, [[0, 2012, 2019]], { pair: 1 }),
    p('CR3', 'TERMINAL INTERIOR', 'terminal_int', 0, [[0, 2020, 2025]], { inc: 40, eta: '2027-02-01' }), p('CL4', 'TORNILLO', 'tornillo', 0, [[0, 2012, 2019]]), p('CQ5', 'HORQUILLA', 'horquilla', 9, [[0, 2012, 2019]]),
    p('K0001', 'KIT', 'kit', 5, [[0, 2012, 2019]]), p('CQ6', 'HORQUILLA <b>', 'horquilla', 8, [[0, 2012, 2019]]), p('CB7', 'ROTULA 2', 'rotula', 60, [[0, 2012, 2019]])],
  customers: [{ id: 11, name: 'Uno <i>', rep: 'Ana', off: 0 }, { id: 12, name: 'Dos', rep: '', off: 0 }],
  invoices: [['2026-12-01', 0, 'F1'], ['2025-12-05', 0, 'F0'], ['2026-06-30', 0, 'F2'], ['2026-11-01', 1, 'F3']],
  lines: [[0, 0, 10, 1000, 600], [1, 0, 5, 500, 300], [2, 5, 4, 400, 100], [3, 0, 2, 200, 100]].map((l) => (margin ? l : l.slice(0, 4))),
  lost: [[0, 1, 3, '2026-10-01']], quoted: [[0, 3, 7, '2026-11-01', 0], [0, 7, 2, '2026-12-30', 1]] });
async function open(d = DATA(), status = 200) {
  const dom = new JSDOM(HTML, { runScripts: 'dangerously', url: 'https://erp.refatrix.com/refatrix-salesanalysis.html', beforeParse(w) {
    w.sessionStorage.setItem('refatrix_session', JSON.stringify({ token: 'T', api: 'https://api.x', user: { name: 'S' } }));
    w.fetch = async () => ({ ok: status === 200, status, json: async () => (status === 200 ? d : { error: 'x' }) });
    w.HTMLElement.prototype.scrollIntoView = () => {};
    w.__out = []; w.XLSX = { utils: { aoa_to_sheet: (a) => { w.__out.push(a); return {}; }, book_new: () => ({}), book_append_sheet() {} }, writeFile: (b, n) => w.__out.push(n) };
  } });
  await new Promise((r) => setTimeout(r, 30));
  const w = dom.window, doc = w.document, $ = (s) => doc.querySelector(s);
  return { w, $, all: (s) => [...doc.querySelectorAll(s)], click: (s) => (typeof s === 'string' ? $(s) : s).dispatchEvent(new w.MouseEvent('click', { bubbles: true })),
    set: (s, v) => { const e = $(s); if (e.type === 'checkbox') e.checked = v; else e.value = v; e.dispatchEvent(new w.Event('change', { bubbles: true })); } };
}
const cells = (tr) => [...tr.cells].map((c) => c.textContent.trim());

test('F1 기본 화면 — 고객 × 차종 · 중복 없는 합계 · 전년 비교 · 이름 이스케이프', async () => {
  const o = await open(); const rows = o.all('#pv tr').map(cells);
  assert.deepEqual(rows[0], ['고객', 'NISSAN Versa', 'NISSAN March', '합계', '비교']);
  assert.deepEqual(rows[1], ['Uno <i>', '$1,400', '$1,000', '$1,400', '▲ 180%']);   // 전년 500 → 1400
  assert.deepEqual(rows[3], ['전체 (중복 없음)', '$1,600', '$1,200', '$1,600', '▲ 220%']);
  assert.equal(o.$('#pv i'), null); assert.ok(!o.$('#vw').classList.contains('hidden')); assert.match(o.$('#kpi').textContent, /이익률50\.0%/);
  o.click('#pv td.c'); assert.equal(o.all('#dr tbody tr').length, 2);
});
test('F2 중복 선택 — 같은 항목은 또는, 다른 항목은 그리고 · 연식', async () => {
  const o = await open(); o.click('[data-o="k"].fb');
  o.set('#ls input[value="rotula"]', true); assert.match(o.$('#kpi').textContent, /\$1,200/); assert.ok(o.$('#ls'), '창이 닫히지 않음');
  o.set('#ls input[value="horquilla"]', true); assert.match(o.$('#kpi').textContent, /\$1,600/);
  o.click('[data-o="k"].fb'); o.click('[data-o="c"].fb'); o.set('#ls input[value="1"]', true); assert.match(o.$('#kpi').textContent, /\$200/);
  assert.equal(o.all('#chips .chp').length, 3); o.click('[data-all]'); assert.equal(o.all('#chips .chp').length, 0);
  o.$('#yr').value = '2021'; o.$('#yr').dispatchEvent(new o.w.Event('input', { bubbles: true }));
  assert.match(o.$('#kpi').textContent, /\$1,200/); assert.deepEqual(cells(o.$('#pv tr')), ['고객', 'NISSAN March', '합계', '비교']);
});
test('F3 행 2 · 열 없음 · 수량 · 비교 불가 기간', async () => {
  const o = await open(); o.set('#row', 'k'); o.set('#row2', 'c'); o.set('#col', ''); o.set('#me', 'q');
  assert.deepEqual(cells(o.all('#pv tr')[1]), ['Rótula › Uno <i>', '10', '▲ 100%']);
  o.click('[data-o="m"].fb'); o.click('[data-clr="m"]'); assert.match(o.$('#pv').textContent, /비교 없음/);
});
test('F4 제안 기회 — 이유 · L/R 세트 · 운송중 · 진행 중 견적/키트/재고 없음 제외 · 6개월 기준', async () => {
  const o = await open(); o.click('#tB'); const O = o.w.__sa.OPS.filter((x) => x.c.i === 0), f = (c) => O.find((x) => x.g.code === c);
  assert.equal(f('CE2 L/R').why, '못 판 제품'); assert.equal(f('CE2 L/R').g.av, 12); assert.equal(f('CE2 L/R').gr, 'A');
  assert.equal(f('CR3').why, '견적만'); assert.equal(f('CB7').why, '신규'); assert.equal(f('CB7').alt, true);
  assert.equal(f('CQ5'), undefined, '2026-06-30 = 기준일 당일은 아직 구매 중');
  for (const c of ['CL4', 'CQ6', 'K0001', 'CB1']) assert.equal(f(c), undefined, c);
  assert.equal(o.w.__sa.OPS.some((x) => x.c.i === 1), false, 'Dos 는 신뢰도 낮음 → 기본 숨김');
  o.set('#low', true); assert.ok(o.w.__sa.OPS.some((x) => x.c.i === 1));
  o.set('#stk', false); assert.ok(o.w.__sa.OPS.some((x) => x.g.code === 'CL4'));
  assert.match(o.$('.mx').textContent, /제안/);
  o.click('[data-dir="p"]'); assert.equal(cells(o.all('.op tbody tr')[0])[0], 'CB7Rótula');
  o.click('.op input'); o.click('#xb'); await new Promise((r) => setTimeout(r, 10));
  assert.equal(o.w.__out[0].length, 4, '선택한 1건만'); assert.equal(o.w.__out[1], 'refatrix_sales_opportunities_20261231.xlsx');
});
test('F5 재구매 — 기준일 하루 전이면 재구매', async () => {
  const d = DATA(); d.invoices[2][0] = '2026-06-29'; const o = await open(d); o.click('#tB');
  assert.equal(o.w.__sa.OPS.find((x) => x.g.code === 'CQ5').why, '재구매');
});
test('F6 이익률 권한 없음 · 403 · 교차표 엑셀', async () => {
  const o = await open(DATA(false)); assert.ok(!o.$('#kpi').textContent.includes('이익률')); assert.equal(o.$('#me option[value="gp"]'), null);
  o.click('#xa'); await new Promise((r) => setTimeout(r, 10)); assert.equal(o.w.__out[0].at(-1).at(-2), 1600);
  const x = await open(null, 403); assert.match(x.$('#msg').textContent, /권한/); assert.ok(x.$('#main').classList.contains('hidden'));
});
