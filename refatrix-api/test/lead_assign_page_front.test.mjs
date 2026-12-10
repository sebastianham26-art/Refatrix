// =====================================================================
// lead_assign_page_front.test.mjs — 1119b · 「영업 할당 · 실적」 화면(refatrix-leadassign.html, jsdom)
//   KPI · 사람별 실적 · 날짜×사람 표 · 할당 목록 필터(사람 · 대화 상태 · 검색) · 행 → Meta 광고 문의 열기 · 엑셀 · 메뉴 등록 · 영업 계정 안내
//   실행: node --test test/lead_assign_page_front.test.mjs
// =====================================================================
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const HTML = resolve(here, '..', '..', 'refatrix-leadassign.html');
const NAV = resolve(here, '..', '..', 'refatrix-nav.js');
let JSDOM = null;
try { ({ JSDOM } = await import('jsdom')); } catch { /* skip */ }
const SKIP = !JSDOM || !existsSync(HTML);
const tick = (ms = 300) => new Promise((r) => setTimeout(r, ms));
const NOW = new Date().toISOString();

const CFG = { ready: true, is_admin: true, settings: { auto: true, work_start: 8, work_end: 19 }, pool: { n: 12 },
  members: [{ user_id: 7, name: 'María', daily_target: 25, active: true }, { user_id: 8, name: 'Clarisa', daily_target: 20, active: true }] };
const PERF = { from: '2026-11-18', to: '2026-11-19', days: 2, daily: [],
  people: [{ user_id: 8, name: 'Clarisa', member: true, daily_target: 20, target: 40, assigned: 3, done: 1, pending: 1, moved: 1, by_reply: 1, by_status: 0, by_call: 0, derivado: 0, venta: 0, avg_min: 30, rate: 33.3, target_rate: 2.5 },
    { user_id: 7, name: 'María', member: true, daily_target: 25, target: 50, assigned: 2, done: 2, pending: 0, moved: 0, by_reply: 1, by_status: 0, by_call: 1, derivado: 1, venta: 1, avg_min: 12, rate: 100, target_rate: 4 }],
  team: { assigned: 5, done: 3, pending: 1, moved: 1, by_reply: 2, by_status: 0, by_call: 1, derivado: 1, venta: 1, target: 90, rate: 60, target_rate: 3.3 } };
const FC = (o) => ({ recv: 0, reply: 0, parts: 0, code: 0, stock: 0, price: 0, sale: 0, cat: 0, nostock: 0, set: 0, noprice: 0, nosale: 0, ...o });
const FUNNEL = { base: { key: 'month:2026-11', ym: '2026-11', name: '기준 11월', recv: 771, reply: 598, parts: 336, code: 203, stock: 13, price: 4, sale: 2, cat: 133, nostock: 145, set: 45, noprice: 9, nosale: 2 },
  bases: ['2026-11', '2026-10'], updated_at: NOW, stages: [], losses: [],
  campaigns: [{ key: 'ad:120200000000001', name: 'Meta_261207', active: true, n: 118 }, { key: 'ad:120200000000002', name: 'Meta_261210', active: true, n: 96 }, { key: 'month:2026-12', name: '12월 누계', active: true, n: 255 }],
  series: [{ key: 'ad:120200000000001', name: 'Meta_261207', counts: FC({ recv: 118, reply: 101, parts: 63, code: 45, stock: 7, price: 4, sale: 3, cat: 18, nostock: 30, set: 8, noprice: 3, nosale: 1 }) },
    { key: 'ad:120200000000002', name: 'Meta_261210', counts: FC({ recv: 96, reply: 80, parts: 49, code: 33, stock: 4, price: 2, sale: 1, cat: 16, nostock: 23, set: 6, noprice: 2, nosale: 1 }) }] };
const IT = (id, uid, uname, day, extra) => ({ id, assign_id: id, user_id: uid, user_name: uname, day, how: 'auto', assigned_at: NOW, platform: 'messenger', name: 'Cliente ' + id, phone: '81000000' + id, status: 'nuevo', summary: 'Busca horquilla', ...extra });
const LIST = { items: [IT(1, 7, 'María', '2026-11-19', { done_at: NOW, done_how: 'call', mins: 12, last_note: 'Llamé' }), IT(2, 7, 'María', '2026-11-18', { done_at: NOW, done_how: 'reply', mins: 5 }),
  IT(3, 8, 'Clarisa', '2026-11-19', { name: 'Taller Altima' }), IT(4, 8, 'Clarisa', '2026-11-18', { done_at: NOW, done_how: 'reply', mins: 30 }),
  IT(5, 8, 'Clarisa', '2026-11-19', { ended_at: NOW, now_name: 'María' })] };

