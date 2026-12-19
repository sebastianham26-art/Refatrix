// =====================================================================
// meta_msgr_media.test.mjs — 1216 · Meta 광고 문의 Facebook(Messenger) 사진 · PDF 보내기(답장 칸 📎)
//   B. 실제 서버 + PostgreSQL — 첨부 업로드(image/file) · 글은 첨부 뒤 · 창 밖 → HUMAN_AGENT · 댓글 대화 → 글 먼저 · 형식 · 크기 · 권한
//   C. 화면(jsdom) — 📎 → 파일 → 보내기 본문(mime · name · caption · base64) · 대화에 표시
//   실행: TEST_PG_URL=postgres://... node --test test/meta_msgr_media.test.mjs
// =====================================================================
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const PG = process.env.TEST_PG_URL || '';
if (PG) process.env.DATABASE_URL = PG;
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-msgr-media';
process.env.META_ASSIGN_WORKER = '0'; process.env.META_REPLY_WORKER = '0'; process.env.META_LEADS_WA_LIVE = '0'; process.env.META_LEADS_AUTO = '0';
process.env.META_PAGE_TOKEN = process.env.META_PAGE_TOKEN || 'PAGE_TOK_TEST';

test('B. 실제 서버 + PostgreSQL', { skip: !PG && 'TEST_PG_URL 없음' }, async (t) => {
  const { query, pool } = await import('../src/db.js');
  after(async () => { await pool.end().catch(() => {}); setTimeout(() => process.exit(process.exitCode || 0), 6000).unref(); });
  const { buildApp } = await import('../src/server.js');
  const M = await import('../src/metaLeads.js'); const MP = await import('../src/metaPageMsgs.js');
  const app = buildApp(); await app.ready(); t.after(() => app.close());
  M.setMetaFetch(async () => ({ ok: true, status: 200, json: { id: '1', name: 'CTR', access_token: 'PAGE_TOKEN' } }));
  const sent = []; let failNext = null;
  MP.setMessengerPost(async (url, body) => { sent.push(body);
    if (failNext && failNext.n-- > 0) return { ok: false, status: 400, json: { error: failNext.e } };
    return { ok: true, status: 200, json: { message_id: 'mm_' + sent.length + '_' + Date.now() } }; });
  t.after(() => { M.setMetaFetch(null); MP.setMessengerPost(null); });
  const one = async (sql, a) => (await query(sql, a)).rows[0];
  const SFX = Date.now().toString(36).slice(-5);
  const u = await one(`INSERT INTO users (name, role, pin_hash, login_id) VALUES ($1,'director','x',$2) RETURNING id`, ['Dir ' + SFX, 'dirmm' + SFX]);
  const H = { authorization: 'Bearer ' + app.jwt.sign({ sub: Number(u.id), role: 'director' }) };
  const w = await one(`INSERT INTO users (name, role, pin_hash, login_id) VALUES ($1,'warehouse','x',$2) RETURNING id`, ['Wh ' + SFX, 'whmm' + SFX]);
  const HW = { authorization: 'Bearer ' + app.jwt.sign({ sub: Number(w.id), role: 'warehouse' }) };
  const th = async (n, msgs = [{ at: '2026-12-16T15:00:00Z', me: false, text: 'precio horquilla' }], platform = 'messenger') => Number((await one(
    `INSERT INTO meta_threads (platform, thread_id, user_id, name, first_at, last_at, messages, customer_text, in_count, msg_count, status)
     VALUES ($1,$2,$3,'Eli Cruz',now(),now(),$4::jsonb,'x',1,1,'nuevo') RETURNING id`, [platform, 'mm' + n + SFX, 'psmm' + n + SFX, JSON.stringify(msgs)])).id);
  const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex').toString('base64');
  const post = (id, body, h = H) => app.inject({ method: 'POST', url: `/api/meta-leads/${id}/messenger-media`, payload: body, headers: h });

  const A = await th('a');
  let r = await post(A, { mime: 'image/png', name: 'horquilla.png', caption: 'Esta es la pieza CQ0277L', data_b64: PNG });
  assert.equal(r.statusCode, 200, r.body);
  assert.equal(sent.length, 2, '사진 + 글');
  assert.deepEqual(sent[0].message, { attachment: { type: 'image', payload: { is_reusable: false } } });
  assert.equal(sent[0].recipient.id, 'psmma' + SFX); assert.equal(sent[0].messaging_type, 'RESPONSE');
  assert.deepEqual(sent[0].filedata, { name: 'horquilla.png', mime: 'image/png', size: 16 });
  assert.equal(sent[1].message.text, 'Esta es la pieza CQ0277L');
  const b = r.json(); assert.deepEqual(b.messages.map((m) => m.text), ['📷 horquilla.png', 'Esta es la pieza CQ0277L']);
  assert.equal(b.caption_error, null);
  const rows = (await query(`SELECT text, source FROM meta_page_messages WHERE psid=$1 ORDER BY id`, ['psmma' + SFX])).rows;
  assert.deepEqual(rows.map((x) => x.text), ['📷 horquilla.png', 'Esta es la pieza CQ0277L']);
  assert.equal((await one(`SELECT status FROM meta_threads WHERE id=$1`, [A])).status, 'contactado');

  // PDF → file · 글 없음
  sent.length = 0;
  r = await post(A, { mime: 'application/pdf', name: 'catalogo.pdf', data_b64: Buffer.from('%PDF-1.4 test').toString('base64') });
  assert.equal(r.statusCode, 200, r.body); assert.equal(sent.length, 1); assert.equal(sent[0].message.attachment.type, 'file');
  assert.equal(r.json().messages[0].text, '📄 catalogo.pdf');

  // 창 밖 → HUMAN_AGENT 한 번 더
  sent.length = 0; failNext = { n: 1, e: { code: 10, message: '(#10) This message is sent outside of allowed window.' } };
  r = await post(A, { mime: 'image/jpeg', name: 'x.jpg', data_b64: PNG });
  assert.equal(r.statusCode, 200, r.body); assert.equal(sent.length, 2); assert.equal(sent[1].tag, 'HUMAN_AGENT'); assert.equal(sent[1].messaging_type, 'MESSAGE_TAG');

  // 댓글로 생긴 대화 + 창 밖 → 글 먼저
  const C = await th('c', [{ at: '2026-12-16T15:00:00Z', me: false, text: 'Ver comentario https://www.facebook.com/x?comment_id=123456789&post_id=55_66' }]);
  failNext = { n: 2, e: { code: 10, message: '(#10) outside of allowed window' } };
  r = await post(C, { mime: 'image/png', name: 'x.png', data_b64: PNG });
  assert.equal(r.statusCode, 409); assert.equal(r.json().error, 'comment_text_first');

  // 형식 · 크기 · 플랫폼 · 권한
  assert.equal((await post(A, { mime: 'image/gif', name: 'x.gif', data_b64: PNG })).json().error, 'bad_media_type');
  assert.equal((await post(A, { mime: 'image/png', name: 'big.png', data_b64: Buffer.alloc(8 * 1024 * 1024 + 1).toString('base64') })).json().error, 'image_too_large');
  const W = await th('w', undefined, 'whatsapp');
  assert.equal((await post(W, { mime: 'image/png', name: 'x.png', data_b64: PNG })).statusCode, 409);
  assert.equal((await post(A, { mime: 'image/png', name: 'x.png', data_b64: PNG }, HW)).statusCode, 403);
});

