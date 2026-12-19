// =====================================================================
// meta_autozone.test.mjs — 1219c · 이름이 숫자 4자리 = AutoZone 매장(업종 Autozone · 지역 · 플랫폼 숨김 기본)
//   B. 실제 서버 + PostgreSQL — 표시 규칙(4자리만) · 직원이 고른 업종은 그대로 · 플랫폼 숨김은 한 번만 · 확인된 매장 지역
//      · 모르는 매장 입력 → 그 번호 대화 모두 · 목록 az_store · 업종 거르기 · 매장 API 권한 · 잘못된 값
//   C. 화면(jsdom) — 업종 거르기 · 「🏪 Autozone #」 표시 · 매장 창 · 저장
//   실행: TEST_PG_URL=postgres://... node --test test/meta_autozone.test.mjs
// =====================================================================
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const PG = process.env.TEST_PG_URL || '';
if (PG) process.env.DATABASE_URL = PG;
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-meta-az';
for (const k of ['META_ASSIGN_WORKER', 'META_REPLY_WORKER', 'META_LEADS_WA_LIVE', 'META_LEADS_AUTO', 'META_ASK_WORKER', 'META_AZ_WORKER']) process.env[k] = '0';

test('B. 실제 서버 + PostgreSQL', { skip: !PG && 'TEST_PG_URL 없음' }, async (t) => {
  const { query, pool } = await import('../src/db.js');
  after(async () => { await pool.end().catch(() => {}); setTimeout(() => process.exit(process.exitCode || 0), 6000).unref(); });
  const { buildApp } = await import('../src/server.js');
  const AZ = await import('../src/metaAutozone.js');
  const app = buildApp(); await app.ready(); t.after(() => app.close());
  const one = async (sql, a) => (await query(sql, a)).rows[0];
  const SFX = Date.now().toString(36).slice(-5);
  await query(`DELETE FROM meta_assignments; DELETE FROM meta_threads; DELETE FROM autozone_stores WHERE source='manual'`);
  const th = async (n, name, extra = {}) => Number((await one(
    `INSERT INTO meta_threads (platform, thread_id, user_id, name, first_at, last_at, messages, customer_text, in_count, msg_count, status, m_tipo, portal_hidden)
     VALUES ('messenger',$1,$2,$3,now(),now(),'[]'::jsonb,'x',1,1,'nuevo',$4,false) RETURNING id`, ['az' + n + SFX, 'psaz' + n + SFX, name, extra.m_tipo || null])).id);
  const A1 = await th(1, '7179'); const A2 = await th(2, ' 7179 '); const B1 = await th(3, '9001');
  const K1 = await th(4, '7065', { m_tipo: 'Refaccionaria' });   // 직원이 이미 고른 업종
  const N1 = await th(5, '717'); const N2 = await th(6, '71790'); const N3 = await th(7, '7179 Juan'); const N4 = await th(8, 'Juan Pérez');
  let r = await AZ.tagAutozone();
  assert.equal(r.tagged, 4, JSON.stringify(r)); assert.equal(r.located, 3, '확인된 매장 7179 ×2 · 7065');
  const row = (id) => one(`SELECT az_store, m_tipo, m_state, m_city, portal_hidden FROM meta_threads WHERE id=$1`, [id]);
  assert.deepEqual(await row(A1), { az_store: '7179', m_tipo: 'Autozone', m_state: 'Nuevo León', m_city: 'Monterrey', portal_hidden: true });
  assert.equal((await row(A2)).az_store, '7179', '앞뒤 공백');
  assert.deepEqual(await row(B1), { az_store: '9001', m_tipo: 'Autozone', m_state: null, m_city: null, portal_hidden: true }, '모르는 매장 — 지역 비움');
  assert.equal((await row(K1)).m_tipo, 'Refaccionaria', '직원이 고른 업종은 그대로'); assert.equal((await row(K1)).portal_hidden, true);
  for (const id of [N1, N2, N3, N4]) assert.equal((await row(id)).az_store, null, 'id ' + id);
  // 한 번만 — 직원이 플랫폼에 보이게 바꾸면 그대로
  await query(`UPDATE meta_threads SET portal_hidden=false WHERE id=$1`, [A1]);
  r = await AZ.tagAutozone(); assert.equal(r.tagged, 0); assert.equal((await row(A1)).portal_hidden, false);

  // 매장 API
  const mk = async (role, page) => { const u = await one(`INSERT INTO users (name, role, pin_hash, login_id) VALUES ($1,$2,'x',$3) RETURNING id`, [role + SFX + Math.random().toString(36).slice(2, 4), role, role + 'az' + SFX + Math.random().toString(36).slice(2, 5)]);
    if (page) await query(`INSERT INTO user_page_access (user_id, page_key, device_req, access) VALUES ($1,'marketing','anywhere',$2)`, [u.id, page]);
    return { authorization: 'Bearer ' + app.jwt.sign({ sub: Number(u.id), role }) }; };
  const dir = await mk('director'); const view = await mk('sales', 'view'); const wh = await mk('warehouse');
  let g = await app.inject({ method: 'GET', url: '/api/meta-leads/autozone/stores', headers: dir });
  assert.equal(g.statusCode, 200, g.body); g = g.json();
  assert.equal(g.items[0].store_no, '9001', '지역 미확인 · 대화 있는 매장 먼저');
  assert.equal(g.items.find((x) => x.store_no === '7179').n, 2); assert.equal(g.items.find((x) => x.store_no === '7179').source, 'autozone.com.mx');
  assert.ok(g.items.some((x) => x.store_no === '7036' && x.n === 0), '확인된 매장 목록도');
  assert.ok(g.states.includes('Tamaulipas'));
  assert.equal((await app.inject({ method: 'GET', url: '/api/meta-leads/autozone/stores', headers: wh })).statusCode, 403);
  const put = (no, body, h = dir) => app.inject({ method: 'PUT', url: `/api/meta-leads/autozone/stores/${no}`, payload: body, headers: h });
  assert.equal((await put('9001', { state: 'Tamaulipas' }, view)).statusCode, 403, '보기 권한만');
  assert.equal((await put('901', { state: 'Tamaulipas' })).json().error, 'bad_store');
  assert.equal((await put('9001', { state: 'Texas' })).json().error, 'bad_state');
  let p = await put('9001', { state: 'Tamaulipas', city: 'Tampico', address: 'Av. Hidalgo 100' });
  assert.equal(p.statusCode, 200, p.body); assert.equal(p.json().located, 1);
  assert.deepEqual([(await row(B1)).m_state, (await row(B1)).m_city], ['Tamaulipas', 'Tampico']);
  // 고쳐 쓰기 — 예전에 매장 표로 채운 값은 새 값으로
  p = await put('9001', { state: 'Veracruz', city: 'Pánuco' }); assert.equal(p.json().located, 1);
  assert.deepEqual([(await row(B1)).m_state, (await row(B1)).m_city], ['Veracruz', 'Pánuco']);
  // 목록 · 업종 거르기
  const L = await app.inject({ method: 'GET', url: '/api/meta-leads/list?tipo=Autozone&limit=50', headers: dir });
  assert.equal(L.statusCode, 200, L.body);
  const items = L.json().items; const ids = items.map((x) => x.id);
  assert.ok([A1, A2, B1].every((id) => ids.includes(id))); assert.ok(!ids.includes(K1) && !ids.includes(N4));
  assert.equal(items.find((x) => x.id === A1).az_store, '7179'); assert.equal(items.find((x) => x.id === A1).tipo, 'Autozone'); assert.equal(items.find((x) => x.id === A1).state, 'Nuevo León');
});

