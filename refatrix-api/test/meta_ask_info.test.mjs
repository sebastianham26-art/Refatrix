// =====================================================================
// meta_ask_info.test.mjs — 1219 · 「모델만 말한 손님」 부품 · 연식 자동 질문
//   A. 판단(judge) · 문구(askText)
//   B. 실제 서버 + PostgreSQL — 보냄 / 안 보냄(부품 있음 · 직원 답장 · 사진 · 기다림 · 24시간 · 댓글 · 신규 아님) · 한 번만 · 하루 상한 · 끄기 · 설정 API 권한
//      · 보낸 글은 사람 답장 아님(「답장 필요」 그대로) · meta_page_messages source='bot'
//   C. 화면(jsdom) — 배분 탭 설정 칸 · 저장 · 대화의 「자동 질문(ERP)」 표시
//   실행: TEST_PG_URL=postgres://... node --test test/meta_ask_info.test.mjs
// =====================================================================
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const PG = process.env.TEST_PG_URL || '';
if (PG) process.env.DATABASE_URL = PG;
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-meta-ask';
for (const k of ['META_ASSIGN_WORKER', 'META_REPLY_WORKER', 'META_LEADS_WA_LIVE', 'META_LEADS_AUTO', 'META_ASK_WORKER']) process.env[k] = '0';
process.env.META_PAGE_TOKEN = process.env.META_PAGE_TOKEN || 'PAGE_TOK_TEST';

const T0 = new Date('2026-12-19T15:00:00Z');
const at = (min) => new Date(T0.getTime() + min * 60000).toISOString();

test('A. 판단 · 문구', async () => {
  const { judge, askText, ASK_PREFIX } = await import('../src/metaAskInfo.js');
  const { markMetaKinds } = await import('../src/leadPortal.js');
  const { isBotText } = await import('../src/metaLeadsAi.js');
  const conv = (...l) => markMetaKinds(l.map(([min, me, text, extra]) => ({ at: at(min), me, text, ...(extra || {}) })));
  const AD = [0, true, 'META_261215 Hola Rosa, tenemos piezas de suspensión CTR para tu Nissan March. ¿Necesitas rótulas o horquillas nuevas?'];
  let j = judge({}, conv([0, false, 'Soy Particular, Mecánico o Taller y quiero comprar CTR con 15% de descuento'], AD, [1, false, 'march']));
  assert.equal(j.ask, true, JSON.stringify(j)); assert.equal(j.vehicle, 'Nissan March'); assert.equal(j.year_missing, true);
  j = judge({}, conv([0, false, 'tengo un versa 2018'])); assert.equal(j.ask, true); assert.equal(j.vehicle, 'Nissan Versa 2018'); assert.equal(j.year_missing, false);
  assert.equal(judge({}, conv([0, false, 'busco horquilla para march'])).reason, 'has_part');
  assert.equal(judge({ m_parts: 'Rótula' }, conv([0, false, 'march'])).reason, 'has_part', '직원이 고친 부품');
  assert.equal(judge({ ai_parts: 'Buje / cacahuate' }, conv([0, false, 'march'])).reason, 'has_part', 'AI 부품');
  assert.equal(judge({ items: [{ status: 'ok', code: 'CQ1' }] }, conv([0, false, 'march'])).reason, 'has_part', '부품번호 매칭');
  assert.equal(judge({}, conv([0, false, 'hola buenas'])).reason, 'no_vehicle');
  assert.equal(judge({ ai_vehicles: 'Nissan Sentra 2015' }, conv([0, false, 'precio'])).ask, true, 'AI 차종');
  assert.equal(judge({}, conv([0, false, 'march'], [5, true, 'Claro, ¿qué pieza?', { src: 'staff' }])).reason, 'human_replied');
  assert.equal(judge({}, conv([0, false, 'march'], [5, true, 'Hola', { src: 'portal' }])).reason, 'human_replied', '포털 답장도 사람');
  assert.equal(judge({}, conv([0, false, 'march'], [1, false, ''])).reason, 'attachment', '사진 · 첨부');
  assert.equal(judge({}, conv([0, false, 'march'], [2, true, askText({ vehicle: 'Nissan March', year_missing: true }), { src: 'bot', bot: true }], [3, false, 'ok'])).reason, 'already_asked');
  assert.equal(judge({}, conv([0, false, 'march'], [1, true, 'Hola Rosa qué gusto saludarte'], [9, true, 'x', { src: 'staff' }])).reason, 'human_replied');
  const t1 = askText({ vehicle: 'Nissan March', year_missing: true });
  assert.equal(t1, `${ASK_PREFIX}, ¿qué pieza necesita para su Nissan March y de qué año es? (por ejemplo: horquilla, rótula, terminal, bujes o amortiguador)`);
  assert.ok(!/de qué año/.test(askText({ vehicle: 'Nissan March 2019', year_missing: false })));
  assert.ok(isBotText(t1), '봇 안내문 = 사람 답장 아님');
});

