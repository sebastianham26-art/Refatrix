// =====================================================================
// 2026-12-11 · 창고 📦 샘플 진행 화면 (refatrix-warehouse.html build 1211smp · 0383)
//   ① 받을 샘플 카드(단계 ②~④) · 키 없음 안내 · 목록 오류 안내
//   ② 카드 → 입력 패널: 단계별 기본 기록(②→입고 ③→포장 ④→발송) · 발송은 운송사 · 운송장 · 합계 무게
//   ③ 보내기 본문(code_kind · code · event · date · 무게 · 수량 · 사진) · 결과 문구(반영 · 새 샘플 · 대기 · 오류)
//   ④ 목록에 없는 번호 Enter → 새 샘플(코드 종류 추정) · 목록에 있는 번호 Enter → 그 카드
//   ⑤ 보낸 기록 탭: 상태 배지 · 다시 보내기(코드 고치기) · 삭제 · 사진 보기
//   ⑥ 스페인어 모드에서 샘플 칸 · 패널에 한글이 남지 않는다 · 스크립트 오류 0
//   실행: node --test test/warehouse_sample_front.test.mjs   (jsdom 필요)
// =====================================================================
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const read = (f) => fs.readFileSync(path.join(__dirname, '..', '..', f), 'utf8');
let JSDOM;
try { ({ JSDOM } = await import('jsdom')); } catch { /* skip */ }
const opts = JSDOM ? {} : { skip: 'jsdom 미설치 — skip (npm i -D jsdom)' };
const tick = (ms = 40) => new Promise((r) => setTimeout(r, ms));
const OPEN = [];
// 로그인 게이트(만료 검사)를 통과하는 모양의 토큰 — 아니면 포털로 이동해 버린다
const TOK = 'x.' + Buffer.from(JSON.stringify({ sub: 1, exp: 4102444800 })).toString('base64url') + '.y';
test.afterEach(() => { while (OPEN.length) { try { OPEN.pop().close(); } catch (_) {} } });

const LIST = [
  { oe: '54500-BCAA0', syd: '1006200', stage: 2, title: 'Rótula inferior', qty: 2 },
  { oe: null, syd: '1505033', stage: 3, title: 'Tornillo', weight_kg: 1.2, photos: 2 },
  { oe: '4056A043', syd: '2003114', stage: 4, title: 'Terminal' },
  { oe: '51350-TF0-003', stage: 3, erp: true },
];
const RECS = [
  { id: 11, ref: 'ERP-WS-11', code_kind: 'oe', code: '54500-BCAA0', event: 'received', event_date: '2026-12-11', weight_kg: 1.35, qty: 2, by_name: 'Luis',
    created_at: '2026-12-11T21:42:00Z', push_status: 'sent', push_attempts: 1, result: { ref: 'ERP-WS-11', ok: true, stage: 3 }, photo_ids: [5, 6], photos_in: 2, photos_added: 2, photos_skipped: [] },
  { id: 12, ref: 'ERP-WS-12', code_kind: 'oe', code: '51350-TF0-003', event: 'received', event_date: '2026-12-11', by_name: 'Luis',
    created_at: '2026-12-11T21:20:00Z', push_status: 'sent', push_attempts: 1, result: { created: true, stage: 3 }, photo_ids: [7], photos_in: null },
  { id: 13, ref: 'ERP-WS-13', code_kind: 'syd', code: '1505033', event: 'shipped', event_date: '2026-12-11', carrier: 'DHL', tracking: '123',
    created_at: '2026-12-11T17:05:00Z', push_status: 'pending', push_attempts: 2, last_error: '플랫폼 연결 실패', photo_ids: [] },
  { id: 14, ref: 'ERP-WS-14', code_kind: 'oe', code: '9999-XX', event: 'received', event_date: '2026-12-10',
    created_at: '2026-12-10T15:12:00Z', push_status: 'error', push_attempts: 1, last_error: 'codigo_invalido', photo_ids: [] },
];

