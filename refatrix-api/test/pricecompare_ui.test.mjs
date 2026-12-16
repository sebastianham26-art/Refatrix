// 2026-12-16b · 📱 간편 모드 「Comparar precios」 화면 + 간편 모드 타일 (jsdom)
//   실행: node test/pricecompare_ui.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
const page = readFileSync(new URL('../../refatrix-pricecompare.html', import.meta.url), 'utf8');
const nav = readFileSync(new URL('../../refatrix-nav.js', import.meta.url), 'utf8');
// 화면 스크립트 + nav.js 를 한 번에(외부 파일 로드 대신 인라인)
const html = page.replace(/<script src="refatrix-nav\.js\?v=[^"]+"><\/script>/, () => '<script>' + nav.replace(/<\/script>/g, '<\\/script>') + '</script>');
assert.ok(page.includes('refatrix-nav.js?v=20261216a'), 'nav 토큰');
const IT = (code, prices, extra = {}) => ({ code, name: 'HORQUILLA ' + code, active: true, aplicacion: 'NISSAN X-Trail 2008-2013', syd_codes: '54500-8H310',
  match: { via: 'ctr', brand: 'CTR', code }, prices, competitors: { BAW: { price: prices.BAW, code: 'SU042', codes: ['SU042'], list_date: '2026-11-01' }, GROB: { price: prices.GROB, code: prices.GROB ? '2509007' : null, codes: [], list_date: '2026-10-01' } }, ...extra });
let SEARCH = null; const calls = [];
const TOKEN = 'h.' + Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600 })).toString('base64') + '.s';
const dom = new JSDOM(html, { runScripts: 'dangerously', url: 'https://erp.refatrix.com/refatrix-pricecompare.html', pretendToBeVisual: true,
  beforeParse(w) {
    const sess = { token: TOKEN, api: 'https://api', user: { id: 7, name: 'Vendedor', role: 'sales' } };
    w.sessionStorage.setItem('refatrix_session', JSON.stringify(sess));
    w.localStorage.setItem('rfx_simple:7', '1'); w.localStorage.setItem('rfx_m', 'on');
    w.fetch = async (url) => { calls.push(String(url)); const u = new URL(url);
      const body = u.pathname === '/api/portal/summary' ? { pages: ['quote'], isDirector: false, role: 'sales', name: 'Vendedor' }
        : u.pathname === '/api/price-compare/search' ? SEARCH : {};
      return { ok: true, status: 200, json: async () => body }; };
    w.HTMLElement.prototype.scrollIntoView = () => {};
    w.matchMedia = w.matchMedia || (() => ({ matches: true, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} }));
  } });
const w = dom.window; const $ = (id) => w.document.getElementById(id);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f) => { for (let i = 0; i < 60 && !f(); i++) await sleep(40); };
let pass = 0; const ok = (n, f) => { f(); pass++; console.log('  ✔', n); };
const txt = (el) => el.innerHTML.replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/\s+/g, ' ').trim();

ok('화면: 스페인어 · 빌드 pc-1216a · 처음엔 비교 영역 숨김 · 기본 할인 23·10·10·49', () => {
  assert.equal(w.document.documentElement.lang, 'es'); assert.match(w.document.title, /pc-1216a/);
  assert.ok($('view').classList.contains('hidden'));
  assert.deepEqual([...$('sets').querySelectorAll('.v')].map((x) => x.textContent), ['23%', '10%', '10%', '49%']);
});

// 짧은 검색어
$('q').value = 'a-'; $('go').click();
ok('3자 미만이면 서버 안 부름', () => { assert.match($('msg').textContent, /al menos 3/); assert.ok(!calls.some((u) => /price-compare/.test(u))); });

