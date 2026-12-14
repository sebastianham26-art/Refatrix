// =====================================================================
// pf_api_1202.test.mjs — 2026-12-02 · [REFATRIX-API-PROTOCOL] 플랫폼 요청 API 점검 · 추가분
//   A. 순수 — mergeVehicle(이미 있는 차종 갱신 규칙)
//   B. 실제 서버 + PostgreSQL(TEST_PG_URL) — 프로토콜 8번 시험 ①~⑥ 그대로 + health · GET q 없음
//      ① 새 차종 201  ② 같은 차종 + OE 추가 → 200 existed · updated.oe ≥ 1 · sales_ytd 갱신 · 연식은 빈 칸만
//      ③ brand 없음 422  ④ CORS preflight(Origin netlify · Authorization) 204
//      ⑤ 제품 목록 oe · baw · grob · vazlo · kyb · moog · yoko + refs · ?fields=
//      ⑥ confirm 으로 oe 끝에 번호 추가 → 200 · rev 바뀜 · OE 색인(product_oe_codes) 즉시 · 이력(note · 사용자 · 이전→새)
//         같은 rev 로 다시 → 409 + message · current
//   실행: TEST_PG_URL=postgres://... node --test --test-concurrency=1 test/pf_api_1202.test.mjs
// =====================================================================
import { test, after } from 'node:test';
import assert from 'node:assert/strict';

const PG = process.env.TEST_PG_URL || '';
if (PG) process.env.DATABASE_URL = PG;
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-pf-1202';
process.env.PRODUCT_PUSH_DEBOUNCE_MS = '20';
const V = await import('../src/pfVehicles.js');

test('A. mergeVehicle — 이미 있는 차종 갱신 규칙', () => {
  const cur = { year_from: 2025, year_to: null, segment: 'A0 SUV', origin: '', sales_ytd: 100,
    oe_ref: [{ cat: 'BALL JOINT', pos: 'Front Lower', oe: '4017020200', price: 1816.76, src: 'a' }] };
  // 같은 cat+pos(대소문자 다름)는 바꾸고 새 자리는 붙인다 · 판매 대수 · 원산지 갱신 · 연식은 이미 있으면 그대로
  let m = V.mergeVehicle(cur, V.normVehicleInput({ brand: 'G', model: 'X', year_from: 2019, sales_ytd: 4125, origin: 'China', segment: '',
    oe: [{ cat: 'ball joint', pos: 'FRONT LOWER', oe: '40170-20201', price: 1900 }, { cat: 'CONTROL ARM', pos: 'Front Lower LH', oe: '4017031900', price: 3470.34 }] }));
  assert.deepEqual(m.fields, ['sales_ytd', 'origin']);
  assert.equal(m.oe, 2);
  assert.equal(m.set.oe_ref.length, 2); assert.equal(m.set.oe_ref[0].oe, '40170-20201'); assert.equal(m.set.oe_ref[1].cat, 'CONTROL ARM');
  assert.equal(m.set.year_from, undefined, '사람이 고친(이미 있는) 연식은 덮어쓰지 않는다');
  // OE 번호가 하이픈만 다르고 단가 같으면 바뀐 것이 아니다 · 빈 배열이면 그대로
  m = V.mergeVehicle(cur, V.normVehicleInput({ brand: 'G', model: 'X', oe: [{ cat: 'BALL JOINT', pos: 'Front Lower', oe: '40170-20200', price: 1816.76, src: 'b' }] }));
  assert.equal(m.oe, 0);
  m = V.mergeVehicle(cur, V.normVehicleInput({ brand: 'G', model: 'X', oe: [] }));
  assert.deepEqual(m, { set: {}, fields: [], oe: 0, dup: 0 });
  // 연식 빈 칸 채우기 — 거꾸로 되는 값은 채우지 않는다
  m = V.mergeVehicle({ year_from: null, year_to: null, oe_ref: [] }, V.normVehicleInput({ brand: 'G', model: 'X', year_from: 2024, year_to: 2026 }));
  assert.deepEqual(m.fields, ['year_from', 'year_to']);
  m = V.mergeVehicle({ year_from: 2025, year_to: null, oe_ref: [] }, V.normVehicleInput({ brand: 'G', model: 'X', year_to: 2023 }));
  assert.deepEqual(m.fields, []);
});

