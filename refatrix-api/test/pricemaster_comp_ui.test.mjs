// 2026-12-16 · 가격 마스터 ⑤-3 경쟁사 BAW · GROB 화면 (jsdom)
//   실행: node test/pricemaster_comp_ui.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
const html = readFileSync(new URL('../../refatrix-pricemaster.html', import.meta.url), 'utf8');
const ITEMS = (brand) => ({ brand, list: { id: 12, date: '2026-11-01', file_name: 'lista.xlsx', prev_id: 11, prev_date: '2026-09-01' },
  familias: [{ v: 'HORQUILLAS', n: 1 }, { v: '__none__', n: 1 }], kpi: { codes: 2, linked: 1, avg_price: 155, up: 1, down: 0, new: 1 }, total: 2, offset: 0, limit: 200,
  rows: [
    { code: 'SU042', code_norm: 'SU042', price: 110, familia: 'HORQUILLAS', descripcion: 'HORQUILLA X-TRAIL', prev_price: 100, change: 0.1, is_new: false,
      ctr_codes: ['CQ0728R'], via: ['master'], ctr_list: 1031, ratio: 9.3727 },
    { code: 'SU-050B', code_norm: 'SU050B', price: 200, familia: null, descripcion: null, prev_price: null, change: null, is_new: true, ctr_codes: [], via: [], ctr_list: null, ratio: null },
  ] });
const LISTS = (brand) => ({ brand, items: [{ id: 13, brand, list_date: '2027-01-02', file_name: '일괄 +5%', code_count: 2, prev_list_id: 12, prev_date: '2026-11-01', up: 2, down: 0, same: 0, new: 0, gone: 0, by_name: 'Seb', adj_pct: 5, scheduled: true, note: '일괄 +5% (기준 리스트 2026-11-01)' }, { id: 12, brand, list_date: '2026-11-01', file_name: 'lista.xlsx', code_count: 2, prev_list_id: 11, prev_date: '2026-09-01', up: 1, down: 0, same: 0, new: 1, gone: 1, by_name: 'Seb' },
  { id: 11, brand, list_date: '2026-09-01', file_name: 'old.xlsx', code_count: 2, prev_list_id: null, by_name: 'Seb' }] });
const calls = []; const bodies = []; let saved = null; let sheets = null;
const dom = new JSDOM(html, { runScripts: 'dangerously', url: 'https://erp.refatrix.com/refatrix-pricemaster.html',
  beforeParse(w) {
    w.sessionStorage.setItem('refatrix_session', JSON.stringify({ token: 't', api: 'https://api', user: { name: 'Seb', role: 'director' } }));
    w.fetch = async (url, opt) => { calls.push((opt && opt.method || 'GET') + ' ' + String(url)); if (opt && opt.body) bodies.push(JSON.parse(opt.body)); const u = new URL(url);
      const brand = u.searchParams.get('brand') || 'BAW';
      const body = u.pathname === '/api/price-master/facets' ? { ready: true, today: '2026-12-16', fx: null, origin: [], cat: [], maker: [], material: [], can_edit: true }
        : u.pathname === '/api/price-master/table' ? { fx: null, kpi: { total: 0, fob: 0, list: 0 }, rows: [] }
        : u.pathname === '/api/price-master/comp/adjust' ? { ok: true, id: 20, brand: 'BAW', list_date: '2027-01-02', codes: 2, pct: 5, base_list_id: 12, base_list_date: '2026-11-01', scheduled: true, synced: 0 }
        : u.pathname === '/api/price-master/comp/lists' && opt && opt.method === 'POST' ? { ok: true, id: 13, brand: 'BAW', list_date: '2026-12-16', codes: 2, dup: 0, error_count: 0, linked: 1, prev_list_id: 12, up: 1, down: 0, same: 0, new: 1, gone: 1, is_latest: true }
        : u.pathname === '/api/price-master/comp/lists' ? LISTS(brand)
        : u.pathname === '/api/price-master/comp/items' ? ITEMS(brand)
        : u.pathname === '/api/price-master/comp/items/history' ? { brand, code: 'SU042', history: [{ list_date: '2026-11-01', price: 110, descripcion: 'HORQUILLA X-TRAIL' }, { list_date: '2026-09-01', price: 100 }], ctr: [{ code: 'CQ0728R', name: 'HORQUILLA', list_price: 1031, via: 'master' }] }
        : /\/comp\/lists\/\d+$/.test(u.pathname) ? { ok: true, brand: 'BAW', latest: 11 }
        : {};
      return { ok: true, status: 200, json: async () => body }; };
    w.HTMLCanvasElement.prototype.getContext = () => null;
    w.XLSX = { read: () => ({ SheetNames: Object.keys(sheets), Sheets: Object.fromEntries(Object.keys(sheets).map((k) => [k, { k }])) }),
      utils: { sheet_to_json: (ws) => sheets[ws.k], encode_cell: ({ r, c }) => String.fromCharCode(65 + c) + (r + 1),
        aoa_to_sheet: (a) => { saved = { ...(saved || {}), aoas: [...((saved && saved.aoas) || []), a] }; return {}; }, book_new: () => ({ names: [] }),
        book_append_sheet: (wb, ws, n) => { saved = { ...(saved || {}), sheetNames: [...((saved && saved.sheetNames) || []), n] }; } },
      writeFile: (wb, name) => { saved = JSON.parse(JSON.stringify({ ...(saved || {}), name })); } };
    const orig = w.Node.prototype.appendChild;
    w.Node.prototype.appendChild = function (el) { if (el && el.tagName === 'SCRIPT' && el.src && el.src.includes('xlsx')) { setTimeout(() => el.onload && el.onload(), 0); return el; } return orig.call(this, el); };
  } });