function boot(cfg) {
  const calls = [];
  const dom = new JSDOM(readFileSync(HTML, 'utf-8').replace(/<script src="https:\/\/cdn[^>]+><\/script>/, '').replace(/<script src="refatrix-nav[^>]+><\/script>/, ''), {
    runScripts: 'dangerously', url: 'https://example.test/refatrix-leadassign.html',
    beforeParse(w) {
      w.sessionStorage.setItem('refatrix_session', JSON.stringify({ token: 'T', api: 'https://api.test', user: { id: 1, name: 'Sebastian', role: 'director' } }));
      w.open = (u) => { calls.push({ u: 'OPEN:' + u }); return null; }; w.scrollTo = () => {}; w.HTMLElement.prototype.scrollIntoView = () => {};
      w.XLSX = { utils: { aoa_to_sheet: (a) => ({ a }), book_new: () => ({ s: [] }), book_append_sheet: (wb, ws, n) => wb.s.push([n, ws.a.length]) }, writeFile: (wb, name) => calls.push({ u: 'XLSX:' + name, sheets: wb.s }) };
      w.fetch = async (u0) => { const u = String(u0); calls.push({ u });
        const json = (d, s = 200) => ({ ok: s < 400, status: s, json: async () => d });
        if (u.includes('/api/meta-assign/config')) return json(cfg);
        if (u.includes('/api/meta-assign/perf')) return json(PERF);
        if (u.includes('/api/meta-assign/list')) return json(LIST);
        if (u.includes('/api/meta-funnel/list')) { const it = new URL(u).searchParams.get('item'); calls.push({ u: 'FNLIST:' + it });
          return json({ items: [{ id: it === 'set' ? 92 : 91, name: 'Taller ' + it, platform: 'messenger', at: NOW, tipo: 'Refaccionaria', vehicles: 'Versa 2018', parts: 'Horquilla', codes: ['CQ0280L'], status: 'nuevo', stage: it === 'price' ? 'price' : 'code', loss: it === 'price' ? 'nosale' : it, assigned_name: 'María' }] }); }
        if (u.includes('/api/meta-funnel')) return json(FUNNEL);
        if (/\/api\/meta-leads\/91$/.test(u)) return json({ id: 91, platform: 'messenger', name: 'Taller price', status: 'contactado', assign: { assigned_name: 'María' },
          messages: [{ at: NOW, me: false, text: 'Precio horquilla Versa' }, { at: NOW, me: true, kind: 'auto', text: 'Gracias por escribir' }, { at: NOW, me: true, text: 'Le queda en $1,250', by: 'María' }, { at: NOW, kind: 'event', text: 'Cliente hizo clic en anuncio' }] });
        return json({}); };
    },
  });
  const w = dom.window;
  return { w, d: w.document, calls, close: () => w.close(), ready: new Promise((r) => { if (w.document.readyState === 'complete') r(); else w.addEventListener('load', r); }) };
}