async function boot(lang, cfg = {}) {
  const calls = [], errors = [];
  const vc = new (await import('jsdom')).VirtualConsole();
  vc.on('jsdomError', (e) => { errors.push(String(e && e.message)); if (process.env.DBG) console.log('JSDOMERR', e && e.message, new Error().stack.split('\n').slice(2,5).join(' | ')); });
  const dom = new JSDOM(read('refatrix-warehouse.html'), { runScripts: 'dangerously', url: 'https://example.test/refatrix-warehouse.html', virtualConsole: vc,
    beforeParse(win) {
      win.sessionStorage.setItem('refatrix_session', JSON.stringify({ token: TOK, api: 'https://api.test', user: { name: 'Luis', role: 'warehouse' } }));
      win.localStorage.setItem('wh_lang', lang);
      win.AudioContext = undefined; win.webkitAudioContext = undefined;
      win.confirm = () => true; win.alert = (m) => calls.push({ alert: m });
      win.prompt = () => (cfg.promptVal === undefined ? 'CQ0101' : cfg.promptVal);
      win.addEventListener('error', (e) => errors.push(String(e.message)));
      win.fetch = async (url, o = {}) => {
        const u = String(url); calls.push({ url: u, method: o.method || 'GET', body: o.body ? JSON.parse(o.body) : null });
        const json = (b, status = 200) => ({ ok: status < 300, status, json: async () => b });
        if (/\/api\/warehouse\/samples\/records\/\d+\/resend/.test(u)) return json({ ok: true, record: { ...RECS[3], code: 'CQ0101', push_status: 'sent' }, push: { status: 'sent' } });
        if (/\/api\/warehouse\/samples\/records\/\d+\/remove/.test(u)) return json({ ok: true });
        if (/\/api\/warehouse\/samples\/records$/.test(u) && o.method === 'POST') return json(cfg.post || { ok: true,
          record: { id: 20, ref: 'ERP-WS-20', code_kind: 'syd', code: '1505033', event: 'packed', push_status: 'sent', result: { stage: 4, photos_added: 1 }, photo_ids: [] },
          push: { status: 'sent', photos: 2, photos_in: 1, photos_added: 1, photos_skipped: [{ name: 'X_2.jpg', reason: 'base64_invalido' }] } });
        if (/\/api\/warehouse\/samples\/records/.test(u)) return json({ enabled: cfg.enabled !== false, items: RECS, pending: 1, error: 1 });
        if (/\/api\/warehouse\/samples\/photo\/\d+/.test(u)) return json({ id: 5, image_data: 'data:image/jpeg;base64,AAAA' });
        if (/\/api\/warehouse\/samples/.test(u)) return json(cfg.list || { enabled: true, ok: true, items: LIST });
        if (/packing-queue$/.test(u)) return json({ items: [] });
        if (/ship-queue/.test(u)) return json({ items: [] });
        return json({});
      };
    } });
  OPEN.push(dom.window);
  await tick(120);
  return { dom, win: dom.window, doc: dom.window.document, calls, errors };
}
const click = (win, el) => el.dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
const posts = (calls) => calls.filter((c) => c.method === 'POST');

