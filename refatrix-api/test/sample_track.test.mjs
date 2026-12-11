// =====================================================================
// sample_track.test.mjs — 2026-12-11 · 창고 📦 샘플 진행 → REFATRIX Platform (0383)
//   A. 순수 — 입력 검사 · 코드 정규화 · 플랫폼 줄 만들기(사진 3형식) · 응답 해석 · 목록 정규화 · 재시도 간격
//   B. 실제 서버 + PostgreSQL(TEST_PG_URL) + 가짜 플랫폼(app_ext_trk_list · app_ext_trk_recv 흉내):
//      키 없음 → 저장만(pending) · 키 저장 → 큐가 보냄 · 입고 ③ · 운송장 ⑤ · 같은 ref 다시 → repeat(사진 안 늘어남) ·
//      계획표 밖 OE → created · 틀린 키 → pending(CLAVE_INVALIDA) · 줄 오류 → error → 코드 고쳐 다시 보내기 ·
//      통신 실패 → pending + 백오프 · 권한(창고 edit · 영업 403 · 읽기전용 403) · 목록 프록시 · 삭제 규칙
//   실행: TEST_PG_URL=postgres://... node --test --test-concurrency=1 test/sample_track.test.mjs
// =====================================================================
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';

const PG = process.env.TEST_PG_URL || '';
if (PG) process.env.DATABASE_URL = PG;
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-sample-trk';
process.env.NODE_ENV = 'test';
delete process.env.REFATRIX_SAMPLE_TRK_KEY;
const K = await import('../src/sampleTrack.js');

const IMG = 'data:image/jpeg;base64,' + Buffer.from('JPEGDATA-'.repeat(20)).toString('base64');
const IMG2 = 'data:image/png;base64,' + Buffer.from('PNGDATA--'.repeat(20)).toString('base64');

