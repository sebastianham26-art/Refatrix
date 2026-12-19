// =====================================================================
// meta_msgr_view.test.mjs — 1219d · Facebook 대화 사진 보기 + Ctrl+V(화면 캡처) 붙여 보내기
//   A. 순수 — shapeThread 글 없는 메시지 fmid · mergeConversation 같은 Meta id 끼리 합침 · shapeAttachments
//   B. 실제 서버 + PostgreSQL — GET fb-media(목록 · 바이트) · 그 대화의 메시지만 · 잘못된 id · 권한 · 보낸 사진 fmid
//   C. 화면(jsdom) — 대화 사진 표시 · Ctrl+V → 미리보기 → 보내기 · 취소 · 글 붙여넣기는 그대로
//   실행: TEST_PG_URL=postgres://... node --test test/meta_msgr_view.test.mjs
// =====================================================================
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const PG = process.env.TEST_PG_URL || '';
if (PG) process.env.DATABASE_URL = PG;
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-msgr-view';
for (const k of ['META_ASSIGN_WORKER', 'META_REPLY_WORKER', 'META_LEADS_WA_LIVE', 'META_LEADS_AUTO', 'META_ASK_WORKER', 'META_AZ_WORKER']) process.env[k] = '0';
process.env.META_PAGE_TOKEN = process.env.META_PAGE_TOKEN || 'PAGE_TOK_TEST';

test('A. 순수 — fmid · 합치기 · 첨부 모양', async () => {
  const { shapeThread } = await import('../src/metaLeads.js');
  const { mergeConversation } = await import('../src/leadPortal.js');
  const { shapeAttachments } = await import('../src/metaMsgrMedia.js');
  const t = shapeThread({ id: 'c1', participants: { data: [{ id: 'P' }, { id: 'U1', name: 'Rafa' }] }, messages: { data: [
    { id: 'm_a', created_time: '2026-12-19T15:00:00Z', from: { id: 'U1' }, message: 'hola' },
    { id: 'm_b', created_time: '2026-12-19T15:01:00Z', from: { id: 'U1' }, message: '' },
    { id: 'm_c', created_time: '2026-12-19T15:02:00Z', from: { id: 'P' }, message: '' }] } }, 'messenger', { id: 'P' });
  assert.equal(t.messages[0].fmid, undefined, '글 있는 메시지는 fmid 없음');
  assert.equal(t.messages[1].fmid, 'm_b'); assert.equal(t.messages[2].fmid, 'm_c'); assert.equal(t.messages[2].me, true);
  // 같은 Meta id → 하나로(우리가 보낸 사진 라벨이 붙음) · 웹훅으로만 온 손님 사진도 fmid
  const merged = mergeConversation(t.messages, [
    { direction: 'out', source: 'staff', text: '📷 nissan.png', at: '2026-12-19T15:02:30Z', mid: 'm_c', staff: 'U' },
    { direction: 'in', source: 'customer', text: '[adjunto]', at: '2026-12-19T15:05:00Z', mid: 'm_d' },
    { direction: 'in', source: 'customer', text: 'otra', at: '2026-12-19T15:06:00Z', mid: 'm_e' }]);
  assert.equal(merged.length, 5, JSON.stringify(merged));
  const c = merged.find((m) => m.fmid === 'm_c'); assert.equal(c.text, '📷 nissan.png'); assert.equal(c.src, 'staff');
  assert.equal(merged.find((m) => m.fmid === 'm_d').live, true);
  assert.equal(merged.find((m) => m.text === 'otra').fmid, undefined, '글 메시지엔 fmid 안 붙임');
  assert.deepEqual(shapeAttachments({ attachments: { data: [
    { mime_type: 'image/jpeg', name: 'a.jpg', image_data: { url: 'https://cdn/a', preview_url: 'https://cdn/ap' } },
    { mime_type: 'application/pdf', name: 'c.pdf', file_url: 'https://cdn/c' },
    { mime_type: 'video/mp4', video_data: { url: 'https://cdn/v' } }, { mime_type: 'x' }] } }).map((x) => [x.i, x.kind, x.url]),
  [[0, 'image', 'https://cdn/a'], [1, 'file', 'https://cdn/c'], [2, 'video', 'https://cdn/v']]);
  assert.deepEqual(shapeAttachments({ sticker: 'https://cdn/s' }).map((x) => x.kind), ['image']);
});

