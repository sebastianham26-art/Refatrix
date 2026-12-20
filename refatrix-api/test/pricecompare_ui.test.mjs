// 2026-12-16b · 📱 간편 모드 「Comparar precios」 화면 + 간편 모드 타일 (jsdom)
//   실행: node test/pricecompare_ui.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
const page = readFileSync(new URL('../../refatrix-pricecompare.html', import.meta.url), 'utf8');
const nav = readFileSync(new URL('../../refatrix-nav.js', import.meta.url), 'utf8');
// 화면 스크립트 + nav.js 를 한 번에(외부 파일 로드 대신 인라인)
const LOADER = /<script>\/\* 1216d[^<]*<\/script>/;
assert.ok(LOADER.test(page), 'nav 로더');
const html = page.replace(LOADER, () => '<script>' + nav.replace(/<\/script>/g, '<\\/script>') + '</script>');
assert.ok(page.includes('refatrix-nav.js?v=20261219a'), 'nav 토큰');   // 1219a 사업계획 추가로 캐시 토큰 갱신
const IT = (code, prices, extra = {}) => ({ code, name: 'HORQUILLA ' + code, active: true, aplicacion: 'NISSAN X-Trail 2008-2013', syd_codes: '54500-8H310',
  match: { via: 'ctr', brand: 'CTR', code }, prices, competitors: { BAW: { price: prices.BAW, code: 'SU042', codes: ['SU042'], list_date: '2026-11-01' }, GROB: { price: prices.GROB, code: prices.GROB ? '2509007' : null, codes: [], list_date: '2026-10-01' } }, ...extra });
let SEARCH = null; const calls = []; const puts = [];
let DISC = { SYD: 23, BAW: 10, GROB: 30, CTR: 49, can_edit: false, updated_at: null, by_name: null };
const TOKEN = 'h.' + Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600 })).toString('base64') + '.s';
const dom = new JSDOM(html, { runScripts: 'dangerously', url: 'https://erp.refatrix.com/refatrix-pricecompare.html', pretendToBeVisual: true,
  beforeParse(w) {
    const sess = { token: TOKEN, api: 'https://api', user: { id: 7, name: 'Vendedor', role: 'sales' } };
    w.sessionStorage.setItem('refatrix_session', JSON.stringify(sess));
    w.localStorage.setItem('rfx_simple:7', '1'); w.localStorage.setItem('rfx_m', 'on'); w.localStorage.setItem('rfx_pc_disc', '{"GROB":10}');
    w.fetch = async (url, opt) => { calls.push(String(url)); const u = new URL(url);
      if (u.pathname === '/api/price-compare/discounts' && opt && opt.method === 'PUT') { const b = JSON.parse(opt.body); puts.push(b); DISC = { ...DISC, ...b, updated_at: '2026-12-16T21:00:00Z', by_name: 'Sebastian' }; }
      const body = u.pathname === '/api/portal/summary' ? { pages: ['quote'], isDirector: false, role: 'sales', name: 'Vendedor' }
        : u.pathname === '/api/price-compare/search' ? SEARCH : u.pathname === '/api/price-compare/discounts' ? DISC : {};
      return { ok: true, status: 200, json: async () => body }; };
    w.HTMLElement.prototype.scrollIntoView = () => {};
    w.matchMedia = w.matchMedia || (() => ({ matches: true, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} }));
  } });
const w = dom.window; const $ = (id) => w.document.getElementById(id);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f) => { for (let i = 0; i < 60 && !f(); i++) await sleep(40); };
let pass = 0; const ok = (n, f) => { f(); pass++; console.log('  ✔', n); };
const txt = (el) => el.innerHTML.replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/\s+/g, ' ').trim();

await until(() => calls.some((u) => /price-compare\/discounts/.test(u)));
await sleep(30);
ok('화면: 스페인어 · 빌드 pc-1216f · 처음엔 비교 영역 숨김 · 회사 고정 할인 23·10·30·49(서버) · 예전 휴대폰 저장값 지움 · 영업사원은 경쟁사만 ±(CTR 시작값·저장 없음)', () => {
  assert.equal(w.document.documentElement.lang, 'es'); assert.match(w.document.title, /pc-1216f/);
  assert.ok($('view').classList.contains('hidden'));
  assert.deepEqual([...$('sets').querySelectorAll('.v')].map((x) => x.textContent), ['23%', '10%', '30%', '49%']);
  assert.equal(w.localStorage.getItem('rfx_pc_disc'), null);
  assert.equal($('sets').querySelectorAll('button').length, 6); assert.ok($('save').classList.contains('hidden')); assert.ok($('simTag').classList.contains('hidden'));
});