test('A. 입력 검사 · 정규화 · 플랫폼 줄', () => {
  const T = '2026-12-11';
  const ok = K.parseRecord({ code_kind: 'OE', code: " 54500'bcaa0 ", event: 'received', date: '2026-12-10', weight_kg: '1,35', qty: '2', note: ' 박스\n파손 ', photos: [IMG] }, T);
  assert.equal(ok.error, undefined);
  assert.deepEqual(ok.values, { code_kind: 'oe', code: '54500-BCAA0', event: 'received', event_date: '2026-12-10', weight_kg: 1.35, qty: 2,
    carrier: null, tracking: null, note: '박스 파손' });
  assert.equal(ok.photos.length, 1);
  assert.equal(K.parseRecord({ code_kind: 'syd', code: '1505033', event: 'received' }, T).values.event_date, T, '날짜 비면 오늘');
  const e = (b) => K.parseRecord(b, T).error;
  assert.equal(e(null), 'bad_body');
  assert.equal(e({ code_kind: 'x', code: 'AAA1', event: 'received' }), 'bad_code_kind');
  assert.equal(e({ code_kind: 'oe', code: 'A1', event: 'received' }), 'bad_code');
  assert.equal(e({ code_kind: 'oe', code: 'AB#12', event: 'received' }), 'bad_code');
  assert.equal(e({ code_kind: 'oe', code: 'AB12', event: 'lost' }), 'bad_event');
  assert.equal(e({ code_kind: 'oe', code: 'AB12', event: 'received', date: '2026-13-40' }), 'bad_date');
  assert.equal(e({ code_kind: 'oe', code: 'AB12', event: 'received', date: '2026-12-12' }), 'future_date');
  assert.equal(e({ code_kind: 'oe', code: 'AB12', event: 'received', weight_kg: '0' }), 'bad_weight');
  assert.equal(e({ code_kind: 'oe', code: 'AB12', event: 'received', qty: '1.5' }), 'bad_qty');
  assert.equal(e({ code_kind: 'oe', code: 'AB12', event: 'shipped' }), 'tracking_required');
  assert.equal(e({ code_kind: 'oe', code: 'AB12', event: 'received', photos: [IMG, IMG, IMG, IMG] }), 'too_many_photos');
  assert.equal(e({ code_kind: 'oe', code: 'AB12', event: 'received', photos: ['data:text/html;base64,AAAA'] }), 'bad_photo');
  const sh = K.parseRecord({ code_kind: 'syd', code: '1505033', event: 'shipped', carrier: ' DHL ', tracking: '12 34 abc' }, T).values;
  assert.equal(sh.tracking, '1234ABC'); assert.equal(sh.carrier, 'DHL');

  const rec = { id: 7, code_kind: 'oe', code: '54500-BCAA0', event: 'received', event_date: '2026-12-10', weight_kg: '1.350', qty: 2, by_name: 'Luis', note: 'n' };
  const it = K.buildItem(rec, [{ image_data: IMG }], 'b64');
  assert.equal(it.ref, 'ERP-WS-7'); assert.equal(it.oe, '54500-BCAA0'); assert.equal(it.syd, undefined);
  assert.equal(it.date, '2026-12-10'); assert.equal(it.weight_kg, 1.35); assert.equal(it.qty, 2); assert.equal(it.by, 'Luis');
  assert.equal(it.photos[0], IMG.split(',')[1], 'b64 = 접두어 없는 base64');
  assert.equal(K.buildItem(rec, [{ image_data: IMG }], 'dataurl').photos[0], IMG);
  assert.deepEqual(K.buildItem(rec, [{ image_data: IMG2 }], 'obj').photos[0], { mime: 'image/png', b64: IMG2.split(',')[1] });
  assert.equal(K.buildItem({ ...rec, weight_kg: null, qty: null }, []).photos, undefined);
  assert.equal(K.idOfRef('ERP-WS-12'), 12); assert.equal(K.idOfRef('X'), null);

  // 응답 해석
  const R = 'ERP-WS-7';
  assert.equal(K.interpretRecv({ ok: true, status: 200, body: { ok: true, results: [{ ref: R, ok: true, stage: 3 }] } }, R).status, 'sent');
  assert.equal(K.interpretRecv({ ok: true, status: 200, body: [{ ref: R, repeat: true }] }, R).status, 'sent');
  assert.equal(K.interpretRecv({ ok: true, status: 200, body: { ok: true, results: [{ ref: R, error: 'sin_codigo' }] } }, R).status, 'error');
  assert.equal(K.interpretRecv({ ok: false, status: 400, body: { message: 'CLAVE_INVALIDA' } }, R).status, 'pending');
  assert.ok(K.interpretRecv({ ok: false, status: 400, body: { message: 'CLAVE_INVALIDA' } }, R).key_error);
  assert.equal(K.interpretRecv({ ok: true, status: 200, body: { ok: false, error: 'CLAVE_INVALIDA' } }, R).status, 'pending');
  assert.equal(K.interpretRecv({ ok: false, status: 413, body: 'too big' }, R).status, 'error');
  assert.equal(K.interpretRecv({ ok: false, status: 502, body: 'bad gw' }, R).status, 'pending');
  assert.equal(K.interpretRecv({ ok: false, status: 0, error: 'network' }, R).status, 'pending');
  assert.equal(K.interpretRecv({ ok: true, status: 200, body: { ok: true, results: [{ ref: 'ERP-WS-8', ok: true }, { ref: 'ERP-WS-9', ok: true }] } }, R).status, 'pending', '내 줄이 없으면 다시');
  assert.equal(K.interpretRecv({ ok: true, status: 200, body: { ok: true } }, R).status, 'sent');

  assert.deepEqual([1, 2, 3, 4, 7, 8, 20].map(K.backoffMin), [1, 2, 4, 8, 60, 60, 60]);
  assert.equal(K.parseStage('③'), 3); assert.equal(K.parseStage(4), 4); assert.equal(K.parseStage('stage 2'), 2); assert.equal(K.parseStage(null), null);
  const n = K.normalizeListItem({ oe_code: '54500-BCAA0', syd_code: 1006200, stage: '②', name: 'Rótula', plan_qty: '2', photos: [1, 2] });
  assert.equal(n.oe, '54500-BCAA0'); assert.equal(n.syd, '1006200'); assert.equal(n.stage, 2); assert.equal(n.title, 'Rótula'); assert.equal(n.qty, 2); assert.equal(n.photos, 2);
  assert.equal(K.normalizeListItem({ name: 'x' }), null, '코드 없는 줄은 버린다');
  assert.equal(K.normalizeListItem({ syd: '1', src: 'erp' }).erp, true);
});