test('B. 실제 서버 + PostgreSQL', { skip: !PG && 'TEST_PG_URL 없음' }, async (t) => {
  const { query, pool } = await import('../src/db.js');
  after(async () => { await pool.end().catch(() => {}); setTimeout(() => process.exit(process.exitCode || 0), 6000).unref(); });
  const { buildApp } = await import('../src/server.js');
  const M = await import('../src/metaLeads.js'); const MP = await import('../src/metaPageMsgs.js'); const MM = await import('../src/metaMsgrMedia.js');
  const app = buildApp(); await app.ready(); t.after(() => app.close());
  const graph = [];
  M.setMetaFetch(async (url) => { graph.push(url);
    if (/\/m_img\?fields=sticker,attachments/.test(url)) return { ok: true, status: 200, json: { attachments: { data: [{ mime_type: 'image/png', name: 'foto.png', image_data: { url: 'https://cdn.test/img1' } }, { mime_type: 'application/pdf', name: 'cat.pdf', file_url: 'https://cdn.test/pdf1' }] } } };
    if (/\/m_live\?fields=/.test(url)) return { ok: true, status: 200, json: { attachments: { data: [{ mime_type: 'image/jpeg', image_data: { url: 'https://cdn.test/live' } }] } } };
    if (/\/m_gone\?fields=/.test(url)) return { ok: false, status: 400, json: { error: { code: 100, message: 'Unsupported get request' } } };
    return { ok: true, status: 200, json: { id: '1', name: 'CTR', access_token: 'PAGE_TOKEN' } }; });
  const dl = [];
  MM.setMsgrBytesFetch(async (url) => { dl.push(url); return { ok: true, status: 200, mime: 'image/png', bytes: Buffer.from('PNGDATA-' + url) }; });
  MP.setMessengerPost(async () => ({ ok: true, status: 200, json: { message_id: 'm_sent_' + Date.now() } }));
  t.after(() => { M.setMetaFetch(null); MM.setMsgrBytesFetch(null); MP.setMessengerPost(null); MM.resetMsgrMediaCache(); });
  const one = async (sql, a) => (await query(sql, a)).rows[0];
  const SFX = Date.now().toString(36).slice(-5);
  const mk = async (role) => { const u = await one(`INSERT INTO users (name, role, pin_hash, login_id) VALUES ($1,$2,'x',$3) RETURNING id`, [role + SFX, role, role + 'mv' + SFX]);
    return { authorization: 'Bearer ' + app.jwt.sign({ sub: Number(u.id), role }) }; };
  const H = await mk('director'); const HW = await mk('warehouse');
  const th = async (n, msgs, platform = 'messenger') => Number((await one(
    `INSERT INTO meta_threads (platform, thread_id, user_id, name, first_at, last_at, messages, customer_text, in_count, msg_count, status)
     VALUES ($1,$2,$3,'Rafa',now(),now(),$4::jsonb,'x',1,1,'nuevo') RETURNING id`, [platform, 'mv' + n + SFX, 'psmv' + n + SFX, JSON.stringify(msgs)])).id);
  const A = await th('a', [{ at: '2026-12-19T15:00:00Z', me: false, text: '', fmid: 'm_img' }, { at: '2026-12-19T15:01:00Z', me: false, text: '', fmid: 'm_gone' }]);
  const Bt = await th('b', [{ at: '2026-12-19T15:00:00Z', me: false, text: '', fmid: 'm_other' }]);
  await query(`DELETE FROM meta_page_messages WHERE mid='m_live'`);
  await query(`INSERT INTO meta_page_messages (psid, mid, direction, source, text, at) VALUES ($1,'m_live','in','customer','[adjunto]',now())`, ['psmva' + SFX]);
  const get = (u, h = H) => app.inject({ method: 'GET', url: u, headers: h });

  let r = await get(`/api/meta-leads/${A}/fb-media/m_img`);
  assert.equal(r.statusCode, 200, r.body);
  assert.deepEqual(r.json().items, [{ i: 0, kind: 'image', mime: 'image/png', name: 'foto.png' }, { i: 1, kind: 'file', mime: 'application/pdf', name: 'cat.pdf' }]);
  assert.ok(!r.body.includes('cdn.test'), 'CDN 주소는 화면에 안 넘김');
  r = await get(`/api/meta-leads/${A}/fb-media/m_img/0`);
  assert.equal(r.statusCode, 200); assert.equal(r.headers['content-type'], 'image/png'); assert.equal(r.body, 'PNGDATA-https://cdn.test/img1');
  assert.match(r.headers['cache-control'], /private/);
  r = await get(`/api/meta-leads/${A}/fb-media/m_img/1`); assert.equal(r.headers['content-type'], 'application/pdf'); assert.equal(r.body, 'PNGDATA-https://cdn.test/pdf1');
  assert.equal(graph.filter((u) => u.includes('/m_img?')).length, 1, '첨부 목록은 10분 기억');
  assert.equal((await get(`/api/meta-leads/${A}/fb-media/m_img/5`)).statusCode, 404);
  // 웹훅으로만 받은 손님 사진
  r = await get(`/api/meta-leads/${A}/fb-media/m_live/0`); assert.equal(r.statusCode, 200); assert.equal(r.body, 'PNGDATA-https://cdn.test/live');
  // 지워짐 · 다른 대화의 메시지 · 잘못된 id · 권한
  assert.equal((await get(`/api/meta-leads/${A}/fb-media/m_gone`)).statusCode, 502);
  assert.equal((await get(`/api/meta-leads/${A}/fb-media/m_other`)).json().error, 'not_in_thread');
  assert.equal((await get(`/api/meta-leads/${Bt}/fb-media/m_img`)).statusCode, 404);
  assert.equal((await get(`/api/meta-leads/${A}/fb-media/${encodeURIComponent('bad id!')}`)).statusCode, 400);
  assert.equal((await get(`/api/meta-leads/${A}/fb-media/m_img`, HW)).statusCode, 403);
  const W = await th('w', [], 'whatsapp');
  assert.equal((await get(`/api/meta-leads/${W}/fb-media/m_img`)).statusCode, 409);
  // 보낸 사진 → fmid 가 붙어 바로 화면에서 볼 수 있음 · 대화 열기에서도 하나로
  r = await app.inject({ method: 'POST', url: `/api/meta-leads/${A}/messenger-media`, headers: H, payload: { mime: 'image/png', name: 'captura.png', data_b64: Buffer.from('x').toString('base64') } });
  assert.equal(r.statusCode, 200, r.body); const fm = r.json().messages[0].fmid; assert.match(fm, /^m_sent_/);
  r = await get(`/api/meta-leads/${A}`); assert.equal(r.statusCode, 200, r.body);
  const ms = r.json().messages; assert.ok(ms.some((m) => m.fmid === fm && m.text === '📷 captura.png')); assert.ok(ms.some((m) => m.fmid === 'm_live'));
  assert.equal((await get(`/api/meta-leads/${A}/fb-media/${fm}`)).statusCode, 200 /* m_sent_ → 기본 답(첨부 0개) */);
});

