// =====================================================================
// 2026-12-14 · 제품 BAW 칸 — 화면 (jsdom)  refatrix-products.html
//   목록 BAW 줄 · 수정 모달 BAW 칸(불러오기 · 저장 본문 · 0385 전 잠금) · 이력 라벨 · 마스터 엑셀 BAW 열
//   실행: node --test test/baw_column_front.test.mjs   (jsdom · xlsx 필요)
// =====================================================================
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { createRequire } from 'node:module';

const here = dirname(fileURLToPath(import.meta.url));
const P_HTML = resolve(here, '..', '..', 'refatrix-products.html');
const Q_HTML = resolve(here, '..', '..', 'refatrix-quote.html');
const require = createRequire(import.meta.url);
let JSDOM = null, XLSX = null;
try { ({ JSDOM } = await import('jsdom')); XLSX = require('xlsx'); } catch { /* 미설치 → skip */ }
const SKIP = !JSDOM || !XLSX || !existsSync(P_HTML) || !existsSync(Q_HTML);
const tick = (ms = 60) => new Promise((r) => setTimeout(r, ms));
const $ = (d, id) => d.getElementById(id);
const FOR_NOTE = '해당 OE번호 부품의 조립품에 해당하는 OE부품입니다';

function xlsxSpy() {
  const written = [];
  const X = Object.assign({}, XLSX, { writeFile: (wb, name) => { written.push({ wb, name }); } });
  return { X, written };
}

async function bootProducts(routes = {}, opts = {}) {
  const calls = []; const confirms = []; const spy = xlsxSpy();
  const dom = new JSDOM(readFileSync(P_HTML, 'utf-8'), {
    runScripts: 'dangerously',
    url: 'https://example.test/refatrix-products.html#tab=' + (opts.tab || 'search'),
    beforeParse(w) {
      w.sessionStorage.setItem('refatrix_session', JSON.stringify({ token: 'T', api: 'https://api.test', user: { name: 'D', role: 'director' } }));
      w.alert = () => {}; w.confirm = (m) => { confirms.push(String(m)); return opts.confirm !== false; };
      w.XLSX = spy.X;
      w.fetch = async (url, o = {}) => {
        const u = String(url); const body = o.body ? JSON.parse(o.body) : null;
        calls.push({ url: u, method: o.method || 'GET', body });
        const json = (d, ok = true, status = 200) => ({ ok, status, json: async () => d });
        for (const [re, fn] of Object.entries(routes)) if (new RegExp(re).test(u)) return json(typeof fn === 'function' ? fn(u, o, body) : fn);
        return json({ items: [], total: 0 });
      };
    },
  });
  const w = dom.window;
  // 바깥에서 SheetJS 를 덮어쓴다(CDN 스크립트는 jsdom 에서 받지 않는다)
  Object.defineProperty(w, 'XLSX', { value: spy.X, writable: true });
  await new Promise((r) => { if (w.document.readyState === 'complete') r(); else w.addEventListener('load', r); });
  await tick(100);
  return { w, d: w.document, calls, confirms, written: spy.written };
}


const LIST = { items: [
  { id: 1, code: 'CQ7001', name: 'ROTULA', scode: '1505033', app: 'KIA Rio 2018', stock_qty: 5, is_active: true, baw: 'BA582 // BA582E',
    xref_hit: { brand: 'BAW', code: 'BA582E', syd: null, source: 'product_baw' } },
  { id: 2, code: 'CQ7002', name: 'TERMINAL', scode: null, app: null, stock_qty: 3, is_active: true, baw: '' },
], total: 2 };

test('제품 화면 — BAW 칸 (jsdom)', { skip: SKIP }, async (t) => {
  await t.test('① 목록 — SYD 칸 아래 BAW 줄 · BAW 로 찾음 표시', async () => {
    const c = await bootProducts({ '/api/products\\?': LIST });
    c.d.getElementById('q').value = 'ba582e'; c.w.doSearch(); await tick(120);
    const line = c.d.querySelector('.prow[data-code="CQ7001"] .bawl');
    assert.ok(line, 'BAW 줄'); assert.equal(line.textContent, 'BAW BA582 · BA582E');
    assert.match(c.d.querySelector('.prow[data-code="CQ7001"] .xrl').getAttribute('title'), /제품 BAW 칸/);
    assert.equal(c.d.querySelector('.prow[data-code="CQ7002"] .bawl'), null, 'BAW 없으면 줄 없음');
  });
  await t.test('② 수정 모달 — BAW 칸 채움 · 저장 본문에 baw · 이력 라벨', async () => {
    const master = { id: 1, code: 'CQ7001', name: 'ROTULA', scode: '1505033', app: 'X', oe: null, baw: 'BA582 // BA582E', baw_ready: true, stock_qty: 5 };
    const c = await bootProducts({ '/api/products/\\d+/master': master,
      '/api/products/changelog': { items: [{ id: 9, code: 'CQ7001', action: 'update', source: 'platform', created_at: '2026-12-14T10:00:00Z',
        changes: { baw: { from: 'BA582', to: 'BA582 // BA582E' }, _pf: { from: null, to: 'CTR Kim' } }, changed_by_name: 'CTR Kim' }] },
      '/api/products/1$': { ok: true, changed: ['baw'] }, '/api/products\\?': LIST }, { tab: 'upload' });
    c.w.openProductEditor(1); await tick(80);
    assert.equal($(c.d, 'pe_baw').value, 'BA582 // BA582E');
    assert.equal($(c.d, 'pe_baw').disabled, false);
    assert.match($(c.d, 'peHist').textContent, /Clave BAW: BA582 → BA582 \/\/ BA582E/);
    $(c.d, 'pe_baw').value = 'BA582 // BA582P';
    $(c.d, 'peSave').dispatchEvent(new c.w.Event('click')); await tick(80);
    const patch = c.calls.find((x) => x.method === 'PATCH');
    assert.equal(patch.body.baw, 'BA582 // BA582P');
    assert.match($(c.d, 'peMsg').textContent, /Clave BAW/);
  });
  await t.test('③ 0385 전 — BAW 칸 잠금', async () => {
    const master = { id: 1, code: 'CQ7001', name: 'ROTULA', scode: '1', app: 'X', baw: '', baw_ready: false, stock_qty: 5 };
    const c = await bootProducts({ '/api/products/\\d+/master': master, '/api/products/changelog': { items: [] }, '/api/products\\?': LIST }, { tab: 'upload' });
    c.w.openProductEditor(1); await tick(80);
    assert.equal($(c.d, 'pe_baw').disabled, true);
  });
  await t.test('④ 마스터 엑셀 — BAW 열(OE 는 그대로 맨 오른쪽)', async () => {
    const c = await bootProducts({ '/api/products/master-export': { items: [{ code: 'CQ7001', name: 'H', scode: 'S', app: 'A', oe: '54500-1', baw: 'BA582 // BA582E' }], price_included: false } });
    await c.w.downloadMaster(); await tick(40);
    const aoa = XLSX.utils.sheet_to_json(c.written[0].wb.Sheets['Plantilla Articulo'], { header: 1 });
    const bi = aoa[0].indexOf('BAW');
    assert.ok(bi > 0, 'BAW 열'); assert.equal(aoa[1][bi], 'BA582 // BA582E');
    assert.equal(aoa[0][aoa[0].length - 1], 'OE');
  });
});