test('① 목록 · ② 패널 · ③ 보내기', opts, async () => {
  const { win, doc, calls, errors } = await boot('ko');
  const sec = doc.getElementById('spSec');
  assert.match(sec.textContent, /샘플 진행 \(플랫폼\)/);
  const cards = sec.querySelectorAll('.sp-card');
  assert.equal(cards.length, 4);
  assert.equal(doc.getElementById('spCount').textContent, '4');
  assert.match(cards[0].textContent, /OE 54500-BCAA0/); assert.match(cards[0].textContent, /SYD 1006200/); assert.match(cards[0].textContent, /②/); assert.match(cards[0].textContent, /입고 대기/);
  assert.match(cards[1].textContent, /SYD 1505033/); assert.match(cards[1].textContent, /📷 2/);
  assert.match(cards[3].textContent, /ERP 창고에서 등록/);
  assert.match(sec.textContent, /⏳1/); assert.match(sec.textContent, /❌1/);

  // 단계 ③ 카드 → 기본 기록 = 포장
  click(win, cards[1]); await tick();
  const pan = doc.getElementById('spPanel');
  assert.ok(pan.classList.contains('on'));
  assert.equal(doc.querySelector('#spEv button.on').getAttribute('data-k'), 'packed');
  assert.ok(!doc.getElementById('spCode'), '목록 카드는 번호를 고정');
  assert.ok(!doc.getElementById('spTrk'), '발송이 아니면 운송장 칸 없음');
  doc.getElementById('spW').value = '1.2'; doc.getElementById('spQ').value = '3';
  doc.getElementById('spW').dispatchEvent(new win.Event('input', { bubbles: true }));
  assert.match(doc.getElementById('spTot').textContent, /3\.60 kg/);
  assert.match(doc.getElementById('spPanelRecs').textContent, /DHL 123/);

  // 발송으로 바꾸면 운송사 · 운송장 칸, 운송장 없으면 보내지 않음
  click(win, doc.querySelector('#spEv [data-k="shipped"]')); await tick();
  assert.ok(doc.getElementById('spTrk')); assert.equal(doc.getElementById('spW').value, '1.2', '바꿔도 입력값 유지');
  const nPost = posts(calls).length;
  click(win, doc.getElementById('spSend')); await tick();
  assert.equal(posts(calls).length, nPost, '운송장 없으면 전송 안 함');
  assert.match(doc.getElementById('spPanelBody').textContent, /운송장 번호가 필요/);
  // 기타 운송사
  const car = doc.getElementById('spCar'); car.value = '__other'; car.dispatchEvent(new win.Event('change', { bubbles: true })); await tick();
  doc.getElementById('spCarO').value = 'Tres Guerras'; doc.getElementById('spTrk').value = 'TG-555';
  click(win, doc.getElementById('spSend')); await tick(80);
  const p = posts(calls).at(-1);
  assert.match(p.url, /\/api\/warehouse\/samples\/records$/);
  assert.equal(p.body.code_kind, 'syd'); assert.equal(p.body.code, '1505033'); assert.equal(p.body.event, 'shipped');
  assert.equal(p.body.carrier, 'Tres Guerras'); assert.equal(p.body.tracking, 'TG-555'); assert.equal(p.body.weight_kg, '1.2'); assert.equal(p.body.qty, '3');
  assert.match(p.body.date, /^\d{4}-\d{2}-\d{2}$/); assert.deepEqual(p.body.photos, []);
  assert.match(doc.getElementById('spPanelBody').textContent, /플랫폼에 반영됐습니다/);
  assert.match(doc.getElementById('spPanelBody').textContent, /사진 1\/2장 전송/);
  assert.match(doc.getElementById('spPanelBody').textContent, /받은 사진이 모자랍니다.*base64_invalido/);
  assert.equal(doc.getElementById('spTrk') ? doc.getElementById('spTrk').value : '', '', '보낸 뒤 운송장 비움');

  click(win, doc.getElementById('spBack')); await tick();
  assert.ok(!pan.classList.contains('on'));

  // 단계 ② → 입고, ④ → 발송
  click(win, doc.querySelectorAll('#spSec .sp-card')[0]); await tick();
  assert.equal(doc.querySelector('#spEv button.on').getAttribute('data-k'), 'received');
  click(win, doc.getElementById('spBack')); await tick();
  click(win, doc.querySelectorAll('#spSec .sp-card')[2]); await tick();
  assert.equal(doc.querySelector('#spEv button.on').getAttribute('data-k'), 'shipped');
  click(win, doc.getElementById('spBack')); await tick();
  assert.deepEqual(errors, []);
});