// ───── C. 화면 ─────
const here = dirname(fileURLToPath(import.meta.url));
const MTL = resolve(here, '..', '..', 'refatrix-metaleads.html');
let JSDOM = null;
try { ({ JSDOM } = await import('jsdom')); } catch { /* skip */ }
const tick = (ms = 250) => new Promise((r) => setTimeout(r, ms));
test('C. 화면 — AutoZone (jsdom)', { skip: (!JSDOM || !existsSync(MTL)) && 'jsdom 없음' }, async () => {
  const calls = [];
  const STORES = { ready: true, tipo: 'Autozone', states: ['Nuevo León', 'Tamaulipas'], items: [
    { store_no: '9001', n: 3, state: null, city: null, address: null, source: null },
    { store_no: '7179', n: 2, state: 'Nuevo León', city: 'Monterrey', address: 'Av. Paseo De Los Leones # 3272', source: 'autozone.com.mx' }] };
  const dom = new JSDOM(readFileSync(MTL, 'utf-8').replace(/<script src="https:\/\/cdn[^>]+><\/script>/, ''), {
    runScripts: 'dangerously', url: 'https://example.test/refatrix-metaleads.html',
    beforeParse(w) {
      w.sessionStorage.setItem('refatrix_session', JSON.stringify({ token: 'T', api: 'https://api.test', user: { name: 'U', role: 'director' } }));
      w.alert = () => {}; w.confirm = () => true; w.scrollTo = () => {}; w.HTMLElement.prototype.scrollIntoView = () => {};
      w.fetch = async (u0, opt = {}) => {
        const u = String(u0); const method = opt.method || 'GET'; const body = opt.body ? JSON.parse(opt.body) : null; calls.push({ u, method, body });
        const json = (d, s = 200) => ({ ok: s < 400, status: s, json: async () => d });
        if (u.includes('/api/meta-leads/autozone/stores/9001') && method === 'PUT') return json({ ok: true, store_no: '9001', located: 3 });
        if (u.includes('/api/meta-leads/autozone/stores')) return json(STORES);
        if (u.includes('/api/meta-leads/status')) return json({ configured: true, migrated: true, page_id: '1', page: { name: 'CTR' }, counts: { total: 2 }, ai: {}, match: {}, states: [] });
        if (u.includes('/api/meta-leads/list')) return json({ items: [
          { id: 5, platform: 'messenger', name: '7179', az_store: '7179', tipo: 'Autozone', tipo_src: 'manual', state: 'Nuevo León', city: 'Monterrey', status: 'nuevo', last_mx: '2026-12-19 09:00', first_mx: '2026-12-19' },
          { id: 6, platform: 'messenger', name: '9001', az_store: '9001', tipo: 'Autozone', tipo_src: 'manual', state: null, status: 'nuevo', last_mx: '2026-12-19 09:00', first_mx: '2026-12-19' }], stock: {} });
        return json({ items: [] });
      };
    },
  });
  const w = dom.window, d = w.document;
  await new Promise((r) => { if (d.readyState === 'complete') r(); else w.addEventListener('load', r); }); await tick(800);
  assert.match(d.title, /mtl-1219c/);
  assert.ok([...d.querySelectorAll('#fTipo option')].some((o) => o.value === 'Autozone'));
  const lt = d.getElementById('lTable').textContent;
  assert.match(lt, /🏪 Autozone #7179/); assert.match(lt, /🏪 Autozone #9001\s*지역 미확인/);
  d.getElementById('bAz').click(); await tick(200);
  assert.ok(!d.getElementById('azModal').classList.contains('hidden'));
  const rows = d.querySelectorAll('#azList tr[data-azno]'); assert.equal(rows.length, 2);
  assert.match(rows[0].textContent, /#9001\s*지역 미확인/); assert.match(rows[1].textContent, /✅ autozone\.com\.mx/);
  assert.match(rows[0].querySelector('a').getAttribute('href'), /google\.com\/search\?q=AutoZone%20tienda%20%239001/);
  rows[0].querySelector('[data-az="state"]').value = 'Tamaulipas'; rows[0].querySelector('[data-az="city"]').value = 'Tampico';
  rows[0].querySelector('[data-azsave]').click(); await tick(200);
  const put = calls.find((x) => x.method === 'PUT'); assert.deepEqual(put.body, { state: 'Tamaulipas', city: 'Tampico', address: '' });
  assert.match(d.getElementById('azMsg').textContent, /#9001 저장 — 대화 3건/);
  d.getElementById('azOnly').click(); await tick(200);
  assert.equal(d.getElementById('fTipo').value, 'Autozone'); assert.ok(d.getElementById('azModal').classList.contains('hidden'));
  assert.ok(calls.some((x) => x.u.includes('/api/meta-leads/list') && x.u.includes('tipo=Autozone')));
  w.close();
});