const w = dom.window; const $ = (id) => w.document.getElementById(id);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f) => { for (let i = 0; i < 60 && !f(); i++) await sleep(40); };
let pass = 0; const ok = (n, f) => { f(); pass++; console.log('  ✔', n); };
await until(() => $('tth').querySelector('th'));

ok('빌드 pm-1216adj · 탭 「⑤-3 경쟁사 BAW · GROB」가 ⑤-2 바로 뒤', () => {
  assert.match(w.document.title, /pm-1216adj/);
  const tabs = [...w.document.querySelectorAll('.tab')].map((t) => t.textContent);
  assert.equal(tabs[tabs.indexOf('⑤-2 SYD 가격표') + 1], '⑤-3 경쟁사 BAW · GROB');
  assert.equal($('compDate').value, '2026-12-16'); assert.equal($('compDate').max, '2026-12-16');
});
w.document.querySelector('.tab[data-t="comp"]').click();
await until(() => $('cpTb').querySelector('tr td'));
ok('탭 열면 BAW 리스트 목록 + 최신 가격표 조회', () => {
  assert.ok(!$('t-comp').classList.contains('hidden'));
  assert.ok(calls.some((u) => /GET .*\/comp\/lists\?brand=BAW$/.test(u)), calls.join('\n'));
  assert.ok(calls.some((u) => /\/comp\/items\?brand=BAW&list_id=12&sort=code&dir=asc&offset=0&limit=200/.test(u)), calls.join('\n'));
  assert.equal($('cpList').options[0].textContent, '2027-01-02 (예정) · 일괄 +5% · 2개'); assert.equal($('cpList').options[1].textContent, '2026-11-01 (현재) · 2개');
  assert.equal($('cpList').value, '12', '기본 = 지금 유효한 리스트');
  const lr = [...$('cb').querySelectorAll('tr')]; assert.equal(lr.length, 3); assert.equal(lr[2].children[8].textContent, '(첫 리스트)');
  assert.equal(lr[0].children[0].textContent, '2027-01-02 예정 일괄 +5%');
});
ok('가격표: 9열 · 연결 경로 · 변동 · 신규 · CTR ÷ BAW · KPI · Familia', () => {
  const tr = [...$('cpTb').querySelectorAll('tr')]; assert.equal(tr[0].children.length, 9);
  const c = (r, i) => tr[r].children[i].textContent;
  assert.equal(c(0, 0), 'SU042'); assert.equal(c(0, 3), '110.00'); assert.equal(c(0, 5), '+10.0%'); assert.ok(tr[0].children[5].classList.contains('up'));
  assert.equal(c(0, 6), 'CQ0728R 크로스레퍼런스'); assert.equal(c(0, 8), '9.37');
  assert.equal(c(1, 0), 'SU-050B 신규'); assert.equal(c(1, 6), '—');
  assert.deepEqual([...$('cpTh').querySelectorAll('th')].map((t) => t.textContent), ['BAW 코드', '품명', 'Familia', 'BAW List Price', '앞 리스트', '변동', 'CTR 코드', '우리 List', 'CTR ÷ BAW']);
  assert.deepEqual([...$('cpKpis').querySelectorAll('.kpi b')].map((b) => b.textContent), ['2', '1', '$ 155.00', '1', '0', '1']);
  assert.match($('cpInfo').textContent, /BAW · 기준일 2026-11-01 · lista\.xlsx · 비교 대상 2026-09-01/);
  assert.deepEqual([...$('cpFam').options].map((o) => o.textContent), ['전체', 'HORQUILLAS (1)', '(없음) (1)']);
});
$('cpView').value = 'linked'; $('cpView').dispatchEvent(new w.Event('change')); await sleep(60);
ok('보기 → view=linked', () => assert.ok(calls.some((u) => /comp\/items\?brand=BAW.*view=linked/.test(u))));
w.document.querySelector('#cpTh th[data-sk="ratio"]').click(); await sleep(60);
ok('CTR ÷ BAW 제목 정렬 → sort=ratio&dir=asc', () => assert.ok(calls.some((u) => /sort=ratio&dir=asc/.test(u))));
w.document.querySelector('#cpTb .cpHist').click(); await until(() => $('modalRoot').textContent);
ok('코드 누르면 이력 창(BAW 코드 · 리스트별 가격 · 연결 CTR · 경로)', () => {
  assert.ok(calls.some((u) => /comp\/items\/history\?brand=BAW&code=SU042/.test(u)));
  const m = $('modalRoot'); assert.match(m.textContent, /BAW SU042/); assert.match(m.textContent, /2026-11-01110\.00\+10\.0%/); assert.match(m.textContent, /CQ0728RHORQUILLA1,031\.00크로스레퍼런스/);
  m.querySelector('[data-close]').click();
});