test('④ 번호 입력 · 새 샘플 · 결과 문구', opts, async () => {
  const { win, doc, calls, errors } = await boot('ko', { post: { ok: true,
    record: { id: 21, ref: 'ERP-WS-21', code_kind: 'oe', code: '77777-AAA', event: 'received', push_status: 'pending', last_error: '플랫폼 연결 실패', photo_ids: [] },
    push: { status: 'pending', error: 'network' } } });
  const fi = doc.getElementById('spFind');
  fi.value = '4056a043';
  fi.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); await tick();
  assert.match(doc.getElementById('spPanelBody').querySelector('.sp-ph').textContent, /OE 4056A043/, '목록에 있는 번호 → 그 카드');
  click(win, doc.getElementById('spBack')); await tick();

  const fi2 = doc.getElementById('spFind'); fi2.value = '1234567';
  fi2.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); await tick();
  assert.equal(doc.querySelector('#spKind button.on').getAttribute('data-k'), 'syd', '숫자만 → SYD');
  assert.equal(doc.getElementById('spCode').value, '1234567');
  click(win, doc.querySelector('#spKind [data-k="oe"]')); await tick();
  doc.getElementById('spCode').value = '77777-aaa';
  click(win, doc.getElementById('spSend')); await tick(80);
  const p = posts(calls).at(-1);
  assert.equal(p.body.code_kind, 'oe'); assert.equal(p.body.code, '77777-aaa'); assert.equal(p.body.event, 'received');
  assert.match(doc.getElementById('spPanelBody').textContent, /ERP에 저장했습니다/);
  assert.match(doc.getElementById('spPanelBody').textContent, /플랫폼 연결 실패/);
  assert.equal(win.__WH__.spGuessKind('CB0811'), 'code'); assert.equal(win.__WH__.spGuessKind('54500-BCAA0'), 'oe');
  assert.deepEqual(errors, []);
});

test('③ 오류 응답 · 400 · 사진', opts, async () => {
  const { win, doc, calls } = await boot('ko', { post: { error: 'bad_weight' } });
  // fetch 400 흉내: post 응답을 ok:false 로
  const orig = win.fetch;
  win.fetch = async (u, o) => { const r = await orig(u, o); if (o && o.method === 'POST' && /records$/.test(String(u))) return { ok: false, status: 400, json: r.json }; return r; };
  click(win, doc.querySelectorAll('#spSec .sp-card')[0]); await tick();
  // 사진 3장 상한: 미리 2장 넣고 렌더 → 추가칸 유지, 3장이면 사라짐
  win.__WH__.SP.photos.push('data:image/jpeg;base64,AAAA', 'data:image/jpeg;base64,BBBB'); win.__WH__.spOpen && 0;
  doc.querySelector('#spEv [data-k="received"]').dispatchEvent(new win.MouseEvent('click', { bubbles: true })); await tick();
  assert.equal(doc.querySelectorAll('.sp-th').length, 2); assert.ok(doc.getElementById('spFile'));
  win.__WH__.SP.photos.push('data:image/jpeg;base64,CCCC');
  doc.querySelector('#spEv [data-k="received"]').dispatchEvent(new win.MouseEvent('click', { bubbles: true })); await tick();
  assert.ok(!doc.getElementById('spFile'), '3장이면 추가 칸 없음');
  click(win, doc.querySelector('.sp-th button')); await tick();
  assert.equal(doc.querySelectorAll('.sp-th').length, 2);
  click(win, doc.getElementById('spSend')); await tick(80);
  assert.equal(posts(calls).at(-1).body.photos.length, 2);
  assert.match(doc.getElementById('spPanelBody').textContent, /무게를 확인하세요/);
});