// 여러 결과 → 고르기
SEARCH = { q: 'su042', items: [IT('CQ0728R', { CTR: 1031, SYD: 1140, BAW: 480, GROB: null }, { match: { via: 'xref', brand: 'BAW', code: 'SU042' } }), IT('CQ0729L', { CTR: 900, SYD: 1000, BAW: null, GROB: null })] };
$('q').value = 'su042'; $('go').click(); await until(() => $('res').querySelector('button'));
ok('결과 여러 개 → 목록(찾은 경로 표시)', () => {
  assert.ok(calls.some((u) => /\/api\/price-compare\/search\?q=su042$/.test(u)));
  const b = [...$('res').querySelectorAll('button')]; assert.equal(b.length, 2);
  assert.match(txt(b[0]), /^BAW SU042 → CQ0728R/); assert.match($('msg').textContent, /2 productos/);
});
$('res').querySelector('button').click(); await sleep(30);
const rows = () => [...$('rows').querySelectorAll('.row')].map(txt);
ok('고르면: 코드 칩 · 정렬된 순가(낮은 순) · CTR 대비 차이 · 가격 없는 브랜드', () => {
  assert.ok(!$('view').classList.contains('hidden'));
  assert.deepEqual([...$('chips').querySelectorAll('.chip')].map(txt), ['SYD 54500-8H310', 'BAW SU042', 'GROB —', 'CTR CQ0728R']);
  // 순가: CTR 1031×0.51=525.81 · BAW 480×0.9=432 · SYD 1140×0.77=877.8
  const r = rows();
  assert.match(r[0], /^1 BAW −10% \$480\.00 \$432\.00 CTR \+\$93\.81 \(\+21\.7%\)$/);
  assert.match(r[1], /^2 CTR −49% \$1,031\.00 \$525\.81 CTR$/);
  assert.match(r[2], /^3 SYD −23% \$1,140\.00 \$877\.80 CTR −\$351\.99 \(-40\.1%\)$/);
  assert.match(r[3], /GROB Sin precio de lista/);
  assert.ok($('rows').querySelectorAll('.gap.bad').length === 1 && $('rows').querySelectorAll('.gap.ok').length === 1);
  assert.equal($('ctrNet').textContent, '$525.81'); assert.equal($('dIn').value, '49');
  assert.match($('src').textContent, /BAW 2026-11-01 · GROB 2026-10-01/);
});
ok('목표: SYD −5% · 최저가(BAW)와 같게 · 최저가 −5% → 권장 할인률', () => {
  const t = [...$('tg').querySelectorAll('button')].map(txt);
  assert.equal(t[0], 'Neto SYD −5% Neto meta $833.91 19.1%');
  assert.equal(t[1], 'Igual al competidor más bajo (BAW) Neto meta $432.00 58.1%');
  assert.equal(t[2], 'Competidor más bajo −5% (BAW) Neto meta $410.40 60.2%');
});
$('tg').querySelectorAll('button')[1].click(); await sleep(20);
ok('목표 누르면 그 할인률 적용(0.5 단위) → CTR 순가 · 순위 · 차이 다시 계산', () => {
  assert.equal($('dIn').value, '58'); assert.equal($('ctrNet').textContent, '$433.02');
  assert.match(rows()[0], /^1 BAW .* CTR \+\$1\.02 \(\+0\.2%\)$/);
  assert.ok($('tg').querySelectorAll('button')[1].classList.contains('on'));   // 적용한 목표가 표시됨
});
$('dRange').value = '60'; $('dRange').dispatchEvent(new w.Event('input')); await sleep(20);
ok('슬라이더 60% → CTR 가 가장 싸짐(초록)', () => {
  assert.equal($('ctrNet').textContent, '$412.40'); assert.match(rows()[0], /^1 CTR −60% .* Más bajo$/);
  assert.match(rows()[1], /BAW .* CTR −\$19\.60 \(-4\.5%\)$/);
});
$('dIn').value = '45,5'; $('dIn').dispatchEvent(new w.Event('change')); await sleep(20);
ok('직접 입력(쉼표 소수) 45,5 → 45.5%', () => { assert.equal($('dIn').value, '45.5'); assert.equal($('ctrNet').textContent, '$561.90'); });
w.document.querySelector('.steps button[data-s="1"]').click(); await sleep(20);
ok('+1% 버튼', () => assert.equal($('dIn').value, '46.5'));

// 설정: BAW 기본 할인 +1 → 저장 · 비교 다시 계산
$('sets').querySelector('button[data-b="BAW"][data-v="1"]').click(); await sleep(20);
ok('설정: BAW 11% → 휴대폰에 저장 · BAW 순가 바뀜', () => {
  assert.equal(JSON.parse(w.localStorage.getItem('rfx_pc_disc')).BAW, 11);
  assert.ok(rows().some((r) => /BAW −11% \$480\.00 \$427\.20/.test(r)));
});
$('reset').click(); await sleep(20);
ok('Restablecer → 23·10·10·49 · CTR 49%', () => {
  assert.deepEqual(JSON.parse(w.localStorage.getItem('rfx_pc_disc')), { SYD: 23, BAW: 10, GROB: 10, CTR: 49 }); assert.equal($('dIn').value, '49');
});

// 결과 1개 → 바로 비교 · 없으면 안내
SEARCH = { q: 'CQ0729L', items: [IT('CQ0729L', { CTR: 900, SYD: null, BAW: null, GROB: null })] };
$('q').value = 'CQ0729L'; $('q').dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Enter' })); await until(() => $('pCode').textContent === 'CTR CQ0729L');
ok('결과 1개면 바로 비교 · 경쟁사 가격 없으면 목표 버튼 비활성', () => {
  assert.equal($('res').innerHTML, '');
  assert.equal([...$('tg').querySelectorAll('button')].filter((b) => b.disabled).length, 3);
  assert.equal(rows().filter((r) => /Sin precio/.test(r)).length, 3);
});
SEARCH = { q: 'ZZZ', items: [] };
$('q').value = 'ZZZ999'; $('go').click(); await until(() => /No se encontró/.test($('msg').textContent));
ok('없으면 안내', () => assert.match($('msg').textContent, /No se encontró «ZZZ999»/));

// ── 간편 모드 (nav.js) ──
await until(() => w.document.getElementById('rmtab') && w.document.querySelector('#rmtab .mt.sx'));
ok('간편 모드 하단 탭에 💲 Precios(가격비교) — 견적 권한 영업사원 · 이 화면이면 선택됨', () => {
  const tabs = [...w.document.querySelectorAll('#rmtab .mt.sx')];
  const pc = tabs.find((b) => b.className.includes(' pc'));
  assert.ok(pc, tabs.map((b) => b.className).join(' | '));
  assert.ok(pc.classList.contains('on')); assert.match(txt(pc), /💲 (가격비교|Precios)/);
  assert.ok(!w.document.querySelector('#rshome.show'), '가격 비교 화면에서는 간편 홈이 덮지 않음');
});

console.log(`\n${pass} passed`);
process.exit(0);