// ── 가짜 플랫폼 ──
function mockPlatform() {
  const S = { key: 'k-good', samples: [
      { id: 1, oe: '54500-BCAA0', syd: '1006200', stage: 2, name: 'Rótula inferior' },
      { id: 2, oe: '48820-0D010', syd: '1505033', stage: 4, name: 'Tornillo estabilizador' }],
    refs: new Map(), photos: new Map(), calls: [], down: false };
  const nOe = (s) => String(s || '').toUpperCase().replace(/-/g, '');
  const STG = { received: 3, packed: 4, shipped: 5 };
  const srv = http.createServer((req, res) => {
    let raw = ''; req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const send = (code, b) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(b)); };
      if (S.down) { res.destroy(); return; }
      const fn = req.url.replace('/rest/v1/rpc/', '');
      const b = JSON.parse(raw || '{}');
      S.calls.push({ fn, body: b, apikey: req.headers.apikey });
      if (b.p_key !== S.key) return send(400, { code: 'P0001', message: 'CLAVE_INVALIDA' });
      if (fn === 'app_ext_trk_list') return send(200, S.samples.filter((x) => x.stage >= 2 && x.stage <= 4));
      if (fn !== 'app_ext_trk_recv') return send(404, { message: 'no fn' });
      const results = [];
      for (const it of b.p_items || []) {
        const code = it.oe || it.syd || it.code;
        if (!code) { results.push({ ref: it.ref, ok: false, error: 'codigo_requerido' }); continue; }
        if (/^ZZERR/.test(code)) { results.push({ ref: it.ref, ok: false, error: 'codigo_invalido' }); continue; }
        if (S.refs.has(it.ref)) { const s = S.refs.get(it.ref); results.push({ ref: it.ref, ok: true, repeat: true, stage: s.stage, photos_added: 0 }); continue; }
        let s = S.samples.find((x) => (it.oe && nOe(x.oe) === nOe(it.oe)) || (it.syd && x.syd === it.syd) || (it.code && x.code === it.code));
        let created = false;
        if (!s) { s = { id: S.samples.length + 1, oe: it.oe || null, syd: it.syd || null, code: it.code || null, stage: 2, src: 'erp' }; S.samples.push(s); created = true; }
        s.stage = Math.max(s.stage, STG[it.event] || s.stage);
        if (it.weight_kg != null) s.weight_kg = it.weight_kg;
        if (it.tracking) { s.tracking = it.tracking; s.carrier = it.carrier; }
        let added = 0;
        for (const p of it.photos || []) { const h = crypto.createHash('sha256').update(String(p)).digest('hex'); if (!S.photos.has(h)) { S.photos.set(h, s.id); added += 1; } }
        S.refs.set(it.ref, s);
        results.push({ ref: it.ref, ok: true, created, stage: s.stage, photos_added: added });
      }
      send(200, { ok: true, results });
    });
  });
  return new Promise((r) => srv.listen(0, '127.0.0.1', () => r({ S, srv, url: 'http://127.0.0.1:' + srv.address().port })));
}