test('⑤ 보낸 기록 탭', opts, async () => {
  const { win, doc, calls, errors } = await boot('ko');
  click(win, doc.querySelector('[data-sp="tab-recs"]')); await tick(80);
  const rows = doc.querySelectorAll('#spSec tr[data-rec]');
  assert.equal(rows.length, 4);
  assert.match(rows[0].textContent, /✅ ③ 반영/);
  assert.match(rows[1].textContent, /새 샘플 생성/);
  assert.match(rows[2].textContent, /⏳ 대기 · 2회 시도/); assert.match(rows[2].textContent, /지금 보내기/);
  assert.match(rows[3].textContent, /❌ 오류/); assert.match(rows[3].textContent, /codigo_invalido/); assert.match(rows[3].textContent, /다시 보내기/);
  assert.ok(!rows[0].querySelector('[data-sp="resend"]'), '반영된 건은 버튼 없음');
  assert.match(rows[0].textContent, /사진 2\/2장 전송 · 새로 2/); assert.ok(!rows[0].querySelector('[data-sp="rephoto"]'), '다 받았으면 버튼 없음');
  assert.match(rows[1].textContent, /사진 전송 결과 없음/);
  click(win, rows[1].querySelector('[data-sp="rephoto"]')); await tick(80);
  assert.deepEqual(posts(calls).find((c) => /\/12\/resend/.test(c.url)).body, { photos_only: true });
  assert.ok(calls.some((c) => c.alert && /사진/.test(c.alert)));
  click(win, doc.querySelectorAll('#spSec tr[data-rec]')[3].querySelector('[data-sp="resend"]')); await tick(80);   // 다시 그려졌으니 새로 찾는다
  const rs = posts(calls).find((c) => /\/14\/resend/.test(c.url));
  assert.deepEqual(rs.body, { code: 'CQ0101', code_kind: 'oe' });
  click(win, doc.querySelectorAll('#spSec tr[data-rec]')[2].querySelector('[data-sp="resend"]')); await tick(80);
  assert.deepEqual(posts(calls).find((c) => /\/13\/resend/.test(c.url)).body, {}, '대기 건은 묻지 않고 보냄');
  click(win, doc.querySelectorAll('#spSec tr[data-rec]')[2].querySelector('[data-sp="remove"]')); await tick(80);
  assert.ok(posts(calls).some((c) => /\/13\/remove/.test(c.url)));
  click(win, doc.querySelectorAll('#spSec tr[data-rec]')[0].querySelector('[data-sp="photos"]')); await tick(80);
  assert.ok(doc.getElementById('spView').classList.contains('on'));
  assert.equal(doc.getElementById('spViewN').textContent, '1 / 2');
  assert.equal(doc.getElementById('spViewImg').getAttribute('src'), 'data:image/jpeg;base64,AAAA');
  // 상태 필터 · 검색
  const st = doc.getElementById('spRecSt'); st.value = 'error'; st.dispatchEvent(new win.Event('change', { bubbles: true })); await tick();
  assert.ok(calls.some((c) => /records\?days=30&status=error/.test(c.url || '')));
  const q = doc.getElementById('spRecQ'); q.value = 'dhl 1';
  q.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); await tick();
  assert.ok(calls.some((c) => /code=dhl%201/.test(c.url || '')));
  assert.deepEqual(errors, []);
});

test('① 키 없음 · 목록 오류 안내', opts, async () => {
  let r = await boot('ko', { enabled: false, list: { enabled: false, ok: false, error: 'no_key', items: [] } });
  assert.match(r.doc.getElementById('spSec').textContent, /플랫폼 연동 키가 아직 없습니다/);
  r = await boot('ko', { list: { enabled: true, ok: false, error: 'key_invalid', items: [] } });
  assert.match(r.doc.getElementById('spSec').textContent, /CLAVE_INVALIDA/);
});

test('⑥ 스페인어 — 샘플 칸 · 패널에 한글 없음', opts, async () => {
  const { win, doc, errors } = await boot('es');
  const hangul = /[가-힣]/;
  const sec = doc.getElementById('spSec');
  assert.ok(!hangul.test(sec.textContent), sec.textContent.match(/.{0,20}[가-힣]+.{0,20}/));
  assert.match(sec.textContent, /Muestras \(Plataforma\)/);
  const ph = doc.getElementById('spFind').getAttribute('placeholder'); assert.ok(!hangul.test(ph));
  click(win, sec.querySelectorAll('.sp-card')[2]); await tick();
  const body = doc.getElementById('spPanelBody');
  assert.ok(!hangul.test(body.textContent), body.textContent.match(/.{0,20}[가-힣]+.{0,20}/));
  assert.ok(!hangul.test(doc.getElementById('spBack').textContent));
  assert.match(body.textContent, /Número de guía/);
  click(win, doc.getElementById('spBack')); await tick();
  click(win, doc.querySelector('[data-sp="tab-recs"]')); await tick(80);
  // 서버가 준 last_error(한국어) 외에는 스페인어
  const t = doc.getElementById('spSec').textContent.replace('플랫폼 연결 실패', '');
  assert.ok(!hangul.test(t), t.match(/.{0,20}[가-힣]+.{0,20}/));
  assert.deepEqual(errors, []);
});
