// =====================================================================
// wa_followups.test.mjs — 1219b · WhatsApp 마케팅 「📣 발송 후 답장」 (GET /api/wa-promo/followups)
//   답의 귀속(가장 가까운 발송 · 다음 발송 전) · 상태(🔴 응답 필요 · 🟡 대응중 · ✔ 처리 완료) · 실패한 발송 제외
//   · 그룹 · 내가 보낸 발송 · 내 담당 · 발송 하나 · 상태 거르기 · 사내 번호 제외 · 권한
//   실행: TEST_PG_URL=postgres://... node --test test/wa_followups.test.mjs
// =====================================================================
import { test, after } from 'node:test';
import assert from 'node:assert/strict';

const PG = process.env.TEST_PG_URL || '';
if (PG) process.env.DATABASE_URL = PG;
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-wa-followups';
for (const k of ['META_ASSIGN_WORKER', 'META_REPLY_WORKER', 'META_LEADS_WA_LIVE', 'META_LEADS_AUTO', 'META_ASK_WORKER']) process.env[k] = '0';

test('발송 후 답장', { skip: !PG && 'TEST_PG_URL 없음' }, async (t) => {
  const { query, pool } = await import('../src/db.js');
  after(async () => { await pool.end().catch(() => {}); setTimeout(() => process.exit(process.exitCode || 0), 4000).unref(); });
  const { buildApp } = await import('../src/server.js');
  const app = buildApp(); await app.ready(); t.after(() => app.close());
  const one = async (sql, a) => (await query(sql, a)).rows[0];
  const SFX = Date.now().toString(36).slice(-5);
  const mk = async (name, role, page) => { const u = await one(`INSERT INTO users (name, role, pin_hash, login_id) VALUES ($1,$2,'x',$3) RETURNING id`, [name + SFX, role, name.toLowerCase() + 'fu' + SFX]);
    if (page) await query(`INSERT INTO user_page_access (user_id, page_key, device_req, access) VALUES ($1,'wapromo','anywhere',$2)`, [u.id, page]);
    return { id: Number(u.id), h: { authorization: 'Bearer ' + app.jwt.sign({ sub: Number(u.id), role }) } }; };
  const pal = await mk('Palomino', 'sales', 'edit'); const mar = await mk('Maria', 'sales', 'edit'); const wh = await mk('Wh', 'warehouse');
  const g1 = Number((await one(`INSERT INTO wa_groups (name, color) VALUES ($1,'#2a7') RETURNING id`, ['Talleres ' + SFX])).id);
  const g2 = Number((await one(`INSERT INTO wa_groups (name) VALUES ($1) RETURNING id`, ['Refac ' + SFX])).id);
  const ph = (n) => '5281' + SFX.replace(/\D/g, '1').padEnd(5, '1').slice(0, 5) + String(n).padStart(3, '0');
  const ct = async (n, { assigned = null, state = 'none' } = {}) => Number((await one(`INSERT INTO wa_contacts (name, phone, consent, assigned_to, inbox_state) VALUES ($1,$2,'yes',$3,$4) RETURNING id`, ['C' + n, ph(n), assigned, state])).id);
  const hrs = (h) => new Date(Date.now() - h * 3600000).toISOString();
  const camp = async (by, groups, h) => Number((await one(`INSERT INTO wa_campaigns (send_at, started_at, finished_at, caption, image, image_mime, status, target_groups, created_by)
    VALUES ($1,$1,$1,$2,'\\x00','image/png','done',$3::bigint[],$4) RETURNING id`, [hrs(h), 'Camp ' + h + 'h', groups, by])).id);
  const send = (c, k, h, status = 'sent_image') => query(`INSERT INTO wa_campaign_sends (campaign_id, contact_id, status, sent_at) VALUES ($1,$2,$3,$4)`, [c, k, status, hrs(h)]);
  const msg = (n, dir, h, body, source = dir === 'in' ? 'inbound' : 'manual', by = null) => query(`INSERT INTO wa_messages (direction, phone, body, kind, source, at, ok, sent_by) VALUES ($1,$2,$3,'text',$4,$5,true,$6)`, [dir, ph(n), body, source, hrs(h), by]);

  const C1 = await camp(pal.id, [g1], 48);           // Palomino → Talleres, 48시간 전
  const C2 = await camp(mar.id, [g1, g2], 10);       // Maria → 둘 다, 10시간 전
  const a = await ct(1, { assigned: pal.id, state: 'open' });   // C1 뒤 답 · 직원 답 없음 → 🔴
  const b = await ct(2, { state: 'open' });          // C1 뒤 답 → 직원 답 → 🟡
  const c = await ct(3, { state: 'done' });          // C1 뒤 답 · 처리 완료 → ✔
  const d = await ct(4);                             // 답 없음
  const e = await ct(5, { state: 'open' });          // C1 받음 · 답은 C2 뒤 → C2 에 귀속
  const f = await ct(6, { state: 'open' });          // C1 실패 → 셈에 없음
  for (const k of [a, b, c, d, e]) await send(C1, k, 48);
  await send(C1, f, 48, 'failed');
  await send(C2, e, 10); await send(C2, d, 10);
  await msg(1, 'in', 47, '¿Precio?');
  await msg(2, 'in', 47, 'me interesa'); await msg(2, 'out', 46, 'Claro', 'manual', pal.id);
  await msg(3, 'in', 47, 'gracias');
  await msg(5, 'in', 9, 'cotízame');
  await msg(6, 'in', 47, 'hola');
  const get = async (qs, h = pal.h) => { const r = await app.inject({ method: 'GET', url: '/api/wa-promo/followups?' + qs, headers: h }); assert.equal(r.statusCode, 200, r.body); return r.json(); };

  let r = await get('state=replied&days=30');
  const cs = Object.fromEntries(r.campaigns.map((x) => [x.id, x]));
  assert.deepEqual([cs[C1].sent_n, cs[C1].replied_n, cs[C1].need_n, cs[C1].handling_n, cs[C1].done_n], [5, 3, 1, 1, 1], '실패 발송 제외 · e 의 답은 C2');
  assert.deepEqual([cs[C2].sent_n, cs[C2].replied_n, cs[C2].need_n], [2, 1, 1]);
  assert.equal(cs[C1].created_by_name, 'Palomino' + SFX); assert.deepEqual(cs[C2].groups.map((g) => g.id).sort(), [g1, g2].sort());
  const mine = r.replies.filter((x) => [C1, C2].includes(x.campaign_id));
  assert.equal(mine.length, 4);
  assert.equal(mine[0].reply_state, 'needs_reply', '응답 필요 먼저');
  const ra = mine.find((x) => x.contact_id === a); assert.equal(ra.reply_body, '¿Precio?'); assert.equal(ra.assigned_name, 'Palomino' + SFX);
  assert.equal(mine.find((x) => x.contact_id === e).campaign_id, C2);
  assert.equal(mine.find((x) => x.contact_id === b).replied_by_name, 'Palomino' + SFX);
  // 기본 = 답장해야 할 것만
  r = await get('state=needs_reply&days=30');
  assert.deepEqual(r.replies.filter((x) => [C1, C2].includes(x.campaign_id)).map((x) => x.contact_id).sort(), [a, e].sort());
  // 거르기
  r = await get(`state=needs_reply&days=30&group=${g2}`); assert.deepEqual(r.campaigns.map((x) => x.id), [C2]);
  r = await get('state=replied&days=30&mine=1'); assert.ok(r.campaigns.every((x) => x.created_by === pal.id)); assert.ok(r.campaigns.some((x) => x.id === C1));
  r = await get('state=replied&days=30&mine=1', mar.h); assert.ok(r.campaigns.some((x) => x.id === C2) && !r.campaigns.some((x) => x.id === C1));
  r = await get('state=replied&days=30&assigned=me'); assert.deepEqual(r.replies.filter((x) => [C1, C2].includes(x.campaign_id)).map((x) => x.contact_id), [a]);
  r = await get(`state=replied&days=30&campaign=${C1}`); assert.ok(r.replies.every((x) => x.campaign_id === C1)); assert.equal(r.replies.length, 3);
  r = await get('state=done&days=30'); assert.deepEqual(r.replies.filter((x) => x.campaign_id === C1).map((x) => x.contact_id), [c]);
  r = await get('state=replied&days=1'); assert.ok(!r.campaigns.some((x) => x.id === C1), '기간');
  assert.equal((await app.inject({ method: 'GET', url: '/api/wa-promo/followups', headers: wh.h })).statusCode, 403);
});