// ── 📈 일괄 % (적용일 예약) ──
ok('일괄 % 카드: 처음엔 「만들기」 잠김 · 적용일 최소 = 오늘', () => { assert.equal($('btnAdj').disabled, true); assert.equal($('adjDate').min, '2026-12-16'); });
$('adjBrand').value = 'BAW'; $('adjPct').value = '5'; $('adjDate').value = '2026-12-30'; $('adjDate').dispatchEvent(new w.Event('change')); await sleep(10);
ok('BAW +5% · 2026-12-30 → 안내(예약) · 만들기 켜짐', () => { assert.equal($('btnAdj').disabled, false); assert.match($('adjMsg').textContent, /BAW 전 품목 \+5% · 2026-12-30 부터 \(예약\)/); });
$('adjDir').querySelector('button[data-v="-1"]').click(); await sleep(5);
ok('인하로 바꾸면 −5%', () => assert.match($('adjMsg').textContent, /BAW 전 품목 -5%/));
$('adjDir').querySelector('button[data-v="1"]').click(); await sleep(5);
$('btnAdj').click(); await until(() => $('mPin'));
ok('확인 창: 기준 리스트(그 날짜 이전 최신 = 2026-11-01) · 예약 안내', () => {
  const t = $('modalRoot').textContent; assert.match(t, /BAW 일괄 ▲ 인상 \+5%/); assert.match(t, /기준 리스트 2026-11-01\(2개 코드\)/); assert.match(t, /2026-12-30 부터 가격 비교/); assert.match(t, /2026-12-30 기준일로/);
  assert.equal($('mOk').textContent, '예약 만들기');
});
$('mPin').value = '1234'; $('mOk').click(); await until(() => /만들었습니다/.test($('adjMsg').textContent));
ok('PIN → POST /comp/adjust {brand, pct, effective_date, pin} · 결과 안내', () => {
  const b = bodies.find((x) => x.effective_date); assert.deepEqual(JSON.parse(JSON.stringify(b)), { brand: 'BAW', pct: 5, effective_date: '2026-12-30', note: '', pin: '1234' });
  assert.match($('adjMsg').textContent, /BAW 2027-01-02 \(예정\) · 코드 2개 · 기준 2026-11-01/);
});