test('B. 실제 서버 + PostgreSQL', { skip: !PG && 'TEST_PG_URL 없음' }, async (t) => {
  const { query, pool } = await import('../src/db.js');
  after(async () => { await pool.end().catch(() => {}); setTimeout(() => process.exit(process.exitCode || 0), 6000).unref(); });
  const { buildApp } = await import('../src/server.js');
  const M = await import('../src/metaLeads.js'); const MP = await import('../src/metaPageMsgs.js');
  const A = await import('../src/metaAskInfo.js'); const RP = await import('../src/metaReply.js');
  const app = buildApp(); await app.ready(); t.after(() => app.close());
  M.setMetaFetch(async () => ({ ok: true, status: 200, json: { id: '1', name: 'CTR', access_token: 'PAGE_TOKEN' } }));
  const sent = []; let fail = false;
  MP.setMessengerPost(async (url, body) => { sent.push(body); if (fail) return { ok: false, status: 400, json: { error: { code: 551, message: 'This person isn\'t available' } } };
    return { ok: true, status: 200, json: { message_id: 'mask_' + sent.length + '_' + Date.now() } }; });
  t.after(() => { M.setMetaFetch(null); MP.setMessengerPost(null); });
  const one = async (sql, a) => (await query(sql, a)).rows[0];
  const SFX = Date.now().toString(36).slice(-5);
  await query(`DELETE FROM meta_assignments; DELETE FROM meta_threads; UPDATE meta_ask_settings SET enabled=true, delay_min=3, daily_cap=150`);
  const now = new Date();
  const ago = (m) => new Date(now.getTime() - m * 60000).toISOString();
  const th = async (n, msgs, { status = 'nuevo', platform = 'messenger', ai_parts = null } = {}) => Number((await one(
    `INSERT INTO meta_threads (platform, thread_id, user_id, name, first_at, last_at, last_in_at, messages, customer_text, in_count, msg_count, status, ai_parts)
     VALUES ($1,$2,$3,$4,$5,$5,$5,$6::jsonb,'x',1,$7,$8,$9) RETURNING id`,
    [platform, 'ak' + n + SFX, 'psak' + n + SFX, 'Cliente ' + n, msgs[msgs.length - 1].at, JSON.stringify(msgs), msgs.length, status, ai_parts])).id);
  const m = (min, me, text) => ({ at: ago(min), me, text });
  const ONLY = await th('only', [m(30, false, 'Soy Particular, Mecánico o Taller y quiero comprar CTR con 15% de descuento'), m(29.9, true, 'Hola, tenemos piezas CTR para tu Nissan March. ¿Necesitas rótulas o horquillas nuevas?'), m(10, false, 'march')]);
  const YEAR = await th('year', [m(10, false, 'tengo un aveo 2016')]);
  const PART = await th('part', [m(10, false, 'precio horquilla march')]);
  const AIP = await th('aip', [m(10, false, 'march')], { ai_parts: 'Rótula' });
  const STAFF = await th('staff', [m(20, false, 'march'), m(15, true, 'Claro, ¿qué pieza busca?')]);
  const WAIT = await th('wait', [m(1, false, 'sentra')]);
  const OLD = await th('old', [m(60 * 26, false, 'sentra')]);
  const PHOTO = await th('photo', [m(10, false, 'march'), m(9, false, '')]);
  const CMT = await th('cmt', [m(10, false, 'Ver comentario https://www.facebook.com/x?comment_id=123456789&post_id=55_66 march')]);
  const CONT = await th('cont', [m(10, false, 'march')], { status: 'contactado' });
  const WA = await th('wa', [m(10, false, 'march')], { platform: 'whatsapp' });
  // 웹훅으로 막 들어온 직원 답장(대화 저장 전) — 사람 답장으로 봐야 함
  const LIVE = await th('live', [m(10, false, 'kicks')]);
  await query(`INSERT INTO meta_page_messages (psid, mid, direction, source, text, at) VALUES ($1,$2,'out','staff','Hola, ¿qué año?',$3)`, ['psaklive' + SFX, 'mlive' + SFX, ago(5)]);

  const r = await A.runAskInfo({ now });
  assert.equal(r.sent, 2, JSON.stringify(r));
  const to = sent.map((b) => b.recipient.id).sort();
  assert.deepEqual(to, ['psakonly' + SFX, 'psakyear' + SFX].sort());
  const byTo = Object.fromEntries(sent.map((b) => [b.recipient.id, b]));
  assert.match(byTo['psakonly' + SFX].message.text, /¿qué pieza necesita para su Nissan March y de qué año es\?/);
  assert.match(byTo['psakyear' + SFX].message.text, /¿qué pieza necesita para su Chevrolet Aveo 2016\? \(por ejemplo/);
  assert.equal(byTo['psakonly' + SFX].messaging_type, 'RESPONSE'); assert.equal(byTo['psakonly' + SFX].tag, undefined, 'HUMAN_AGENT 쓰지 않음(자동 글)');
  assert.ok(r.skipped.has_part >= 2 && r.skipped.human_replied >= 2 && r.skipped.waiting >= 1 && r.skipped.attachment >= 1 && r.skipped.comment >= 1, JSON.stringify(r.skipped));
  const row = await one(`SELECT ask_info_at, ask_info_text, ask_info_error FROM meta_threads WHERE id=$1`, [ONLY]);
  assert.ok(row.ask_info_at); assert.equal(row.ask_info_error, null);
  const pm = await one(`SELECT source, direction FROM meta_page_messages WHERE psid=$1`, ['psakonly' + SFX]);
  assert.deepEqual(pm, { source: 'bot', direction: 'out' });
  for (const id of [PART, AIP, STAFF, WAIT, OLD, PHOTO, CMT, CONT, WA, LIVE]) assert.equal((await one(`SELECT ask_info_at FROM meta_threads WHERE id=$1`, [id])).ask_info_at, null, 'id ' + id);
  // 「답장 필요」는 그대로(자동 질문은 사람 답장 아님)
  await RP.refreshReplyState({ ids: [ONLY] });
  const rs = await one(`SELECT reply_last_in, reply_last_out FROM meta_threads WHERE id=$1`, [ONLY]);
  assert.ok(rs.reply_last_in); assert.equal(rs.reply_last_out, null);
  // 한 번만
  sent.length = 0;
  assert.equal((await A.runAskInfo({ now })).sent, 0); assert.equal(sent.length, 0);
  // 기다리던 것 — 3분 뒤 보냄
  assert.equal((await A.runAskInfo({ now: new Date(now.getTime() + 3 * 60000) })).sent, 1);
  // 하루 상한 · 끄기
  const C1 = await th('cap', [m(10, false, 'jetta')]);
  await query(`UPDATE meta_ask_settings SET daily_cap=3`);
  assert.equal((await A.runAskInfo({ now })).skipped, 'daily_cap');
  await query(`UPDATE meta_ask_settings SET daily_cap=150, enabled=false`);
  assert.equal((await A.runAskInfo({ now })).skipped, 'off');
  // 실패는 기록 · 다시 보내지 않음
  await query(`UPDATE meta_ask_settings SET enabled=true`); fail = true;
  const rf = await A.runAskInfo({ now }); assert.equal(rf.failed, 1);
  assert.match((await one(`SELECT ask_info_error FROM meta_threads WHERE id=$1`, [C1])).ask_info_error, /551/);
  fail = false; sent.length = 0; assert.equal((await A.runAskInfo({ now })).sent, 0);

  // 설정 API
  const mk = async (role) => { const u = await one(`INSERT INTO users (name, role, pin_hash, login_id) VALUES ($1,$2,'x',$3) RETURNING id`, [role + SFX, role, role + 'ak' + SFX]);
    return { authorization: 'Bearer ' + app.jwt.sign({ sub: Number(u.id), role }) }; };
  const dir = await mk('director'); const wh = await mk('warehouse');
  let g = await app.inject({ method: 'GET', url: '/api/meta-ask/config', headers: dir });
  assert.equal(g.statusCode, 200, g.body); g = g.json();
  assert.equal(g.ready, true); assert.equal(g.today.sent, 3); assert.equal(g.today.failed, 1); assert.ok(g.recent.length >= 4); assert.equal(g.samples.length, 2);
  assert.equal((await app.inject({ method: 'GET', url: '/api/meta-ask/config', headers: wh })).statusCode, 403);
  let p = await app.inject({ method: 'PUT', url: '/api/meta-ask/config', headers: dir, payload: { enabled: false, delay_min: 999, daily_cap: 40 } });
  assert.equal(p.statusCode, 200, p.body); assert.deepEqual([p.json().settings.enabled, p.json().settings.delay_min, p.json().settings.daily_cap], [false, 120, 40]);
  assert.equal((await app.inject({ method: 'PUT', url: '/api/meta-ask/config', headers: wh, payload: { enabled: true } })).statusCode, 403);
  assert.equal((await app.inject({ method: 'POST', url: '/api/meta-ask/run', headers: dir, payload: {} })).json().skipped, 'off');
  await query(`UPDATE meta_ask_settings SET enabled=true, delay_min=3, daily_cap=150`);
});

// ───── C. 화면 ─────
const here = dirname(fileURLToPath(import.meta.url));
const MTL = resolve(here, '..', '..', 'refatrix-metaleads.html');
let JSDOM = null;
try { ({ JSDOM } = await import('jsdom')); } catch { /* skip */ }
const tick = (ms = 250) => new Promise((r) => setTimeout(r, ms));
test('C. 화면 — 자동 질문 설정 · 대화 표시 (jsdom)', { skip: (!JSDOM || !existsSync(MTL)) && 'jsdom 없음' }, async () => {
  const calls = [];
  const ASK = { ready: true, can_manage: true, settings: { enabled: true, delay_min: 3, daily_cap: 150 }, today: { sent: 4, failed: 1 },
    recent: [{ id: 5, name: 'Rosa', ask_info_at: '2026-12-19T15:00:00Z', ask_info_text: 'Gracias por escribirnos 🙌 Para cotizarle, ¿qué pieza…', ask_info_error: null, status: 'nuevo', answered: 1 }],
    samples: ['Gracias por escribirnos 🙌 Para cotizarle, ¿qué pieza necesita para su Nissan March y de qué año es?', 'Gracias… 2019?'] };
  const CFG = { ready: true, is_admin: true, can_manage: true, settings: { auto: true, mode: 'share', default_target: 20, pool_days: 7, work_start: 8, work_end: 19 }, members: [], users: [], pool: { n: 0, waiting: 0 }, me: { user_id: 1 } };
  const LEAD = { id: 5, platform: 'messenger', name: 'Rosa', status: 'nuevo', portal: null, items: [],
    messages: [{ at: '2026-12-19T14:50:00Z', me: false, text: 'march' }, { at: '2026-12-19T15:00:00Z', me: true, kind: 'auto', src: 'bot', text: 'Gracias por escribirnos 🙌 Para cotizarle, ¿qué pieza necesita para su Nissan March y de qué año es?' }] };
  const dom = new JSDOM(readFileSync(MTL, 'utf-8').replace(/<script src="https:\/\/cdn[^>]+><\/script>/, ''), {
    runScripts: 'dangerously', url: 'https://example.test/refatrix-metaleads.html',
    beforeParse(w) {
      w.sessionStorage.setItem('refatrix_session', JSON.stringify({ token: 'T', api: 'https://api.test', user: { name: 'U', role: 'director' } }));
      w.alert = () => {}; w.confirm = () => true; w.scrollTo = () => {}; w.HTMLElement.prototype.scrollIntoView = () => {};
      w.fetch = async (u0, opt = {}) => {
        const u = String(u0); const method = opt.method || 'GET'; const body = opt.body ? JSON.parse(opt.body) : null; calls.push({ u, method, body });
        const json = (d, s = 200) => ({ ok: s < 400, status: s, json: async () => d });
        if (u.endsWith('/api/meta-ask/config') && method === 'PUT') return json({ ok: true, settings: body });
        if (u.endsWith('/api/meta-ask/config')) return json(ASK);
        if (u.endsWith('/api/meta-ask/run')) return json({ checked: 9, sent: 2, failed: 0, skipped: { waiting: 1 } });
        if (u.includes('/api/meta-assign/config')) return json(CFG);
        if (u.endsWith('/api/meta-leads/5')) return json(LEAD);
        if (u.includes('/api/meta-leads/status')) return json({ configured: true, migrated: true, page_id: '1', page: { name: 'CTR' }, counts: { total: 1 }, ai: {}, match: {}, states: [] });
        if (u.includes('/api/meta-leads/list')) return json({ items: [{ id: 5, platform: 'messenger', name: 'Rosa', status: 'nuevo', last_mx: '2026-12-19 09:00', first_mx: '2026-12-19' }], stock: {} });
        return json({ items: [], people: [], team: {}, daily: [] });
      };
    },
  });
  const w = dom.window, d = w.document;
  await new Promise((r) => { if (d.readyState === 'complete') r(); else w.addEventListener('load', r); }); await tick(800);
  assert.match(d.title, /mtl-1219d/);
  assert.ok(!d.getElementById('askBox').classList.contains('hidden'), '디렉터에게 설정 칸');
  assert.equal(d.getElementById('askOn').checked, true); assert.equal(d.getElementById('askDelay').value, '3'); assert.equal(d.getElementById('askCap').value, '150');
  assert.match(d.getElementById('askToday').textContent, /오늘 보냄 4 · 실패 1/);
  assert.match(d.getElementById('askSamples').textContent, /연식도 없을 때/);
  assert.match(d.getElementById('askRecent').textContent, /✅ 답함 1/);
  d.getElementById('askOn').checked = false; d.getElementById('askDelay').value = '5'; d.getElementById('askCap').value = '80';
  d.getElementById('askSave').click(); await tick(200);
  const put = calls.find((x) => x.u.endsWith('/api/meta-ask/config') && x.method === 'PUT');
  assert.deepEqual(put.body, { enabled: false, delay_min: 5, daily_cap: 80 });
  d.getElementById('askRun').click(); await tick(200);
  assert.match(d.getElementById('askMsg').textContent, /확인 9건 · 보냄 2 · 손님이 아직 쓰는 중\(기다림\) 1/);
  d.querySelector('#lTable tr[data-id="5"]').dispatchEvent(new w.MouseEvent('click', { bubbles: true })); await tick(400);
  assert.match(d.getElementById('oChat').textContent, /🤖 자동 질문\(ERP · 부품 · 연식\)/);
  w.close();
});