// 짧은 검색어
$('q').value = 'a-'; $('go').click();
ok('3자 미만이면 서버 안 부름', () => { assert.match($('msg').textContent, /al menos 3/); assert.ok(!calls.some((u) => /price-compare\/search/.test(u))); });

// 여러 결과 → 고르기
SEARCH = { q: 'su042', upcoming: [{ brand: 'BAW', date: '2027-01-02', adj_pct: 5 }, { brand: 'SYD', date: '2027-02-01', adj_pct: -3 }], items: [IT('CQ0728R', { CTR: 1031, SYD: 1140, BAW: 480, GROB: null }, { match: { via: 'xref', brand: 'BAW', code: 'SU042' } }), IT('CQ0729L', { CTR: 900, SYD: 1000, BAW: null, GROB: null })] };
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
  assert.match(r[0], /^1 BAW −10% 49\.2% \$480\.00 \$432\.00 CTR \+\$93\.81 \(\+21\.7%\)$/);
  assert.match(r[1], /^2 CTR −49% 59\.9% \$1,031\.00 \$525\.81 CTR$/);
  assert.match(r[2], /^3 SYD −23% 100% \$1,140\.00 \$877\.80 CTR −\$351\.99 \(-40\.1%\)$/);
  assert.match(r[3], /GROB Sin precio de lista/);
  assert.ok($('rows').querySelectorAll('.gap.bad').length === 1 && $('rows').querySelectorAll('.gap.ok').length === 1);
  // SYD 대비 가격 포지션: 할인 배지(.dp · 색 채움)와 다른 모양(.pos · 검은 테두리) · SYD 는 기준(점선)
  const pos = [...$('rows').querySelectorAll('.pos')]; assert.equal(pos.length, 3); assert.ok(pos[2].classList.contains('base'));
  assert.equal(pos[0].getAttribute('title'), 'Precio neto vs SYD (SYD = 100%)'); assert.equal($('rows').querySelector('.dp').getAttribute('title'), 'Descuento');
  assert.equal($('ctrNet').textContent, '$525.81'); assert.equal($('dIn').value, '49');
  assert.match($('src').textContent, /BAW 2026-11-01 · GROB 2026-10-01/);
});
ok('예약된 경쟁사 가격 변경 안내(모바일)', () => { assert.ok(!$('upc').classList.contains('hidden')); assert.equal($('upc').textContent, '⏳ Cambios programados (aún no aplicados): BAW +5% desde 2027-01-02 · SYD -3% desde 2027-02-01'); });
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

// 시뮬레이션: 누구나 경쟁사 할인률 ± — 저장 안 함
$('sets').querySelector('button[data-b="BAW"][data-v="1"]').click(); await sleep(10);
ok('영업사원 시뮬레이션: BAW 11% → 비교 즉시 다시 계산 · 「Simulación」 표시 · 고정값 옆에 표시 · 저장 단추 없음 · 서버/휴대폰에 저장 안 함', () => {
  assert.ok(rows().some((r) => /BAW −11% 48\.7% \$480\.00 \$427\.20/.test(r)));
  assert.ok(!$('simTag').classList.contains('hidden')); assert.ok(!$('simBar').classList.contains('hidden')); assert.ok($('save').classList.contains('hidden'));
  assert.match(txt($('sets')), /BAW fijo 10% − 11% \+/);
  assert.equal(puts.length, 0); assert.equal(w.localStorage.getItem('rfx_pc_disc'), null);
});
$('resetSim').click(); await sleep(10);
ok('「Volver a los fijos」 → 고정값(10%) · 표시 사라짐', () => {
  assert.ok(rows().some((r) => /BAW −10% 49\.2% /.test(r))); assert.ok($('simTag').classList.contains('hidden'));
});
// 디렉터: 같은 ± + 「Guardar para todos」 로 회사 고정값 저장
DISC = { ...DISC, can_edit: true }; await w.__PC.loadDiscounts(); await sleep(20);
ok('디렉터: CTR 시작값도 ± (단추 8개)', () => assert.equal($('sets').querySelectorAll('button').length, 8));
$('sets').querySelector('button[data-b="BAW"][data-v="1"]').click(); $('sets').querySelector('button[data-b="GROB"][data-v="-1"]').click(); await sleep(10);
ok('디렉터 시뮬레이션 → 「Guardar para todos」 보임', () => assert.ok(!$('save').classList.contains('hidden')));
$('save').click(); await until(() => /Guardado/.test($('setMsg').textContent));
ok('저장 → PUT(4개 값) · 새 고정값 = 지금 값 · 시뮬레이션 표시 사라짐 · 마지막 변경 표시', () => {
  assert.deepEqual(JSON.parse(JSON.stringify(puts[0])), { SYD: 23, BAW: 11, GROB: 29, CTR: 49 });
  assert.ok(rows().some((r) => /BAW −11% 48\.7% \$480\.00 \$427\.20/.test(r)));
  assert.ok($('simTag').classList.contains('hidden'));
  assert.match($('setInfo').textContent, /último cambio 2026-12-16 \(Sebastian\)/);
});