// ── 파일 읽기: 여러 시트 중 코드 · 가격 열이 있는 시트 · CODIGO BAW(REFERENCIA 열은 아님) · $ 표기 가격 ──
sheets = { INFO: [['LISTA DE PRECIOS 2026'], ['vigencia', 'enero']],
  'LISTA GENERAL': [['', 'BAW', 'GROB', '', '', ''], ['', 'CODIGO BAW', 'REFERENCIA 1', 'DESCRIPCIÓN', 'LINEA', 'PRECIO'],
    ['', 'SU042', '2509007', 'Horquilla X-Trail', 'HORQUILLAS', '$1,140.50'], ['', 'SU-050B', '', 'Rotula', 'ROTULAS', 250], ['', '', '', '', '', ''], ['', 'SU077', '', '', '', 300]] };
const fake = { name: 'LISTA GENERAL BAW.xlsx', arrayBuffer: async () => new ArrayBuffer(4) };
Object.defineProperty($('fComp'), 'files', { configurable: true, get: () => [fake] });
$('fComp').dispatchEvent(new w.Event('change')); await until(() => /읽음/.test($('compMsg').textContent));
ok('원본 BAW 가격표 읽기: LISTA GENERAL 시트 · CODIGO BAW · PRECIO · LINEA · DESCRIPCIÓN · 빈 줄 건너뜀', () => {
  const m = $('compMsg').textContent;
  assert.match(m, /읽음\(BAW\): 시트 「LISTA GENERAL」 3줄/); assert.match(m, /코드 열 「CODIGO BAW」/); assert.match(m, /가격 열 「PRECIO」/);
  assert.match(m, /품목 열 「LINEA」/); assert.match(m, /품명 열 「DESCRIPCIÓN」/); assert.equal($('btnCompUp').disabled, false);
});
$('btnCompUp').click(); await until(() => /올렸습니다/.test($('compMsg').textContent));
ok('올리기: brand · 기준일 · 가격 숫자로 정리 · 결과 메시지 · 목록 다시 읽음', () => {
  const b = bodies.find((x) => x.rows); assert.equal(b.brand, 'BAW'); assert.equal(b.list_date, '2026-12-16'); assert.equal(b.file_name, 'LISTA GENERAL BAW.xlsx');
  assert.deepEqual(b.rows.map((r) => [r.code, String(r.price), r.familia, r.descripcion]),
    [['SU042', '1140.50', 'HORQUILLAS', 'Horquilla X-Trail'], ['SU-050B', '250', 'ROTULAS', 'Rotula'], ['SU077', '300', '', '']]);
  assert.match($('compMsg').textContent, /올렸습니다\(BAW 2026-12-16\) — 코드 2 · CTR 연결 1개 · 인상 1 · 인하 0 · 신규 1 · 사라짐 1/);
  assert.equal($('fComp').value, '');
});

// 다른 브랜드 파일 — GROB 만 있는 원본에 BAW 를 고르면 일반 CODIGO 열이 없어서 못 찾는다
sheets = { Hoja1: [['CODIGO GROB', 'PRECIO'], ['G4368', 400]] };
$('fComp').dispatchEvent(new w.Event('change')); await until(() => /열을 찾지 못했습니다|읽음/.test($('compMsg').textContent));
ok('BAW 를 고른 채 GROB 파일(CODIGO GROB 만) → 열을 찾지 못함', () => { assert.match($('compMsg').textContent, /열을 찾지 못했습니다/); assert.equal($('btnCompUp').disabled, true); });

// ── 브랜드 바꾸기 ──
const before = calls.length;
$('cpBrand').querySelector('button[data-v="GROB"]').click(); await until(() => calls.slice(before).some((u) => /comp\/items\?brand=GROB/.test(u)));
await sleep(60);
ok('GROB 로 바꾸면 제목 · 열 이름 · 조회 브랜드가 바뀌고 고른 파일 · 필터는 비워짐', () => {
  assert.equal($('cpBrandTtl').textContent, 'GROB'); assert.equal($('cpTplName').textContent, 'GROB');
  assert.ok($('cpBrand').querySelector('button[data-v="GROB"]').classList.contains('on'));
  assert.ok(calls.slice(before).some((u) => /GET .*\/comp\/lists\?brand=GROB$/.test(u)));
  assert.equal($('cpView').value, ''); assert.equal($('compMsg').textContent, '');
  assert.equal($('cpTh').querySelector('th').textContent, 'GROB 코드'); assert.equal([...$('cpTh').querySelectorAll('th')].pop().textContent, 'CTR ÷ GROB');
});
$('fComp').dispatchEvent(new w.Event('change')); await until(() => /읽음/.test($('compMsg').textContent));
ok('이제 같은 GROB 파일은 읽힘(CODIGO GROB)', () => assert.match($('compMsg').textContent, /읽음\(GROB\): 시트 「Hoja1」 1줄/));