test('영업 할당 · 실적 화면', { skip: SKIP && 'jsdom 또는 HTML 없음' }, async (t) => {
  await t.test('KPI · 사람별 · 날짜×사람 · 목록 필터 · 열기 · 엑셀', async () => {
    const c = boot(CFG); await c.ready; await tick(600);
    assert.match(c.d.title, /la-1209c/);
    assert.match(c.d.getElementById('kpis').textContent, /할당5/); assert.match(c.d.getElementById('kpis').textContent, /60%/);
    assert.match(c.d.getElementById('cfgLine').textContent, /대상 2명/);
    const ppl = c.d.getElementById('people'); assert.match(ppl.textContent, /Clarisa/); assert.match(ppl.textContent, /팀 전체/);
    const mx = c.d.getElementById('mx'); assert.match(mx.textContent, /11-18/); assert.match(mx.textContent, /11-19/);
    assert.match(mx.querySelector('tbody tr').textContent, /Clarisa/, '넘김은 빼고 셈');
    const list = () => c.d.getElementById('list');
    assert.equal(list().querySelectorAll('tr[data-open]').length, 5);
    assert.match(list().textContent, /→ 지금 María/);
    ppl.querySelector('tr[data-uid="7"]').click(); await tick(50);
    assert.equal(list().querySelectorAll('tr[data-open]').length, 2, '사람 행 → 그 사람만');
    ppl.querySelector('tr[data-uid="7"]').click(); await tick(50);
    c.d.querySelector('#fState [data-s="open"]').click(); await tick(50);
    assert.deepEqual([...list().querySelectorAll('tr[data-open]')].map((r) => r.dataset.open), ['3']);
    c.d.querySelector('#fState [data-s="moved"]').click(); await tick(50);
    assert.deepEqual([...list().querySelectorAll('tr[data-open]')].map((r) => r.dataset.open), ['5']);
    c.d.querySelector('#fState [data-s=""]').click(); c.d.getElementById('fQ').value = 'altima'; c.d.getElementById('fGo').click(); await tick(50);
    assert.deepEqual([...list().querySelectorAll('tr[data-open]')].map((r) => r.dataset.open), ['3']);
    list().querySelector('tr[data-open="3"]').click();
    assert.ok(c.calls.some((x) => x.u === 'OPEN:refatrix-metaleads.html#open=3'));
    c.d.getElementById('xls').click();
    const x = c.calls.find((y) => /^XLSX:refatrix_asignacion_/.test(y.u)); assert.ok(x); assert.deepEqual(x.sheets.map((s) => s[0]), ['사람별', '할당 목록']);
    c.d.querySelector('#rng button[data-r="month"]').click(); await tick();
    assert.ok(c.calls.some((y) => /\/perf\?from=\d{4}-\d{2}-01&/.test(y.u)) && c.calls.some((y) => /\/list\?from=\d{4}-\d{2}-01&/.test(y.u)));
    c.close();
  });
  await t.test('1119c · 대상자 없음 = 큰 안내 · 할당 있으면 안내 숨김', async () => {
    const c = boot({ ...CFG, members: [], pool: { n: 223 } }); await c.ready; await tick(600);
    const e = c.d.getElementById('empty');
    assert.ok(!e.classList.contains('hidden')); assert.match(e.textContent, /아직 대화할 영업사원을 고르지 않았습니다/); assert.match(e.textContent, /223건/);
    assert.equal(e.querySelector('a').getAttribute('href'), 'refatrix-metaleads.html#tab=asg');
    c.close();
    const c2 = boot(CFG); await c2.ready; await tick(600);
    assert.ok(c2.d.getElementById('empty').classList.contains('hidden'));
    c2.close();
  });
  await t.test('1126 · 전날 할당 점검 — 담당자별 당일 · 이후 · 대화 전 · 판정 · 칩 → 열기 · 날짜 이동 · 엑셀', async () => {
    const c = boot(CFG); await c.ready; await tick(700);
    const y = (() => { const d = new Date(new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Mexico_City' }).format(new Date()) + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() - 1); return d.toISOString().slice(0, 10); })();
    assert.ok(c.calls.some((x) => x.u.includes(`/list?from=${y}&to=${y}`)) && c.calls.some((x) => x.u.includes(`/perf?from=${y}&to=${y}`)), '기본 = 어제');
    assert.match(c.d.getElementById('dcDay').textContent, /\(어제\)/);
    const tb = c.d.getElementById('dcTbl'); const rows = [...tb.querySelectorAll('tbody tr')];
    const cl = rows.find((r) => /Clarisa/.test(r.textContent)); const ma = rows.find((r) => /María/.test(r.textContent));
    const nums = (r) => [...r.querySelectorAll('td.num')].map((td) => td.textContent);
    // 목표 · 할당 · 당일 · 이후 · 대화 전 · 넘김 · 답장 필요 · 메모
    assert.deepEqual(nums(cl).slice(1, 6), ['2', '0', '1', '1', '1'], 'Clarisa: 할당 2 · 당일 0 · 이후 1 · 대화 전 1 · 넘김 1');
    assert.deepEqual(nums(ma).slice(1, 5), ['2', '0', '2', '0']);
    assert.match(cl.textContent, /🔴 부족/); assert.match(cl.querySelector('.pend').textContent, /Taller Altima/);
    assert.match(c.d.getElementById('dcKpis').textContent, /아직 대화 전1/);
    cl.querySelector('.pend [data-open="3"]').click();
    assert.ok(c.calls.some((x) => x.u === 'OPEN:refatrix-metaleads.html#open=3'));
    c.d.getElementById('dcPrev').click(); await tick();
    const y2 = (() => { const d = new Date(y + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() - 1); return d.toISOString().slice(0, 10); })();
    assert.ok(c.calls.some((x) => x.u.includes(`/list?from=${y2}&to=${y2}`)), '◀ 하루 전');
    c.d.getElementById('dcXls').click();
    const x = c.calls.find((z) => /^XLSX:refatrix_revision_diaria_/.test(z.u)); assert.ok(x); assert.deepEqual(x.sheets.map((s) => s[0]), ['전날 점검']); assert.equal(x.sheets[0][1], 4, '머리 + 2명 + 팀');
    c.close();
  });
  await t.test('1209 · 매출 전환 개선 추적 — 기준선 · 캠페인 색 · 여러 개 선택 · 항목 → 대화 목록', async () => {
    const c = boot(CFG); await c.ready; await tick(700);
    const card = c.d.getElementById('fnCard'); assert.ok(!card.classList.contains('hidden'));
    const chips = [...c.d.querySelectorAll('#fnChips [data-ck]')]; assert.equal(chips.length, 3);
    assert.equal(chips.filter((b) => b.classList.contains('on')).length, 2, '진행 중 광고 2개 기본 선택');
    const k = c.d.getElementById('fnKpis').textContent;
    assert.match(k, /기준 39\.6%/); assert.match(k, /Meta_261207\s*28\.6%/); assert.match(k, /👍 개선 −11\.0%p/, '낮을수록 좋음 — 줄면 개선');
    assert.match(k, /기준 93\.6%/); assert.match(k, /기준 30\.8%/); assert.match(k, /기준 50\.0%/);
    const st = c.d.getElementById('fnStages');
    assert.equal(st.querySelectorAll('.fn-stg').length, 7);
    assert.equal(st.querySelectorAll('.fn-ln.base').length, 7); assert.equal(st.querySelectorAll('.fn-ln.cur').length, 14, '단계마다 기준 줄 아래 캠페인 줄');
    const first = st.querySelector('.fn-stg:nth-child(6)'); assert.match(first.textContent, /가격 나감/);
    assert.ok(first.querySelector('.fn-ln.base').compareDocumentPosition(first.querySelector('.fn-ln.cur')) & 4, '캠페인 줄이 기준 아래');
    assert.match(first.textContent, /3\.4%/); assert.match(first.textContent, /직전 대비 57\.1%/); assert.match(first.textContent, /👍 개선 \+2\.9%p/);
    assert.equal(first.querySelectorAll('.fn-ln.cur .pv').length, 2, '숫자는 막대 밖 칸');
    assert.ok(first.querySelector('.fn-ln.cur .bar .lab') == null, '막대 위 글자 없음');
    assert.match(st.querySelector('.fn-stg:nth-child(2)').textContent, /👍 개선 \+8\.0%p/);
    assert.match(k, /➖ 같음/, '매출 50% = 기준 50%');
    assert.match(st.textContent, /카탈로그 없음기준 133건/);
    // 항목 클릭 → 그 대화만
    st.querySelector('.fn-ln.cur[data-fi="price"]').dispatchEvent(new c.w.MouseEvent('click', { bubbles: true })); await tick(300);
    assert.ok(c.calls.some((x) => x.u.includes('/api/meta-funnel/list?key=ad%3A120200000000001&item=price')));
    assert.ok(!c.d.getElementById('fnListBox').classList.contains('hidden')); assert.ok(c.d.getElementById('fnListBox').classList.contains('fn-modal'), '팝업');
    assert.match(c.d.getElementById('fnListTitle').textContent, /Meta_261207 · 가격 나감 — 1건/);
    assert.match(c.d.getElementById('fnList').textContent, /Taller price/);
    c.d.querySelector('#fnList tr[data-open]').dispatchEvent(new c.w.MouseEvent('click', { bubbles: true })); await tick(300);
    // 1209c · 대화를 두 번째 팝업으로
    const cv = c.d.getElementById('fnConv'); assert.ok(!cv.classList.contains('hidden'), '대화 팝업');
    assert.ok(!c.d.getElementById('fnListBox').classList.contains('hidden'), '목록 팝업은 그대로');
    assert.ok(c.calls.some((x) => x.u === 'https://api.test/api/meta-leads/91'));
    assert.ok(!c.calls.some((x) => x.u.startsWith('OPEN:')), '새 창 안 열림');
    assert.match(c.d.getElementById('fnConvTitle').textContent, /Taller price · FB/);
    assert.match(c.d.getElementById('fnConvHead').textContent, /판정매출 안 됨/); assert.match(c.d.getElementById('fnConvHead').textContent, /담당María/);
    const ms = [...c.d.querySelectorAll('#fnConvBody .m')];
    assert.deepEqual(ms.map((m) => m.className.replace('m ', '')), ['in', 'out', 'out', 'sys']);
    assert.match(ms[1].textContent, /자동 응답/); assert.match(ms[2].textContent, /María/);
    assert.equal(c.d.getElementById('fnConvFull').getAttribute('href'), 'refatrix-metaleads.html#open=91');
    c.d.dispatchEvent(new c.w.KeyboardEvent('keydown', { key: 'Escape' }));
    assert.ok(cv.classList.contains('hidden'), 'Esc = 대화 팝업만 닫힘'); assert.ok(!c.d.getElementById('fnListBox').classList.contains('hidden'));
    // 재고 부족 카드 줄 → 재고 없음 + 세트 미구성 두 목록
    c.d.querySelector('#fnKpis .fn-k:nth-child(2) .cl[data-fk]').dispatchEvent(new c.w.MouseEvent('click', { bubbles: true })); await tick(300);
    assert.ok(c.calls.some((x) => x.u === 'FNLIST:nostock') && c.calls.some((x) => x.u === 'FNLIST:set'));
    assert.match(c.d.getElementById('fnListTitle').textContent, /재고 없음 \+ 세트 미구성 — 2건/);
    c.d.getElementById('fnListXls').click(); assert.ok(c.calls.some((x) => /^XLSX:전환추적_/.test(x.u)));
    // 빠짐 숫자 클릭
    st.querySelector('.fn-loss .lc[data-fi="cat"][data-fk="ad:120200000000002"]').dispatchEvent(new c.w.MouseEvent('click', { bubbles: true })); await tick(300);
    assert.ok(c.calls.some((x) => x.u.includes('key=ad%3A120200000000002&item=cat')));
    // 칩 끄기 → keys 에서 빠짐
    const n0 = c.calls.length;
    c.d.querySelector('#fnChips [data-ck="ad:120200000000002"]').click(); await tick(300);
    const req = c.calls.slice(n0).find((x) => x.u.includes('/api/meta-funnel?'));
    assert.ok(req && req.u.includes('keys=ad%3A120200000000001&') , req && req.u);
    c.d.getElementById('fnListClose').click(); assert.ok(c.d.getElementById('fnListBox').classList.contains('hidden'));
    st.querySelector('.fn-ln.cur[data-fi="sale"]').dispatchEvent(new c.w.MouseEvent('click', { bubbles: true })); await tick(300);
    assert.ok(!c.d.getElementById('fnListBox').classList.contains('hidden'));
    c.d.dispatchEvent(new c.w.KeyboardEvent('keydown', { key: 'Escape' })); assert.ok(c.d.getElementById('fnListBox').classList.contains('hidden'), 'Esc 로 닫힘');
    c.close();
  });

  await t.test('영업 계정 — 디렉터 전용 안내 · 내 할당 링크', async () => {
    const c = boot({ ready: true, is_admin: false, me: { user_id: 7 } }); await c.ready; await tick(500);
    assert.match(c.d.getElementById('msg').textContent, /디렉터 · 소시오 또는/);
    assert.ok(c.d.getElementById('dcCard').classList.contains('hidden'));
    assert.equal(c.d.getElementById('toCfg').getAttribute('href'), 'refatrix-metaleads.html#tab=mine');
    assert.ok(!c.calls.some((y) => y.u.includes('/perf')));
    c.close();
  });
  await t.test('메뉴 등록(디렉터 · 소시오) · 인라인 onclick 없음', () => {
    const nav = readFileSync(NAV, 'utf-8');
    assert.match(nav, /leadassign:\{file:'refatrix-leadassign\.html'/); assert.match(nav, /leadassign:'__socio_or__leadassign'/); assert.match(nav, /'metaleads','leadassign'/); assert.match(nav, /metaleads:\[[^\]]*'leadassign'\]/);
    assert.match(readFileSync(resolve(here, '..', '..', 'refatrix-users.html'), 'utf-8'), /\['leadassign','Meta 문의 할당 · 실적 관리/);
    assert.ok(!/onclick=/.test(readFileSync(HTML, 'utf-8')));
  });
});