test('B. 실제 서버 + PostgreSQL + 가짜 플랫폼', { skip: !PG && 'TEST_PG_URL 없음' }, async (t) => {
  const M = await mockPlatform();
  process.env.PLATFORM_SUPA_URL = M.url;
  process.env.PLATFORM_SUPA_KEY = 'anon-test';
  const { query, pool } = await import('../src/db.js');
  const { buildApp } = await import('../src/server.js');
  const app = buildApp(); await app.ready();
  const TAG = 'smpT_';
  await query(`DELETE FROM wh_sample_records`);
  const mk = async (role, login) => Number((await query(
    `INSERT INTO users (name, role, pin_hash, login_id) VALUES ($1,$2,'x',$3) RETURNING id`, [TAG + login, role, TAG + login])).rows[0].id);
  const dir = await mk('director', 'dir'), wh = await mk('warehouse', 'wh'), sales = await mk('sales', 'sales'), ro = await mk('warehouse', 'ro');
  await query(`INSERT INTO user_page_access (user_id, page_key, device_req) VALUES ($1,'warehouse','anywhere'),($2,'warehouse','anywhere')`, [wh, ro]);
  await query(`UPDATE user_page_access SET access='view' WHERE user_id=$1 AND page_key='warehouse'`, [ro]).catch(() => {});
  const H = (id) => ({ authorization: 'Bearer ' + app.jwt.sign({ sub: id }) });
  const call = (id, method, url, payload) => app.inject({ method, url, payload, headers: H(id) });
  after(async () => {
    await query(`DELETE FROM wh_sample_records`).catch(() => {});
    await query(`DELETE FROM user_page_access WHERE user_id IN (SELECT id FROM users WHERE login_id LIKE '${TAG}%')`).catch(() => {});
    await query(`DELETE FROM users WHERE login_id LIKE '${TAG}%'`).catch(() => {});
    await app.close(); await pool.end(); M.srv.closeAllConnections(); M.srv.close();
    setTimeout(() => process.exit(process.exitCode || 0), 300);   // 다른 모듈 워커 타이머 — 기존 시험과 같은 방식
  });

  // 1. 키 없음 → 저장만, 플랫폼 호출 없음
  let r = await call(wh, 'POST', '/api/warehouse/samples/records',
    { code_kind: 'oe', code: '54500bcaa0'.replace('bcaa0', '-BCAA0'), event: 'received', date: '2026-12-10', weight_kg: 1.35, qty: 2, photos: [IMG] });
  assert.equal(r.statusCode, 200, r.body);
  let j = r.json();
  assert.equal(j.push.status, 'pending'); assert.equal(j.push.error, 'no_key');
  assert.equal(j.record.by_name, TAG + 'wh'); assert.equal(j.record.photo_ids.length, 1); assert.equal(j.record.event_date, '2026-12-10');
  const id1 = j.record.id;
  assert.equal(M.S.calls.length, 0);
  r = await call(wh, 'GET', '/api/warehouse/samples');
  assert.equal(r.json().enabled, false); assert.equal(r.json().error, 'no_key');

  // 2. 키를 넣으면 큐가 보낸다 → ③, 사진 1
  process.env.REFATRIX_SAMPLE_TRK_KEY = 'k-good';
  let q = await K.runQueue();
  assert.equal(q.sent, 1, JSON.stringify(q));
  let row = (await query(`SELECT push_status, push_attempts, result, last_error FROM wh_sample_records WHERE id=$1`, [id1])).rows[0];
  assert.equal(row.push_status, 'sent'); assert.equal(row.result.stage, 3); assert.equal(row.result.photos_added, 1); assert.equal(row.last_error, null);
  const sent = M.S.calls.at(-1);
  assert.equal(sent.fn, 'app_ext_trk_recv'); assert.equal(sent.apikey, 'anon-test');
  assert.equal(sent.body.p_items[0].ref, 'ERP-WS-' + id1); assert.equal(sent.body.p_items[0].oe, '54500-BCAA0');
  assert.equal(sent.body.p_items[0].weight_kg, 1.35); assert.equal(sent.body.p_items[0].by, TAG + 'wh');
  assert.equal(M.S.samples[0].stage, 3);

  // 3. 목록 프록시 — ②~④만, 정규화
  r = await call(wh, 'GET', '/api/warehouse/samples?force=1');
  j = r.json(); assert.equal(j.ok, true); assert.equal(j.items.length, 2);
  assert.deepEqual(j.items.map((x) => x.stage), [3, 4]); assert.equal(j.items[0].title, 'Rótula inferior');

  // 4. 바로 전송(키 있음) — SYD 운송장 → ⑤
  r = await call(wh, 'POST', '/api/warehouse/samples/records', { code_kind: 'syd', code: '1505033', event: 'shipped', carrier: 'DHL', tracking: 'dhl 99887766' });
  j = r.json(); assert.equal(j.push.status, 'sent', JSON.stringify(j)); assert.equal(j.record.result.stage, 5); assert.equal(j.record.tracking, 'DHL99887766');
  assert.equal(M.S.samples[1].stage, 5); assert.equal(M.S.samples[1].tracking, 'DHL99887766');

  // 5. 같은 ref 다시 보내기 — 응답이 끊겨 ERP 는 pending 으로 남은 경우 → repeat · 사진 안 늘어남
  const nPh = M.S.photos.size;
  await query(`UPDATE wh_sample_records SET push_status='pending', next_try_at=now() WHERE id=$1`, [id1]);
  q = await K.runQueue();
  row = (await query(`SELECT push_status, result FROM wh_sample_records WHERE id=$1`, [id1])).rows[0];
  assert.equal(row.push_status, 'sent'); assert.equal(row.result.repeat, true); assert.equal(M.S.photos.size, nPh);
  r = await call(wh, 'POST', `/api/warehouse/samples/records/${id1}/resend`, {});
  assert.equal(r.statusCode, 409, '이미 반영된 기록은 다시 보내지 않는다');

  // 6. 계획표에 없는 OE → 새 샘플
  r = await call(wh, 'POST', '/api/warehouse/samples/records', { code_kind: 'oe', code: '51350-TF0-003', event: 'received', qty: 1, weight_kg: 0.4, photos: [IMG2, IMG] });
  j = r.json(); assert.equal(j.push.status, 'sent'); assert.equal(j.record.result.created, true); assert.equal(j.record.result.photos_added, 1, '같은 사진은 플랫폼이 한 번만');
  assert.equal(M.S.samples.at(-1).src, 'erp');

  // 7. 틀린 키 → pending(키 오류) · 뒤 기록은 이번 회차에 안 보냄
  process.env.REFATRIX_SAMPLE_TRK_KEY = 'k-bad';
  r = await call(wh, 'POST', '/api/warehouse/samples/records', { code_kind: 'syd', code: '1006200', event: 'packed' });
  j = r.json(); assert.equal(j.push.status, 'pending'); assert.match(j.record.last_error, /CLAVE_INVALIDA/);
  const idBad = j.record.id;
  r = await call(wh, 'GET', '/api/warehouse/samples?force=1');
  assert.equal(r.json().error, 'key_invalid');
  process.env.REFATRIX_SAMPLE_TRK_KEY = 'k-good';
  await query(`UPDATE wh_sample_records SET next_try_at=now() WHERE id=$1`, [idBad]);
  q = await K.runQueue(); assert.equal(q.sent, 1);

  // 8. 줄 오류 → error → 코드 고쳐 다시 보내기
  r = await call(wh, 'POST', '/api/warehouse/samples/records', { code_kind: 'code', code: 'ZZERR01', event: 'received' });
  j = r.json(); assert.equal(j.push.status, 'error'); assert.equal(j.record.last_error, 'codigo_invalido');
  const idErr = j.record.id;
  q = await K.runQueue(); assert.equal(q.ran, 0, '오류 건은 자동 재시도하지 않는다');
  r = await call(wh, 'GET', '/api/warehouse/samples/records?status=error');
  assert.equal(r.json().items.length, 1); assert.equal(r.json().error, 1);
  r = await call(wh, 'POST', `/api/warehouse/samples/records/${idErr}/resend`, { code: 'cq0101', code_kind: 'code' });
  j = r.json(); assert.equal(j.push.status, 'sent'); assert.equal(j.record.code, 'CQ0101');

  // 9. 통신 실패 → pending · 시도 횟수 · 다음 시각이 미래
  M.S.down = true;
  r = await call(wh, 'POST', '/api/warehouse/samples/records', { code_kind: 'oe', code: '48820-0D010', event: 'packed' });
  j = r.json(); assert.equal(j.push.status, 'pending'); assert.equal(j.record.push_attempts, 1);
  assert.ok(new Date(j.record.next_try_at) > new Date(), '백오프');
  q = await K.runQueue(); assert.equal(q.ran, 0, '아직 차례 아님');
  M.S.down = false;
  await query(`UPDATE wh_sample_records SET next_try_at=now() WHERE id=$1`, [j.record.id]);
  q = await K.runQueue(); assert.equal(q.sent, 1);

  // 10. 삭제 — 보낸 건 못 지움, 대기 건은 지움
  r = await call(wh, 'POST', `/api/warehouse/samples/records/${id1}/remove`, {}); assert.equal(r.statusCode, 409);
  process.env.REFATRIX_SAMPLE_TRK_KEY = '';
  r = await call(wh, 'POST', '/api/warehouse/samples/records', { code_kind: 'oe', code: 'ABC-123', event: 'received' });
  const idDel = r.json().record.id;
  r = await call(wh, 'POST', `/api/warehouse/samples/records/${idDel}/remove`, {}); assert.equal(r.statusCode, 200);
  r = await call(wh, 'GET', '/api/warehouse/samples/records');
  assert.ok(!r.json().items.some((x) => x.id === idDel));
  process.env.REFATRIX_SAMPLE_TRK_KEY = 'k-good';

  // 11. 400 검사 · 사진 · 권한
  r = await call(wh, 'POST', '/api/warehouse/samples/records', { code_kind: 'oe', code: 'A', event: 'received' });
  assert.equal(r.statusCode, 400); assert.equal(r.json().error, 'bad_code'); assert.ok(r.json().note);
  r = await call(wh, 'GET', '/api/warehouse/samples/records?code=51350TF0');
  const recP = r.json().items[0]; assert.equal(recP.photo_ids.length, 2);
  r = await call(wh, 'GET', '/api/warehouse/samples/photo/' + recP.photo_ids[0]);
  assert.equal(r.json().image_data, IMG2);
  r = await call(sales, 'GET', '/api/warehouse/samples/records'); assert.equal(r.statusCode, 403);
  r = await call(sales, 'POST', '/api/warehouse/samples/records', { code_kind: 'oe', code: 'ABC-123', event: 'received' }); assert.equal(r.statusCode, 403);
  r = await call(dir, 'GET', '/api/warehouse/samples/state'); assert.equal(r.statusCode, 200); assert.equal(r.json().enabled, true);
  const roAccess = (await query(`SELECT access FROM user_page_access WHERE user_id=$1`, [ro])).rows[0];
  if (roAccess && roAccess.access === 'view') {
    r = await call(ro, 'POST', '/api/warehouse/samples/records', { code_kind: 'oe', code: 'ABC-123', event: 'received' });
    assert.equal(r.statusCode, 403); assert.equal(r.json().error, 'read_only');
  }
  r = await app.inject({ method: 'GET', url: '/api/warehouse/samples/records' }); assert.equal(r.statusCode, 401);
});