// ── 양식 · 엑셀 ──
saved = null; $('dlTplComp').click(); await until(() => saved && saved.name);
ok('GROB 업로드 양식: 파일명 · 첫 시트 「Lista GROB」 헤더 한 줄 · 작성방법 · 예시 머리글은 올라가지 않는 이름', () => {
  assert.equal(saved.name, 'Refatrix_GROB_Plantilla.xlsx'); assert.deepEqual(saved.sheetNames, ['Lista GROB', '작성방법']);
  assert.deepEqual(saved.aoas[0], [['Clave GROB', 'Precio Lista', 'Familia', 'Descripcion']]);
  const g = saved.aoas[1]; assert.ok(g.some((r) => r[0] === '(예) 코드')); assert.ok(g.some((r) => r[0] === 'SU042'));
});
saved = null; $('btnCpXlsx').click(); await until(() => saved && saved.name);
ok('가격표 엑셀: limit=50000 · 파일명 · 10열 머리글', () => {
  assert.ok(calls.some((u) => /comp\/items\?brand=GROB.*limit=50000/.test(u)));
  assert.equal(saved.name, 'Refatrix_GROB_lista_2026-11-01.xlsx');
  assert.deepEqual(saved.aoas[0][0], ['Clave GROB', 'Descripcion', 'Familia', 'Precio Lista GROB (2026-11-01)', 'Precio anterior (2026-09-01)', 'Cambio %', 'Nuevo', 'Clave CTR', 'List Price CTR', 'CTR/GROB']);
  assert.deepEqual(saved.aoas[0][1], ['SU042', 'HORQUILLA X-TRAIL', 'HORQUILLAS', 110, 100, 10, '', 'CQ0728R', 1031, 9.3727]);
});

// ── 삭제(PIN) ──
$('cb').querySelector('[data-cdel="12"]').click(); await until(() => $('mPin'));
ok('삭제 창: 브랜드 · 기준일 · 안내', () => assert.match($('modalRoot').textContent, /GROB 리스트 삭제.*GROB 2026-11-01 · lista\.xlsx · 코드 2개/));
$('mPin').value = '1234'; $('mOk').click(); await until(() => calls.some((u) => /DELETE .*\/comp\/lists\/12$/.test(u)));
await sleep(60);
ok('PIN 과 함께 DELETE · 창 닫힘', () => { assert.equal(bodies[bodies.length - 1].pin, '1234'); assert.equal($('modalRoot').innerHTML, ''); });

// ── ⑤-4 💲 가격 비교 탭(iframe) ──
w.document.querySelector('.tab[data-t="pcmp"]').click(); await sleep(30);
ok('⑤-4 가격 비교 탭: ⑤-3 바로 뒤 · iframe = 같은 화면(embed=1 · 한국어)', () => {
  const tabs = [...w.document.querySelectorAll('.tab')].map((t) => t.textContent);
  assert.equal(tabs[tabs.indexOf('⑤-3 경쟁사 BAW · GROB') + 1], '⑤-4 💲 가격 비교');
  assert.ok(!$('t-pcmp').classList.contains('hidden'));
  assert.equal($('pcmpFrame').getAttribute('src'), 'refatrix-pricecompare.html?embed=1&lang=ko');
});
w.dispatchEvent(new w.MessageEvent('message', { data: { rfxPriceCompareH: 1234 }, origin: w.location.origin })); await sleep(10);
ok('iframe 높이 알림 → 높이 맞춤 · 다른 출처 메시지는 무시', () => {
  assert.equal($('pcmpFrame').style.height, '1242px');
  w.dispatchEvent(new w.MessageEvent('message', { data: { rfxPriceCompareH: 99 }, origin: 'https://evil.example' }));
  assert.equal($('pcmpFrame').style.height, '1242px');
});

console.log(`\n${pass} passed`);
process.exit(0);