// ───── C. 화면 ─────
const here = dirname(fileURLToPath(import.meta.url));
const MTL = resolve(here, '..', '..', 'refatrix-metaleads.html');
let JSDOM = null;
try { ({ JSDOM } = await import('jsdom')); } catch { /* skip */ }
const tick = (ms = 250) => new Promise((r) => setTimeout(r, ms));
test('C. 화면 — 사진 보기 · Ctrl+V (jsdom)', { skip: (!JSDOM || !existsSync(MTL)) && 'jsdom 없음' }, async () => {
  const calls = []; let blobN = 0;
  const LEAD = { id: 5, platform: 'messenger', name: 'Rafa', status: 'contactado', msg_count: 3, messages: [
    { at: '2026-12-19T15:00:00Z', me: false, text: 'Nissan versa 2016' },
    { at: '2026-12-19T15:01:00Z', me: false, text: '', fmid: 'm_in1' },
    { at: '2026-12-19T15:02:00Z', me: true, text: '📷 nissan versa 2018.png', fmid: 'm_out1', src: 'staff', by: 'U', live: true }] };
  const dom = new JSDOM(readFileSync(MTL, 'utf-8').replace(/<script src="https:\/\/cdn[^>]+><\/script>/, ''), {
    runScripts: 'dangerously', url: 'https://example.test/refatrix-metaleads.html',
    beforeParse(w) {
      w.sessionStorage.setItem('refatrix_session', JSON.stringify({ token: 'T', api: 'https://api.test', user: { name: 'U', role: 'director' } }));
      w.alert = () => {}; w.confirm = () => true; w.scrollTo = () => {}; w.HTMLElement.prototype.scrollIntoView = () => {};
      w.URL.createObjectURL = () => 'blob:t' + (++blobN); w.URL.revokeObjectURL = () => {};
      w.fetch = async (u0, opt = {}) => {
        const u = String(u0); const method = opt.method || 'GET'; const body = opt.body ? JSON.parse(opt.body) : null; calls.push({ u, method, body });
        const json = (d, s = 200) => ({ ok: s < 400, status: s, json: async () => d, blob: async () => new w.Blob(['x']) });
        if (/\/fb-media\/m_in1$/.test(u)) return json({ items: [{ i: 0, kind: 'image', mime: 'image/jpeg' }, { i: 1, kind: 'file', name: 'cat.pdf' }] });
        if (/\/fb-media\/m_out1$/.test(u)) return json({ items: [{ i: 0, kind: 'image', mime: 'image/png' }] });
        if (/\/fb-media\/m_[a-z0-9]+\/\d$/.test(u)) return json({});
        if (u.endsWith('/api/meta-leads/5/messenger-media')) return json({ ok: true, caption_error: null, messages: [{ at: '2026-12-19T16:00:00Z', me: true, text: '📷 ' + body.name, src: 'staff', by: 'U', live: true, fmid: 'm_new' }] });
        if (u.endsWith('/api/meta-leads/5')) return json(LEAD);
        if (u.includes('/api/meta-leads/status')) return json({ configured: true, migrated: true, page_id: '1', page: { name: 'CTR' }, counts: { total: 1 }, ai: {}, match: {}, states: [] });
        if (u.includes('/api/meta-leads/list')) return json({ items: [{ id: 5, platform: 'messenger', name: 'Rafa', status: 'contactado', last_mx: '2026-12-19 09:00', first_mx: '2026-12-19' }], stock: {} });
        return json({ items: [], people: [], team: {}, daily: [] });
      };
    },
  });
  const w = dom.window, d = w.document;
  await new Promise((r) => { if (d.readyState === 'complete') r(); else w.addEventListener('load', r); }); await tick(800);
  assert.match(d.title, /mtl-1219d/);
  d.querySelector('#lTable tr[data-id="5"]').dispatchEvent(new w.MouseEvent('click', { bubbles: true })); await tick(500);
  const chat = d.getElementById('oChat');
  const imgs = chat.querySelectorAll('.fbm img.wm'); assert.equal(imgs.length, 2, chat.innerHTML.slice(0, 600));
  assert.ok(chat.querySelector('.fbm a.wdoc') && /cat\.pdf/.test(chat.querySelector('.fbm a.wdoc').textContent));
  assert.ok(!/\(첨부\/스티커\)/.test(chat.textContent)); assert.match(chat.textContent, /nissan versa 2018\.png/); assert.ok(!/📷 nissan/.test(chat.textContent));
  assert.ok(calls.some((c) => c.u.endsWith('/fb-media/m_in1/0')));
  assert.match(d.getElementById('oText').placeholder, /Ctrl\+V/);

  // Ctrl+V 화면 캡처 → 미리보기 → 보내기
  const ta = d.getElementById('oText'); ta.value = 'Esta es la pieza';
  const paste = (items) => { const ev = new w.Event('paste', { bubbles: true, cancelable: true }); Object.defineProperty(ev, 'clipboardData', { value: { items } }); ta.dispatchEvent(ev); return ev; };
  const png = new w.File([new Uint8Array([137, 80, 78, 71])], 'image.png', { type: 'image/png' });
  const tev = paste([{ kind: 'string', type: 'text/plain', getAsFile: () => null }]); assert.equal(tev.defaultPrevented, false, '글 붙여넣기는 그대로');
  assert.ok(!d.getElementById('oPaste'));
  const ev = paste([{ kind: 'file', type: 'image/png', getAsFile: () => png }]); await tick(150);
  assert.equal(ev.defaultPrevented, true);
  const box = d.getElementById('oPaste'); assert.ok(box, '미리보기'); assert.ok(box.querySelector('img')); assert.match(box.textContent, /captura-\d{8}-\d{6}\.png/);
  d.getElementById('oPasteCancel').click(); assert.ok(!d.getElementById('oPaste'), '취소');
  paste([{ kind: 'file', type: 'image/png', getAsFile: () => png }]); await tick(150);
  d.getElementById('oPasteSend').click(); await tick(400);
  const post = calls.find((c) => c.method === 'POST' && c.u.endsWith('/messenger-media'));
  assert.ok(post, '보냄'); assert.equal(post.body.mime, 'image/png'); assert.match(post.body.name, /^captura-\d{8}-\d{6}\.png$/); assert.equal(post.body.caption, 'Esta es la pieza');
  assert.ok(!d.getElementById('oPaste'), '보낸 뒤 미리보기 닫힘');
  assert.ok(!calls.some((c) => c.u.includes('/fb-media/m_new')), '보낸 사진은 내 화면 사진으로 바로(다시 받지 않음)');
  assert.equal(d.getElementById('oChat').querySelectorAll('.fbm img.wm').length, 3);
  w.close();
});