// 결과 1개 → 바로 비교 · 없으면 안내
SEARCH = { q: 'CQ0729L', items: [IT('CQ0729L', { CTR: 900, SYD: null, BAW: null, GROB: null })] };
$('q').value = 'CQ0729L'; $('q').dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Enter' })); await until(() => $('pCode').textContent === 'CTR CQ0729L');
ok('결과 1개면 바로 비교 · 경쟁사 가격 없으면 목표 버튼 비활성', () => {
  assert.equal($('res').innerHTML, '');
  assert.equal([...$('tg').querySelectorAll('button')].filter((b) => b.disabled).length, 3);
  assert.equal(rows().filter((r) => /Sin precio/.test(r)).length, 3);
  assert.equal($('rows').querySelectorAll('.pos').length, 0, 'SYD 가격이 없으면 포지션 표시 없음');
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

// ── 가격 마스터 안(embed=1 · lang=ko): 한국어 · 상단 메뉴 없음 · 높이 알림 ──
{
  const msgs = [];
  const d2 = new JSDOM(page, { runScripts: 'dangerously', url: 'https://erp.refatrix.com/refatrix-pricecompare.html?embed=1&lang=ko', pretendToBeVisual: true,
    beforeParse(x) {
      x.sessionStorage.setItem('refatrix_session', JSON.stringify({ token: TOKEN, api: 'https://api', user: { id: 1, name: 'Seb', role: 'director' } }));
      x.fetch = async (url) => { const u = new URL(url); const body = u.pathname === '/api/price-compare/search' ? { items: [IT('CQ0728R', { CTR: 1031, SYD: 1140, BAW: 480, GROB: null })], discounts: DISC } : u.pathname === '/api/price-compare/discounts' ? { ...DISC, can_edit: true } : {};
        return { ok: true, status: 200, json: async () => body }; };
      x.HTMLElement.prototype.scrollIntoView = () => { throw new Error('embed 에서는 스크롤 이동 안 함'); };
      try { Object.defineProperty(x, 'parent', { configurable: true, get: () => ({ postMessage: (m) => msgs.push(m) }) }); } catch (e) { msgs.push({ err: String(e) }); }
    } });
  const x = d2.window; const $2 = (id) => x.document.getElementById(id);
  await sleep(80);
  $2('q').value = 'CQ0728R'; $2('go').click(); await until(() => $2('pCode').textContent);
  await sleep(40);
  ok('embed · 한국어: 제목 숨김 · 라벨 · 할인/포지션 범례 · 목표 · 시뮬레이션 카드(디렉터 ± 8개)', () => {
    assert.equal(x.document.documentElement.lang, 'ko'); assert.ok(x.document.documentElement.classList.contains('embed'));
    assert.equal($2('go').textContent, '찾기'); assert.equal($2('q').getAttribute('placeholder'), 'CTR · SYD · BAW · GROB 코드');
    assert.match(txt(x.document.querySelector('.legend')), /할인률 .*SYD 대비 가격 포지션 \(SYD 순가 = 100%\)/);
    assert.equal(txt(x.document.querySelector('#tg button')).split(' ').slice(0, 4).join(' '), 'SYD 순가 −5% 목표');
    assert.equal(txt(x.document.querySelector('[data-t="setTitle"]')), '경쟁사 할인률 · 시뮬레이션'); assert.equal($2('save').textContent, '전체 적용 저장'); assert.equal($2('sets').querySelectorAll('button').length, 8);
    assert.match(txt($2('rows')), /최저가|CTR/); assert.ok(!x.document.getElementById('rnav'), '상단 메뉴 없음');
  });
  ok('embed: 부모 화면에 높이를 알림', () => assert.ok(msgs.length >= 3 && msgs.every((m) => m && 'rfxPriceCompareH' in m), JSON.stringify(msgs))   /* jsdom 은 높이 0 — 실제 높이는 크롬 캡처로 확인 */);
}

console.log(`\n${pass} passed`);
process.exit(0);