// ───── C. 화면 ─────
const here = dirname(fileURLToPath(import.meta.url));
const MTL = resolve(here, '..', '..', 'refatrix-metaleads.html');
let JSDOM = null;
try { ({ JSDOM } = await import('jsdom')); } catch { /* skip */ }
const tick = (ms = 250) => new Promise((r) => setTimeout(r, ms));
test('C. 화면 — Facebook 답장 칸 📎 (jsdom)', { skip: (!JSDOM || !existsSync(MTL)) && 'jsdom 없음' }, async () => {
  const calls = [];
  const LEAD = { id: 5, platform: 'messenger', name: 'Eli Cruz', status: 'nuevo', messages: [{ at: '2026-12-16T15:00:00Z', me: false, text: 'precio horquilla rogue' }], portal: null, items: [] };
  const dom = new JSDOM(readFileSync(MTL, 'utf-8').replace(/<script src="https:\/\/cdn[^>]+><\/script>/, ''), {
    runScripts: 'dangerously', url: 'https://example.test/refatrix-metaleads.html',
    beforeParse(w) {
      w.sessionStorage.setItem('refatrix_session', JSON.stringify({ token: 'T', api: 'https://api.test', user: { name: 'U', role: 'director' } }));
      w.alert = () => {}; w.confirm = () => true; w.scrollTo = () => {}; w.HTMLElement.prototype.scrollIntoView = () => {};
      w.fetch = async (u0, opt = {}) => {
        const u = String(u0); const method = opt.method || 'GET'; const body = opt.body ? JSON.parse(opt.body) : null; calls.push({ u, method, body });
        const json = (d, s = 200) => ({ ok: s < 400, status: s, json: async () => d });
        if (u.endsWith('/api/meta-leads/5/messenger-media')) return json({ ok: true, caption_error: null, messages: [{ at: '2026-12-16T16:00:00Z', me: true, text: '📷 foto.png', src: 'staff', by: 'U' }, { at: '2026-12-16T16:00:00Z', me: true, text: 'Esta es', src: 'staff', by: 'U' }] });
        if (u.endsWith('/api/meta-leads/5')) return json(LEAD);
        if (u.includes('/api/meta-leads/status')) return json({ configured: true, migrated: true, page_id: '1', page: { name: 'CTR' }, counts: { total: 1 }, ai: {}, match: {}, states: [] });
        if (u.includes('/api/meta-leads/list')) return json({ items: [{ id: 5, platform: 'messenger', name: 'Eli Cruz', status: 'nuevo', last_mx: '2026-12-16 09:00', first_mx: '2026-12-16' }], stock: {} });
        return json({});
      };
    },
  });
  const w = dom.window, d = w.document;
  await new Promise((r) => { if (d.readyState === 'complete') r(); else w.addEventListener('load', r); }); await tick(600);
  assert.match(d.title, /mtl-1219c/);
  d.querySelector('#lTable tr[data-id="5"]').dispatchEvent(new w.MouseEvent('click', { bubbles: true })); await tick(400);
  assert.ok(d.getElementById('oFbAttach'), '📎 단추'); assert.equal(d.getElementById('oFbFile').getAttribute('accept'), 'image/jpeg,image/png,application/pdf');
  d.getElementById('oText').value = 'Esta es';
  const inp = d.getElementById('oFbFile');
  const file = new w.File([new Uint8Array([137, 80, 78, 71])], 'foto.png', { type: 'image/png' });
  Object.defineProperty(inp, 'files', { value: [file], configurable: true });
  inp.dispatchEvent(new w.Event('change', { bubbles: true })); await tick(400);
  const c = calls.find((x) => x.u.endsWith('/messenger-media'));
  assert.ok(c, '보냄'); assert.equal(c.body.mime, 'image/png'); assert.equal(c.body.name, 'foto.png'); assert.equal(c.body.caption, 'Esta es'); assert.equal(c.body.data_b64, 'iVBORw==');
  assert.match(d.getElementById('oChat').textContent, /📷 foto\.png/);
  assert.match(d.getElementById('oSendMsg').textContent, /보냈습니다: foto\.png/);
  // 형식 거부(서버 안 부름)
  const n0 = calls.length;
  const inp2 = d.getElementById('oFbFile');   // 보낸 뒤 답장 칸을 새로 그림
  Object.defineProperty(inp2, 'files', { value: [new w.File([new Uint8Array([1])], 'a.gif', { type: 'image/gif' })], configurable: true });
  inp2.dispatchEvent(new w.Event('change', { bubbles: true })); await tick(100);
  assert.equal(calls.length, n0); assert.match(d.getElementById('oSendMsg').textContent, /JPG · PNG 사진이나 PDF/);
  w.close();
});