test('B. 프로토콜 8번 시험 ①~⑥ + health', { skip: !PG && 'TEST_PG_URL 없음' }, async (t) => {
  const { query, pool } = await import('../src/db.js');
  const XM = await import('../src/xrefMaster.js');
  const TAG = 'PFZ' + String(Date.now() % 9000 + 1000).replace(/\d/g, (d) => 'ABCDEFGHIJ'[d]);
  const BR = TAG + 'GEELY';
  const MINE = `SELECT id FROM products WHERE code LIKE '${TAG}%'`;
  let vid = null;
  async function cleanup() {
    for (const tb of ['pf_catalog_confirms', 'pf_catalog_review', 'product_change_log', 'product_syd_codes', 'product_applications', 'product_oe_codes', 'product_xref_codes'])
      await query(`DELETE FROM ${tb} WHERE product_id IN (${MINE})`).catch(() => {});
    await query(`DELETE FROM crm_customer_outbox WHERE entity='product'`).catch(() => {});
    await query(`DELETE FROM products WHERE id IN (${MINE})`).catch(() => {});
    await query(`DELETE FROM pf_vehicles WHERE brand ILIKE '${TAG}%' OR ref LIKE '${TAG}%'`).catch(() => {});
    await query(`DELETE FROM xref_master_versions WHERE filename LIKE '${TAG}%'`).catch(() => {});
  }
  after(async () => { await cleanup().catch((e) => console.error('cleanup', e.message)); await pool.end().catch(() => {}); setTimeout(() => process.exit(process.exitCode || 0), 300); });

  const SV = await import('../src/surveyViewer.js');
  const keepLog = SV.platformApi.log;
  SV.platformApi.log = async (tok) => (tok.startsWith('aaaaaaaa') ? { ok: true } : { ok: false, invalid: true });
  t.after(() => { SV.platformApi.log = keepLog; });
  const { buildApp } = await import('../src/server.js');
  const app = buildApp(); await app.ready();
  t.after(() => app.close());
  const call = (h, method, url, payload) => app.inject({ method, url, payload, headers: h });
  const one = async (sql, a) => (await query(sql, a)).rows[0];
  await cleanup();

  // ── health — 인증 없이 ──
  let r = await call({}, 'GET', '/api/pf-catalog/health');
  assert.equal(r.statusCode, 200, r.body);
  assert.equal(r.json().ok, true); assert.equal(r.json().migrations.pf_vehicles, true); assert.ok(r.json().routes.includes('vehicles'));

  // ── 로그인 ──
  const lg = await call({}, 'POST', '/api/pf-catalog/login', { token: 'aaaaaaaa-1111-4111-8111-111111111111', name: 'test', user_key: '1' });
  assert.equal(lg.statusCode, 200, lg.body);
  const H = { authorization: 'Bearer ' + lg.json().token };
  const url = '/api/pf-catalog/vehicles';

  // ① 새 차종 → 201
  r = await call(H, 'POST', url, { brand: BR, model: 'EX2', year_from: 2025, source: 'refatrix-market', ref: `${TAG}|NEW|GEELY|EX2`,
    oe: [{ cat: 'BALL JOINT', pos: 'Front Lower', oe: '4017020200', price: 1816.76 }] });
  assert.equal(r.statusCode, 201, r.body);
  const v1 = r.json().vehicle;
  assert.equal(r.json().existed, false); assert.equal(v1.created_by, 'test');

  // ② 같은 차종(대소문자 · 하이픈 달라도) 다시 + OE 추가 → 200 existed · updated.oe ≥ 1
  r = await call(H, 'POST', url, { brand: BR.toLowerCase(), model: 'ex-2', year_from: 2019, year_to: 2030, segment: 'A0 SUV', origin: 'China', sales_ytd: 4125,
    source: 'refatrix-market', ref: `${TAG}|NEW|GEELY|EX2`,
    oe: [{ cat: 'BALL JOINT', pos: 'Front Lower', oe: '4017020200', price: 1816.76 }, { cat: 'CONTROL ARM', pos: 'Front Lower LH', oe: '4017031900', price: 3470.34, src: '견적서' }] });
  assert.equal(r.statusCode, 200, r.body);
  let j = r.json();
  assert.equal(j.existed, true); assert.equal(j.vehicle.id, v1.id);
  assert.equal(j.updated.oe, 1, '새 줄 1 · 같은 줄은 그대로');
  assert.deepEqual(j.updated.fields.sort(), ['origin', 'sales_ytd', 'segment', 'year_to'].sort());
  assert.equal(j.vehicle.year_from, 2025, '있던 연식은 덮어쓰지 않는다'); assert.equal(j.vehicle.year_to, 2030, '빈 끝 연식은 채운다');
  assert.equal(j.vehicle.sales_ytd, 4125); assert.equal(j.vehicle.oe_ref.length, 2);
  // 같은 내용 다시 → 바뀐 것 없음
  r = await call(H, 'POST', url, { brand: BR, model: 'EX2', sales_ytd: 4125, oe: [] });
  assert.deepEqual(r.json().updated, { oe: 0, dup: 0, fields: [] });
  // 동시에 OE 두 건 — 둘 다 남는다(읽은 판 확인 후 다시)
  await Promise.all([['SHOCK', 'Rear', '111'], ['TIE ROD', 'Front', '222']].map(([cat, pos, oe]) => call(H, 'POST', url, { brand: BR, model: 'EX2', oe: [{ cat, pos, oe }] })));
  assert.equal((await one(`SELECT jsonb_array_length(oe_ref) AS n FROM pf_vehicles WHERE id=$1`, [v1.id])).n, 4);

  // ③ brand 없음 → 422
  r = await call(H, 'POST', url, { model: 'EX2' });
  assert.equal(r.statusCode, 422); assert.deepEqual(r.json(), { error: 'brand/model 필수' });

  // ④ CORS preflight
  r = await app.inject({ method: 'OPTIONS', url, headers: { origin: 'https://refatrix-platform.netlify.app',
    'access-control-request-method': 'POST', 'access-control-request-headers': 'authorization,content-type' } });
  assert.equal(r.statusCode, 204);
  assert.equal(r.headers['access-control-allow-origin'], 'https://refatrix-platform.netlify.app');
  assert.match(String(r.headers['access-control-allow-methods']), /POST/);
  assert.match(String(r.headers['access-control-allow-headers']).toLowerCase(), /authorization/);

  // GET — q 없으면 시장 데이터 차종 전부
  r = await call(H, 'GET', url);
  assert.equal(r.statusCode, 200);
  assert.ok(r.json().items.some((x) => x.id === v1.id && 'app_year_from' in x && 'products' in x));

  // ⑤ 제품 목록 — oe · 경쟁사 코드
  const p = await one(`INSERT INTO products (code, name, scode, oe, app, material, list_price, stock_qty) VALUES ($1,'BRAZO',$2,'54500-1E000','KIA Rio 2018','STEEL',100,5) RETURNING id`, [TAG + 'CB1', TAG + 'S-777']);
  await query(`INSERT INTO product_syd_codes (product_id, syd_code) VALUES ($1,$2)`, [p.id, TAG + 'S-777']);
  await query(`INSERT INTO product_oe_codes (product_id, oe_code, oe_norm, rel, source) VALUES ($1,'54500-1E000','545001E000','oe','master')`, [p.id]);
  vid = Number((await one(`INSERT INTO xref_master_versions (filename, is_active) VALUES ($1, true) RETURNING id`, [TAG + '_x.xlsx'])).id);
  await query(`INSERT INTO xref_master_rows (version_id, row_no, codes) VALUES ($1, 2, '{}'::jsonb)`, [vid]);
  for (const [b, c] of [['SYD', TAG + 'S-777'], ['BAW', 'BW1234'], ['GROB', 'GR-55'], ['GROB', 'GR-56'], ['VAZLO', 'V778']])
    await query(`INSERT INTO xref_master_codes (version_id, row_no, brand, code, norm_code) VALUES ($1,2,$2,$3,$4)`, [vid, b, c, c.toUpperCase().replace(/[^A-Z0-9]/g, '')]);
  await query(`INSERT INTO product_xref_codes (product_id, xref_code, norm_code, brand) VALUES ($1,'K500','K500','MOOG'), ($1,'YK-1','YK1','YOKOMITSU'), ($1,'BW1234','BW1234','BAW')`, [p.id]);
  XM.setXrefMasterReady(true); XM.invalidateXrefMaster();
  r = await call(H, 'GET', `/api/pf-catalog/items?q=${TAG}CB1&active=all&limit=5&offset=0`);
  assert.equal(r.statusCode, 200, r.body);
  let it = r.json().items[0];
  for (const f of ['id', 'code', 'name', 'scode', 'app', 'oe', 'material', 'rev']) assert.ok(f in it, f);
  assert.equal(it.oe, '54500-1E000');
  // 2026-12-14 · 마스터 BAW 는 baw_xref 로 옮겼다 — baw 는 ERP 제품 BAW 칸(여기선 비어 있음)
  assert.equal(it.baw_xref, 'BW1234', '마스터 · 교차참조 중복은 한 번');
  assert.equal(it.baw, '', 'ERP 제품 BAW 칸(0385) — 비어 있음');
  assert.equal(it.grob, 'GR-55 // GR-56'); assert.equal(it.vazlo, 'V778'); assert.equal(it.moog, 'K500'); assert.equal(it.yoko, 'YK-1'); assert.equal(it.kyb, '');
  assert.deepEqual(it.refs, { BAW: 'BW1234', GROB: 'GR-55 // GR-56', VAZLO: 'V778', MOOG: 'K500', YOKO: 'YK-1' });
  r = await call(H, 'GET', `/api/pf-catalog/items?q=${TAG}CB1&active=all&limit=5&offset=0&fields=code,scode,oe,baw,grob,vazlo`);
  assert.deepEqual(Object.keys(r.json().items[0]).sort(), ['baw', 'code', 'grob', 'id', 'oe', 'rev', 'scode', 'vazlo']);
  assert.equal(r.json().total, 1);

  // ⑥ confirm — oe 끝에 번호 추가 → 200 · rev 바뀜
  const loaded = { name: it.name, scode: it.scode, app: it.app, oe: it.oe, material: it.material };
  const rev0 = it.rev;
  const note = 'SYD 카탈로그 확인완료 · OE 수정';   // 일반 확인완료(샘플 계획표 OE 추가는 아래 12-02b)
  r = await call(H, 'POST', `/api/pf-catalog/items/${p.id}/confirm`, { fields: { ...loaded, oe: '54500-1E000 // 54500-1G999' }, resolve: {}, note, loaded, rev: rev0 });
  assert.equal(r.statusCode, 200, r.body);
  assert.equal(r.json().item.oe, '54500-1E000 // 54500-1G999');
  assert.notEqual(r.json().item.rev, rev0, 'rev 증가');
  assert.deepEqual(Object.keys(r.json().applied), ['oe']);
  // OE 색인 즉시(제품 검색 · 제품찾기가 읽는 표)
  const oes = (await query(`SELECT oe_norm FROM product_oe_codes WHERE product_id=$1 ORDER BY oe_norm`, [p.id])).rows.map((x) => x.oe_norm);
  assert.deepEqual(oes, ['545001E000', '545001G999']);
  // 이력 — note · 사용자 · 이전 → 새
  const h = await one(`SELECT pf_user_name, note, applied FROM pf_catalog_confirms WHERE product_id=$1 ORDER BY id DESC LIMIT 1`, [p.id]);
  assert.equal(h.pf_user_name, 'test'); assert.equal(h.note, note);
  assert.deepEqual([h.applied.oe.from, h.applied.oe.to], ['54500-1E000', '54500-1E000 // 54500-1G999']);
  const log = await one(`SELECT source, changes FROM product_change_log WHERE product_id=$1 ORDER BY id DESC LIMIT 1`, [p.id]);
  assert.equal(log.source, 'platform'); assert.equal(log.changes._pf.to, 'test');
  // 가격 · 재고 불변
  assert.deepEqual(await one(`SELECT list_price::float AS lp, stock_qty::float AS sq FROM products WHERE id=$1`, [p.id]), { lp: 100, sq: 5 });

  // 같은 rev 로 다시 → 409 + message · current
  r = await call(H, 'POST', `/api/pf-catalog/items/${p.id}/confirm`, { fields: { ...loaded, oe: '54500-1E000 // 99999' }, loaded, rev: rev0 });
  assert.equal(r.statusCode, 409, r.body);
  j = r.json();
  assert.equal(j.error, 'stale_review', '카탈로그 점검 화면이 쓰는 코드 그대로');
  assert.match(j.message, /다른 사람이 먼저 고쳤습니다/);
  assert.equal(j.current.oe, '54500-1E000 // 54500-1G999');
  assert.equal((await one(`SELECT oe FROM products WHERE id=$1`, [p.id])).oe, '54500-1E000 // 54500-1G999', '409 면 아무것도 안 바뀜');

  // ── 12-02b · 샘플 계획표 OE 추가 — 확인완료로 기록하지 않는다 ──
  const st = async (pid) => (await call(H, 'GET', `/api/pf-catalog/items/${pid}`)).json();
  const nConf = async (pid) => (await one(`SELECT count(*)::int AS n FROM pf_catalog_confirms WHERE product_id=$1`, [pid])).n;
  const q = await one(`INSERT INTO products (code, name, oe, list_price, stock_qty) VALUES ($1,'BRAZO','54500-1E000',100,5) RETURNING id`, [TAG + 'CB2']);
  assert.equal((await st(q.id)).status, 'pending');
  // 전용 주소 — 새 번호만 붙이고, 있는 번호(하이픈 달라도)는 건너뜀
  r = await call(H, 'POST', `/api/pf-catalog/items/${q.id}/oe-add`, { oe: ['545001E000', '54500-1G999'], note: '샘플 계획표 · 견적 OE 추가 · P1', source: 'refatrix-sample-plan' });
  assert.equal(r.statusCode, 200, r.body);
  assert.deepEqual(r.json().added, ['54500-1G999']); assert.deepEqual(r.json().already, ['545001E000']);
  assert.equal(r.json().item.oe, '54500-1E000 // 54500-1G999');
  assert.equal(r.json().item.status, 'pending', '미검토 그대로 — 확인완료 아님');
  assert.equal(r.json().item.confirmed_at, null); assert.equal(await nConf(q.id), 0);
  assert.equal((await one(`SELECT count(*)::int AS n FROM pf_catalog_review WHERE product_id=$1`, [q.id])).n, 0, '카탈로그 점검 기록 안 만듦');
  assert.deepEqual((await query(`SELECT oe_norm FROM product_oe_codes WHERE product_id=$1 ORDER BY oe_norm`, [q.id])).rows.map((x) => x.oe_norm), ['545001E000', '545001G999']);
  let lg2 = await one(`SELECT source, changes FROM product_change_log WHERE product_id=$1 ORDER BY id DESC LIMIT 1`, [q.id]);
  assert.equal(lg2.source, 'sample_plan'); assert.equal(lg2.changes._note.to, '샘플 계획표 · 견적 OE 추가 · P1'); assert.equal(lg2.changes._pf.to, 'test');
  assert.deepEqual([lg2.changes.oe.from, lg2.changes.oe.to], ['54500-1E000', '54500-1E000 // 54500-1G999']);
  // 같은 번호 다시 → 바뀐 것 없음 · 이력 안 늘어남
  r = await call(H, 'POST', `/api/pf-catalog/items/${q.id}/oe-add`, { oe: '54500 1G999' });
  assert.deepEqual(r.json().added, []);
  assert.equal((await one(`SELECT count(*)::int AS n FROM product_change_log WHERE product_id=$1`, [q.id])).n, 1);
  assert.equal((await call(H, 'POST', `/api/pf-catalog/items/${q.id}/oe-add`, { oe: '' })).statusCode, 422);
  assert.equal((await call(H, 'POST', `/api/pf-catalog/items/99999999/oe-add`, { oe: 'X1234' })).statusCode, 404);
  // 동시에 두 번호 — 둘 다 남는다(서버가 지금 값에 붙임)
  await Promise.all(['A-111', 'B-222'].map((x) => call(H, 'POST', `/api/pf-catalog/items/${q.id}/oe-add`, { oe: x })));
  const oeNow = (await one(`SELECT oe FROM products WHERE id=$1`, [q.id])).oe;
  assert.ok(oeNow.includes('A-111') && oeNow.includes('B-222'), oeNow);

  // 과도기: 플랫폼 v12 가 confirm 으로 보낸 샘플 계획표 요청 → OE 만 추가, 확인완료 아님
  it = await st(q.id);
  const ld = { name: it.name, scode: it.scode, app: it.app, oe: it.oe, material: it.material };
  r = await call(H, 'POST', `/api/pf-catalog/items/${q.id}/confirm`, { fields: { ...ld, oe: it.oe + ' // 54500-1H000' }, resolve: {},
    note: '샘플 계획표 · 견적 OE 추가 · P1 · KIA Rio … · CONTROL ARM Front Lower LH', loaded: ld, rev: 'whatever-old' });
  assert.equal(r.statusCode, 200, r.body);
  assert.equal(r.json().mode, 'oe_add'); assert.deepEqual(r.json().added, ['54500-1H000']); assert.ok(r.json().applied.oe);
  assert.equal(r.json().item.status, 'pending'); assert.equal(await nConf(q.id), 0);

  // 이미 확인완료였던 품목 — OE 를 붙이면 기존 규칙대로 「재확인」(확인완료 기록 · 횟수는 그대로)
  it = await st(p.id);
  assert.equal(it.status, 'ok'); const cc = it.confirm_count;
  r = await call(H, 'POST', `/api/pf-catalog/items/${p.id}/oe-add`, { oe: '54500-1J000' });
  assert.equal(r.json().item.status, 'changed'); assert.equal(r.json().item.confirm_count, cc); assert.equal(await nConf(p.id), 1);

  // 보통 확인완료(note 없음)는 예전 그대로 확인완료
  it = await st(q.id);
  r = await call(H, 'POST', `/api/pf-catalog/items/${q.id}/confirm`, { fields: { name: it.name }, loaded: { name: it.name }, rev: it.rev });
  assert.equal(r.statusCode, 200, r.body); assert.equal(r.json().item.status, 'ok');

  // health 에 oe-add
  assert.ok((await call({}, 'GET', '/api/pf-catalog/health')).json().routes.includes('oe-add'));

  // ── 12-02d · 차량 도면 — 적용차종 미연결이어도 플랫폼 견적 OE 와 같은 OE 제품을 보여 준다 ──
  const { hashPin } = await import('../src/auth.js');
  const dir = Number((await one(`INSERT INTO users (name, role, pin_hash, login_id) VALUES ($1,'director',$2,$3) RETURNING id`, [TAG + 'dir', hashPin('4321'), (TAG + 'dir').toLowerCase()])).id);
  t.after(async () => { await query(`DELETE FROM audit_log WHERE user_id=$1`, [dir]).catch(() => {}); await query(`DELETE FROM users WHERE id=$1`, [dir]).catch(() => {}); });
  const D = { authorization: 'Bearer ' + app.jwt.sign({ sub: dir }) };
  // EX2 의 oe_ref: BALL JOINT Front Lower 4017020200 · CONTROL ARM Front Lower LH 4017031900 …
  const pb = await one(`INSERT INTO products (code, name, oe, list_price, stock_qty) VALUES ($1,'ROTULA INFERIOR','40170-20200',100,4) RETURNING id`, [TAG + 'CB9']);
  await query(`INSERT INTO product_oe_codes (product_id, oe_code, oe_norm, rel, source) VALUES ($1,'40170-20200','4017020200','oe','master')`, [pb.id]);
  const pc = await one(`INSERT INTO products (code, name, oe, app, list_price, stock_qty, mount_pos) VALUES ($1,'BRAZO CONTROL','4017031900',$2,100,2,'앞 하 좌') RETURNING id`, [TAG + 'CA9', BR + ' EX2 2025-2026']);
  await query(`INSERT INTO product_oe_codes (product_id, oe_code, oe_norm, rel, source) VALUES ($1,'4017031900','4017031900','oe','master')`, [pc.id]);
  await query(`INSERT INTO product_applications (product_id, app_text, maker, model, year_from, year_to) VALUES ($1,$2,$3,'EX2',2025,2026)`, [pc.id, BR + ' EX2 2025-2026', BR]);
  let vm = await call(D, 'GET', `/api/products/vehicle-map?maker=${encodeURIComponent(BR)}&model=EX2&year=2025`);
  assert.equal(vm.statusCode, 200, vm.body);
  let byCode = new Map(vm.json().items.map((x) => [x.code, x]));
  const b9 = byCode.get(TAG + 'CB9'), a9 = byCode.get(TAG + 'CA9');
  assert.ok(b9, 'OE 일치 제품이 보인다'); assert.equal(b9.via, 'oe');
  assert.deepEqual(b9.oe_hit, [{ oe: '4017020200', cat: 'BALL JOINT', pos: 'Front Lower' }]);
  assert.deepEqual([b9.pos.blocks, b9.pos.levels, b9.pos.src], [['front'], ['lower'], 'pf_oe'], '장착위치 없으면 견적서 위치');
  assert.equal(b9.stock_qty, 4);
  assert.ok(a9, '적용차종 연결 제품'); assert.equal(a9.via, 'app', '적용차종으로 나온 것은 그대로(중복 없음)');
  assert.equal(vm.json().items.filter((x) => x.code === TAG + 'CA9').length, 1);
  assert.equal(vm.json().counts.ctr_by_oe, 1);
  // 12-02e · OE 만 있는 부품(ERP 제품 없음 · 애프터마켓 미개발) — SHOCK Rear 111 · TIE ROD Front 222
  const op = vm.json().oe_parts;
  assert.deepEqual(op.map((x) => [x.name, x.oe, x.cat, x.pos && x.pos.blocks]).sort(), [['SHOCK', ['111'], 'shock', ['rear']], ['TIE ROD', ['222'], 'tie', ['front']]].sort());
  assert.equal(vm.json().counts.oe_only, 2);
  assert.ok(!op.some((x) => x.oe.includes('4017020200') || x.oe.includes('4017031900')), 'ERP 제품과 맞은 OE 는 빠진다');
  assert.ok('price' in op[0] && 'at' in op[0], '12-04 v3 · 「견적 OE (미연결)」 은 견적 단가 · 날짜를 함께 보낸다(12-02e 의 「가격 안 보냄」 을 바꿈)');
  // 신규 차종 연식 범위(2025~2030) 밖이면 OE 로 찾지 않는다
  vm = await call(D, 'GET', `/api/products/vehicle-map?maker=${encodeURIComponent(BR)}&model=EX2&year=2019`);
  assert.equal(vm.json().items.some((x) => x.via === 'oe'), false);
  await query(`DELETE FROM product_applications WHERE product_id IN (${MINE})`);
});
