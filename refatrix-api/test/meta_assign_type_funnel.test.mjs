// =====================================================================
// meta_assign_type_funnel.test.mjs — 1209
//   A. 매출 전환 단계 판정(classify) — 답장 · 부품 파악 · 카탈로그 없음 · 재고 없음 · 세트 미구성 · 직원 「sin existencia」 · 가격 · 매출
//   B. 실제 서버 + PostgreSQL
//      B1. 0376 고객유형별 고정 담당 — Refaccionaria → 지정한 사람(비율 · 목표와 별도) · 자동으로 다른 사람에게 간 대화 전 문의 옮김 · 직접 맡긴 것은 그대로
//      B2. /api/meta-funnel · /list — 캠페인(광고) 여러 개 · 항목별 대화 목록 · 권한
//   실행: TEST_PG_URL=postgres://... node --test test/meta_assign_type_funnel.test.mjs
// =====================================================================
import { test, after } from 'node:test';
import assert from 'node:assert/strict';

const PG = process.env.TEST_PG_URL || '';
if (PG) process.env.DATABASE_URL = PG;
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-meta-funnel';
process.env.META_ASSIGN_WORKER = '0';
process.env.META_LEADS_WA_LIVE = '0';

const at = (m) => new Date(Date.UTC(2026, 11, 9, 15, m)).toISOString();
const conv = (...lines) => lines.map((t, i) => ({ at: at(i * 5), me: t.startsWith('R:'), text: t.replace(/^[RC]:\s*/, '') }));

test('A. 단계 판정', async () => {
  const { classify, hasPrice, saysNoStock } = await import('../src/metaFunnel.js');
  const st = (c) => ({ CQ1: 3, CQ2: 0, CB1: 5 }[c] || 0);
  const ok = (code) => ({ status: 'ok', code, veh: 'Versa 2018', pieza: 'Horquilla' });
  assert.deepEqual(classify({ messages: conv('C: hola') }, st), { stage: 'recv', loss: null });
  assert.equal(classify({ messages: conv('C: hola', 'R: Claro, ¿qué año?') }, st).stage, 'reply');
  assert.equal(classify({ messages: conv('C: hola') }, st, true).stage, 'reply', 'ERP WhatsApp 직접 답장');
  const r = (items, ...extra) => classify({ messages: conv('C: precio horquilla versa', 'R: Claro, ¿qué año?', ...extra), items }, st);
  assert.deepEqual(r([{ status: 'sin_catalogo', pieza: 'Horquilla' }, ok('CQ1')]), { stage: 'parts', loss: 'cat' });
  assert.deepEqual(r([ok('CQ2')]), { stage: 'code', loss: 'nostock' });
  assert.deepEqual(r([ok('CQ1'), ok('CQ2')]), { stage: 'code', loss: 'set' });
  assert.deepEqual(r([ok('CQ1')], 'R: Por el momento sin existencia'), { stage: 'code', loss: 'nostock' }, '직원 재고 없음 답');
  assert.deepEqual(r([ok('CQ1'), ok('CB1')]), { stage: 'stock', loss: 'noprice' });
  assert.deepEqual(r([ok('CQ1')], 'R: Regístrate aquí para ver precios'), { stage: 'stock', loss: 'noprice' }, '등록 안내는 가격 아님');
  assert.deepEqual(r([ok('CQ1')], 'R: Te queda en $1,250 cada una'), { stage: 'price', loss: 'nosale' });
  assert.deepEqual(classify({ messages: conv('C: precio', 'R: Claro'), items: [ok('CQ1')], status: 'venta' }, st), { stage: 'sale', loss: null });
  // 같은 자리 후보 중 하나라도 재고면 그 자리는 있음
  const c = (code) => ({ status: 'candidato', code, veh: 'Versa 2018', pieza: 'Horquilla', side: 'L' });
  assert.equal(r([c('CQ2'), c('CQ1')]).stage, 'stock');
  assert.equal(r([]).stage, 'reply'); assert.equal(r([{ status: 'sin_vehiculo', pieza: 'Horquilla' }]).stage, 'reply');
  assert.ok(hasPrice('son 850 pesos')); assert.ok(hasPrice('precio: 1200')); assert.ok(!hasPrice('para 2018 tenemos 2 piezas'));
  assert.ok(saysNoStock('se nos agotaron')); assert.ok(!saysNoStock('sí tenemos existencia'));
});

test('B. 실제 서버 + PostgreSQL', { skip: !PG && 'TEST_PG_URL 없음' }, async (t) => {
  const { query, pool } = await import('../src/db.js');
  after(async () => { await pool.end().catch(() => {}); setTimeout(() => process.exit(process.exitCode || 0), 300); });
  const { buildApp } = await import('../src/server.js');
  const { resetFunnelCache } = await import('../src/metaFunnel.js');
  const app = buildApp(); await app.ready(); t.after(() => app.close());
  const one = async (sql, a) => (await query(sql, a)).rows[0];
  await query(`DELETE FROM meta_lead_notes; DELETE FROM meta_assignments; DELETE FROM meta_assign_members;
               UPDATE meta_assign_settings SET auto=true, default_target=20, pool_days=7, work_start=8, work_end=19, mode='share', type_rules='[]'::jsonb;
               DELETE FROM meta_ad_touches; DELETE FROM meta_threads; DELETE FROM meta_ads;`);
  const SFX = Date.now().toString(36).slice(-5);
  const mk = async (name, role, page) => { const u = await one(`INSERT INTO users (name, role, pin_hash, login_id) VALUES ($1,$2,'x',$3) RETURNING id`, [`${name} ${SFX}`, role, `${name.toLowerCase()}${SFX}`]);
    if (page) await query(`INSERT INTO user_page_access (user_id, page_key, device_req, access) VALUES ($1,$2,'anywhere',$3)`, [u.id, page[0], page[1]]);
    return { id: Number(u.id), h: { authorization: 'Bearer ' + app.jwt.sign({ sub: Number(u.id), role }) } }; };
  const dir = await mk('Dir', 'director');
  const ana = await mk('Ana', 'sales', ['quote', 'view']);
  const beto = await mk('Beto', 'sales', ['sales', 'edit']);
  const rafa = await mk('Rafa', 'sales', ['sales', 'edit']);     // Refaccionaria 담당
  const call = (u, method, url, payload) => app.inject({ method, url, payload, headers: u.h });
  const ago = (min) => new Date(Date.now() - min * 60000).toISOString();
  const th = async (n, { tipo = null, btn = null, min = 30, msgs = null, items = null, status = 'nuevo', ad = null } = {}) => {
    const a = ago(min); const ms = msgs || [{ at: a, me: false, text: 'Precio de horquilla ' + n }];
    return Number((await one(`INSERT INTO meta_threads (platform, thread_id, user_id, name, first_at, last_at, last_in_at, messages, customer_text, in_count, msg_count, status, a_tipo, a_tipo_btn, ai_items, m_ad_id)
       VALUES ('messenger',$1,$2,$3,$4,$4,$4,$5::jsonb,'x',1,$6,$7,$8,$9,$10::jsonb,$11) RETURNING id`,
      ['t' + n + SFX, 'psid' + n + SFX, 'Cliente ' + n, a, JSON.stringify(ms), ms.length, status, tipo, btn, items ? JSON.stringify(items) : null, ad])).id);
  };

  await t.test('B1. 고객유형별 고정 담당', async () => {
    const R1 = await th('r1', { tipo: 'Refaccionaria' });
    const R2 = await th('r2', { btn: 'Refaccionaria' });          // 광고 버튼으로만 고른 유형
    const P1 = await th('p1', { tipo: 'Particular' });
    const P2 = await th('p2'); const P3 = await th('p3');
    let c = (await call(dir, 'GET', '/api/meta-assign/config')).json();
    assert.equal(c.type_ready, true); assert.ok(c.tipos.includes('Refaccionaria'));
    assert.deepEqual(c.settings.type_rules, []);
    // 권한 · 잘못된 사람
    assert.equal((await call(ana, 'PUT', '/api/meta-assign/config', { type_rules: [{ tipo: 'Refaccionaria', user_id: rafa.id }] })).statusCode, 403);
    assert.equal((await call(dir, 'PUT', '/api/meta-assign/config', { type_rules: [{ tipo: 'Refaccionaria', user_id: 99999999 }] })).json().error, 'bad_user');
    // 먼저 규칙 없이 자동 분배 → Refaccionaria 도 Ana · Beto 에게
    let r = await call(dir, 'PUT', '/api/meta-assign/config', { mode: 'share', members: [{ user_id: ana.id, daily_target: 20, share_pct: 50 }, { user_id: beto.id, daily_target: 20, share_pct: 50 }] });
    assert.equal(r.statusCode, 200, r.body);
    const R3 = await th('r3', { tipo: 'Refaccionaria' });
    // R1 을 직접 Beto 에게(직접 맡긴 것은 규칙이 옮기지 않음)
    assert.equal((await call(dir, 'POST', `/api/meta-leads/${R1}/assign`, { user_id: beto.id })).statusCode, 200);
    r = (await call(dir, 'POST', '/api/meta-assign/run')).json();
    assert.equal(r.assigned, 5, JSON.stringify(r));     // R2 R3 P1 P2 P3
    const who = async (id) => Number((await one(`SELECT assigned_to FROM meta_threads WHERE id=$1`, [id])).assigned_to);
    assert.notEqual(await who(R2), rafa.id);
    // 규칙 저장(같은 유형 두 번 → 하나만 · 대소문자 · 악센트 무시)
    r = await call(dir, 'PUT', '/api/meta-assign/config', { type_rules: [{ tipo: 'Refaccionaria', user_id: rafa.id }, { tipo: 'refaccionaria', user_ids: [ana.id] }, { tipo: '', user_ids: [ana.id] }] });
    assert.equal(r.statusCode, 200, r.body);
    assert.deepEqual(r.json().settings.type_rules, [{ tipo: 'Refaccionaria', user_ids: [rafa.id], pcts: [100] }], '예전 user_id 형식도 읽음');
    const R4 = await th('r4', { tipo: 'REFACCIONARIA' });
    const P4 = await th('p4', { tipo: 'Taller mecánico' });
    r = (await call(dir, 'POST', '/api/meta-assign/run')).json();
    assert.equal(r.by_type.Refaccionaria, 3, JSON.stringify(r));   // R4(새로) + R2 · R3(자동으로 갔던 것 옮김)
    assert.equal(r.moved_type, 2);
    assert.equal(await who(R4), rafa.id); assert.equal(await who(R2), rafa.id); assert.equal(await who(R3), rafa.id);
    assert.equal(await who(R1), beto.id, '직접 맡긴 것은 그대로');
    assert.notEqual(await who(P4), rafa.id, 'Rafa 는 비율 대상이 아님'); assert.ok([ana.id, beto.id].includes(await who(P4)));
    const a = await one(`SELECT how FROM meta_assignments WHERE thread_id=$1 AND ended_at IS NULL`, [R4]);
    assert.equal(a.how, 'type');
    // 'type' 할당은 비율 계산(today_assigned)에서 빠짐 · today_type 으로 따로
    c = (await call(dir, 'GET', '/api/meta-assign/config')).json();
    const m = c.members.find((x) => x.user_id === ana.id); assert.equal(typeof m.today_type, 'number');
    // 이미 대화한(답장) 문의는 옮기지 않음
    const R5 = await th('r5'); await call(dir, 'POST', `/api/meta-leads/${R5}/assign`, { user_id: ana.id });
    await query(`UPDATE meta_assignments SET how='auto', done_at=now(), done_how='reply' WHERE thread_id=$1 AND ended_at IS NULL`, [R5]);
    await query(`UPDATE meta_threads SET a_tipo='Refaccionaria' WHERE id=$1`, [R5]);
    await call(dir, 'POST', '/api/meta-assign/run');
    assert.equal(await who(R5), ana.id);
    // 1209b · 여러 명 — 비율 없으면 똑같이(오늘 그 유형으로 받은 수까지 합쳐 맞춤)
    r = await call(dir, 'PUT', '/api/meta-assign/config', { type_rules: [{ tipo: 'Refaccionaria', user_ids: [rafa.id, ana.id, ana.id] }] });
    assert.deepEqual(r.json().settings.type_rules, [{ tipo: 'Refaccionaria', user_ids: [rafa.id, ana.id], pcts: [50, 50] }]);
    assert.equal((await call(dir, 'PUT', '/api/meta-assign/config', { type_rules: [{ tipo: 'Refaccionaria', user_ids: [rafa.id, 99999999] }] })).json().error, 'bad_user');
    const M = []; for (let i = 0; i < 4; i++) M.push(await th('m' + i, { tipo: 'Refaccionaria' }));
    r = (await call(dir, 'POST', '/api/meta-assign/run')).json();
    assert.equal(r.by_type.Refaccionaria, 4, JSON.stringify(r));
    const got = await Promise.all(M.map(who));
    assert.equal(got.filter((u) => u === ana.id).length, 3, 'Rafa 는 이미 오늘 3건 → Ana 가 먼저 채움(3:3 → 다음은 번갈아)');
    assert.equal(got.filter((u) => u === rafa.id).length, 1);
    const R6 = await th('r6', { tipo: 'Refaccionaria' }); await call(dir, 'POST', `/api/meta-leads/${R6}/assign`, { user_id: ana.id });
    await query(`UPDATE meta_assignments SET how='auto' WHERE thread_id=$1 AND ended_at IS NULL`, [R6]);
    await call(dir, 'POST', '/api/meta-assign/run');
    assert.equal(await who(R6), ana.id, '이미 규칙 안의 사람이 맡았으면 옮기지 않음');
    // 1209d · 유형마다 비율 — Taller 는 Ana 75 · Beto 25 · Rafa 0(받지 않음), 담당 없는 유형(Particular)은 위쪽 비율(Ana · Beto 50:50)
    r = await call(dir, 'PUT', '/api/meta-assign/config', { type_rules: [{ tipo: 'Refaccionaria', user_ids: [rafa.id] }, { tipo: 'Taller mecánico', user_ids: [ana.id, beto.id, rafa.id], pcts: [75, 25, 0] }] });
    assert.equal(r.statusCode, 200, r.body);
    assert.deepEqual(r.json().settings.type_rules[1], { tipo: 'Taller mecánico', user_ids: [ana.id, beto.id, rafa.id], pcts: [75, 25, 0] });
    const TL = []; for (let i = 0; i < 8; i++) TL.push(await th('tl' + i, { tipo: 'Taller mecánico' }));
    const PA = []; for (let i = 0; i < 4; i++) PA.push(await th('pa' + i, { tipo: 'Particular' }));
    r = (await call(dir, 'POST', '/api/meta-assign/run')).json();
    assert.equal(r.by_type['Taller mecánico'], 8, JSON.stringify(r));
    const tl = await Promise.all(TL.map(who));
    assert.deepEqual([ana.id, beto.id, rafa.id].map((u) => tl.filter((x) => x === u).length), [6, 2, 0], '75:25 · 0% 는 안 받음');
    const pa = await Promise.all(PA.map(who));
    assert.ok(pa.every((u) => [ana.id, beto.id].includes(u)), '담당 없는 유형 = 위쪽 비율(일반 분배)');
    // 규칙 지우기
    r = await call(dir, 'PUT', '/api/meta-assign/config', { type_rules: [] });
    assert.deepEqual(r.json().settings.type_rules, []);
    // 실적 — 'type' 할당도 그 사람 실적
    const p = (await call(dir, 'GET', `/api/meta-assign/perf?from=2020-01-01&to=2030-01-01`)).json();
    assert.ok(p.people.find((x) => x.user_id === rafa.id).assigned >= 3);
  });

  await t.test('B2. 매출 전환 추적 · 항목별 대화', async () => {
    await query(`DELETE FROM meta_assignments; DELETE FROM meta_threads;`);
    await query(`INSERT INTO meta_ads (ad_id, name) VALUES ('120200000000001','Meta_261207'), ('120200000000002','Meta_261210')`);
    const code = 'CQF' + SFX;
    await query(`INSERT INTO products (code, name, list_price, stock_qty) VALUES ($1,'HORQUILLA',1000,4), ($2,'HORQUILLA R',1000,0)`, [code, code + 'R']);
    const it = (c) => [{ status: 'ok', code: c, veh: 'Versa 2018', pieza: 'Horquilla' }];
    const m = (...l) => l.map((t, i) => ({ at: ago(60 - i * 5), me: t.startsWith('R:'), text: t.slice(3) }));
    const A = '120200000000001', B = '120200000000002';
    const x1 = await th('f1', { ad: A, msgs: m('C: precio horquilla') });
    const x2 = await th('f2', { ad: A, msgs: m('C: precio', 'R: ¿qué año?'), items: it(code) });
    const x3 = await th('f3', { ad: A, msgs: m('C: precio', 'R: ¿qué año?', 'C: 2018', 'R: Te queda en $1,250'), items: it(code) });
    const x4 = await th('f4', { ad: A, msgs: m('C: precio', 'R: ¿qué año?', 'R: son 1250 pesos'), items: it(code), status: 'venta' });
    const x5 = await th('f5', { ad: B, msgs: m('C: precio', 'R: ¿qué año?'), items: it(code + 'R') });
    resetFunnelCache();
    assert.equal((await call(ana, 'GET', '/api/meta-funnel')).statusCode, 403, '영업 할당 화면 권한 없음');
    let r = await call(dir, 'GET', `/api/meta-funnel?keys=ad:${A},ad:${B},bad&base=2026-10`);
    assert.equal(r.statusCode, 200, r.body); r = r.json();
    assert.equal(r.base.name, '기준 10월'); assert.equal(r.base.recv, 957);
    assert.ok(r.campaigns.some((c) => c.key === `ad:${A}` && c.name === 'Meta_261207' && c.n === 4));
    assert.ok(r.campaigns.some((c) => c.key.startsWith('month:')));
    assert.equal(r.series.length, 2);
    const sa = r.series[0].counts;
    assert.deepEqual([sa.recv, sa.reply, sa.parts, sa.code, sa.stock, sa.price, sa.sale], [4, 3, 3, 3, 3, 2, 1]);
    assert.deepEqual([sa.noprice, sa.nosale], [1, 1]);
    assert.equal(r.series[1].counts.nostock, 1);
    // 항목을 누르면 그 대화만
    const L = async (key, item) => (await call(dir, 'GET', `/api/meta-funnel/list?key=${key}&item=${item}`)).json();
    assert.deepEqual((await L(`ad:${A}`, 'price')).items.map((x) => x.id).sort(), [x3, x4].sort());
    assert.deepEqual((await L(`ad:${A}`, 'sale')).items.map((x) => x.id), [x4]);
    assert.deepEqual((await L(`ad:${A}`, 'noprice')).items.map((x) => x.id), [x2]);
    assert.deepEqual((await L(`ad:${A}`, 'recv')).items.length, 4);
    assert.deepEqual((await L(`ad:${B}`, 'nostock')).items.map((x) => x.id), [x5]);
    assert.ok((await L(`ad:${A}`, 'recv')).items.some((x) => x.id === x1));
    assert.equal((await call(dir, 'GET', `/api/meta-funnel/list?key=ad:${A}&item=zzz`)).statusCode, 400);
    assert.equal((await call(dir, 'GET', `/api/meta-funnel/list?key=drop&item=recv`)).statusCode, 400);
    assert.equal((await L(`ad:${A}`, 'price')).items[0].codes[0], code);
    await query(`UPDATE meta_assign_settings SET mode='target', type_rules='[]'::jsonb`);   // 다른 테스트(meta_assign)에 남기지 않음
  });
});
