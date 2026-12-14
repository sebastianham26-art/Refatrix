// =====================================================================
// pf_v3_1204.test.mjs — 2026-12-04 · REFATRIX-API-PROTOCOL v3 (차종 OE 덧붙이기 · 기존 차종 찾기 · 연결 상태)
//   A. 순수 — 브랜드 반복 빼기 · 차체 단어 · 비교 키 · append/replace 합치기 · ERP 모델 고르기
//   B. 실제 서버 + PostgreSQL(TEST_PG_URL) — 프로토콜 11번 ①~⑪
//      ② 신규 201 · ③ 기존 차종(ERP 제품찾기 K3) append 200 existed · 56540AW000 unlinked · ④ 다시 → oe 0 · dup 2
//      ⑤ 같은 cat+pos 다른 OE → 기존 줄 유지 + 새 줄 · ⑥ 422 · ⑦ GET vehicles?q=K3 · ⑧ GET vehicles/oe
//      ⑩ confirm 으로 OE 추가 → 같은 OE 줄 linked · ⑪ health · 예전 플랫폼 이름 줄 → ERP 키로 옮김 · ctr 힌트 · 제품 검색 pf_oe
//   실행: TEST_PG_URL=postgres://... node test/pf_v3_1204.test.mjs
// =====================================================================
import { test, after } from 'node:test';
import assert from 'node:assert/strict';

const PG = process.env.TEST_PG_URL || '';
if (PG) process.env.DATABASE_URL = PG;
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-pf-1204';
process.env.PRODUCT_PUSH_DEBOUNCE_MS = '20';
const V = await import('../src/pfVehicles.js');

test('A. 이름 비교 · 합치기 규칙 (순수)', () => {
  assert.equal(V.stripBrand('KIA', 'KIA K3 Sedán'), 'K3 Sedán');
  assert.equal(V.stripBrand('Mercedes-Benz', 'Mercedes Benz Clase C'), 'Clase C', '브랜드 낱말 여러 개');
  assert.equal(V.stripBrand('KIA', 'KIA'), 'KIA', '모델이 브랜드뿐이면 그대로');
  assert.equal(V.stripBrand('KIA', 'Kiamo X'), 'Kiamo X', '낱말 경계');
  assert.deepEqual(V.modelKeys('KIA', 'KIA K3 Sedán'), { full: 'KIAK3SEDAN', plain: 'K3SEDAN', core: 'K3' });
  assert.equal(V.coreKey('Hilux Pick Up'), 'HILUX'); assert.equal(V.coreKey('Tornado PICKUP Cab'), 'TORNADO');
  assert.equal(V.coreKey('Van'), 'VAN', '전부 차체 단어면 그대로');
  const n = V.normVehicleInput({ brand: 'KIA', model: 'KIA K3 Sedán', mode: 'append', existing: true,
    oe: [{ cat: 'INNER TIE ROD', pos: 'Front', oe: '56540AW000', price: 735.72, ctr: '' }, { cat: 'X', oe: '1', price: null }] });
  assert.equal(n.model, 'K3 Sedán'); assert.equal(n.norm_key, 'KIA|K3SEDAN'); assert.equal(n.core_key, 'K3');
  assert.equal(n.mode, 'append'); assert.equal(n.existing, true); assert.equal(n.oe[1].price, null, 'null 단가는 0 이 아니다');
  assert.equal(V.normVehicleInput({ brand: 'A', model: 'B' }).mode, 'replace', 'mode 없으면 11-28 규칙');

  // append — (cat, pos, OE 정규화) 같으면 dup · 같은 cat+pos 다른 OE 는 새 줄(기존 줄 유지)
  const cur = [{ cat: 'INNER TIE ROD', pos: 'Front', oe: '56540-AW000', price: 700, src: 'a', ctr: '', by: 'x', at: '2026-12-01T00:00:00Z' }];
  let m = V.mergeOe(cur, [{ cat: 'inner tie rod', pos: 'FRONT', oe: '56540AW000', price: 735.72, src: 'b' }], 'append', { by: 'y', at: '2026-12-04T00:00:00Z' });
  assert.deepEqual([m.oe, m.dup, m.list.length], [0, 1, 1]);
  assert.deepEqual([m.list[0].price, m.list[0].src, m.list[0].at, m.list[0].by, m.list[0].oe], [735.72, 'b', '2026-12-04T00:00:00Z', 'x', '56540-AW000'], 'price · src · 날짜만 최신');
  m = V.mergeOe(cur, [{ cat: 'INNER TIE ROD', pos: 'Front', oe: '56540AW999', price: 1 }], 'append', { by: 'y', at: 't' });
  assert.deepEqual([m.oe, m.dup, m.list.length, m.list[0].oe, m.list[1].by], [1, 0, 2, '56540-AW000', 'y']);
  m = V.mergeOe(cur, [{ cat: 'INNER TIE ROD', pos: 'Front', oe: '56540AW999', price: 1 }], 'replace', {});
  assert.deepEqual([m.oe, m.list.length, m.list[0].oe], [1, 1, '56540AW999'], 'replace 는 같은 cat+pos 를 바꾼다');
  m = V.mergeOe(cur, [], 'append', {});
  assert.deepEqual([m.oe, m.dup, m.changed], [0, 0, false], '빈 배열이면 그대로');
  m = V.mergeOe([{ cat: 'A', pos: 'P', oe: '111 // 222' }], [{ cat: 'A', pos: 'P', oe: '222//111' }], 'append', {});
  assert.equal(m.dup, 1, '여러 OE 순서 달라도 같은 줄');

  // ERP 모델 고르기
  const v = V.normVehicleInput({ brand: 'KIA', model: 'KIA K3 Sedán' });
  assert.deepEqual(V.pickErpModel([{ k: 'K3', m: 'K3', n: 14 }, { k: 'K3HB', m: 'K3 HB', n: 3 }, { k: 'RIO', m: 'Rio', n: 50 }], v), { k: 'K3', model: 'K3', n: 14, how: 'core' });
  assert.equal(V.pickErpModel([{ k: 'K3SEDAN', m: 'K3 SEDAN', n: 1 }, { k: 'K3', m: 'K3', n: 14 }], v).k, 'K3SEDAN', 'plain 키가 정확히 같으면 우선');
  assert.equal(V.pickErpModel([{ k: 'K4', m: 'K4', n: 1 }], v), null);
});

test('B. 실제 서버 + PostgreSQL — 프로토콜 v3 11번', { skip: !PG && 'TEST_PG_URL 없음' }, async (t) => {
  const { query, pool } = await import('../src/db.js');
  const TAG = 'PFV' + String(Date.now() % 9000 + 1000).replace(/\d/g, (d) => 'ABCDEFGHIJ'[d]);
  const BR = TAG + 'KIA', GB = TAG + 'GEELY';
  const MINE = `SELECT id FROM products WHERE code LIKE '${TAG}%'`;
  async function cleanup() {
    for (const tb of ['pf_catalog_confirms', 'pf_catalog_review', 'product_change_log', 'product_syd_codes', 'product_applications', 'product_oe_codes', 'product_xref_codes'])
      await query(`DELETE FROM ${tb} WHERE product_id IN (${MINE})`).catch(() => {});
    await query(`DELETE FROM crm_customer_outbox WHERE entity='product'`).catch(() => {});
    await query(`DELETE FROM products WHERE id IN (${MINE})`).catch(() => {});
    await query(`DELETE FROM pf_vehicles WHERE brand ILIKE '${TAG}%' OR ref LIKE '${TAG}%'`).catch(() => {});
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

  // ERP 에 원래 있는 차종 KIA K3 — 제품 적용차종(product_applications)으로만 있다(pf_vehicles 없음)
  const pk = await one(`INSERT INTO products (code, name, oe, app, list_price, stock_qty) VALUES ($1,'TERMINAL EXT','56820-G8000 // 56825BC000',$2,100,3) RETURNING id`, [TAG + 'CE52', BR + ' K3 2019-2024']);
  for (const [c, n] of [['56820-G8000', '56820G8000'], ['56825BC000', '56825BC000']]) await query(`INSERT INTO product_oe_codes (product_id, oe_code, oe_norm, rel, source) VALUES ($1,$2,$3,'oe','master')`, [pk.id, c, n]);
  await query(`INSERT INTO product_applications (product_id, app_text, maker, model, year_from, year_to) VALUES ($1,$2,$3,'K3',2019,2024)`, [pk.id, BR + ' K3 2019-2024', BR]);
  const pi = await one(`INSERT INTO products (code, name, oe, list_price, stock_qty) VALUES ($1,'BIELETA','56540-AW111',100,2) RETURNING id`, [TAG + 'IT1']);
  await query(`INSERT INTO product_oe_codes (product_id, oe_code, oe_norm, rel, source) VALUES ($1,'56540-AW111','56540AW111','oe','master')`, [pi.id]);

  // ⑪ health(인증 없음)
  let r = await call({}, 'GET', '/api/pf-catalog/health');
  assert.equal(r.statusCode, 200);
  assert.equal(r.json().version, '2026-12-14');   // 12-14 sample-results
  assert.deepEqual([r.json().migrations.pf_vehicles, r.json().migrations.pf_vehicle_oe], [true, true]);
  for (const k of ['login', 'items', 'items.create', 'confirm', 'vehicles.get', 'vehicles.post', 'vehicles.oe', 'vehicles']) assert.ok(r.json().routes.includes(k), k);

  // ① CORS preflight
  r = await call({ origin: 'https://refatrix-platform.netlify.app', 'access-control-request-method': 'POST', 'access-control-request-headers': 'authorization,content-type' }, 'OPTIONS', '/api/pf-catalog/vehicles/oe');
  assert.ok([200, 204].includes(r.statusCode), String(r.statusCode));
  assert.equal(r.headers['access-control-allow-origin'], 'https://refatrix-platform.netlify.app');

  const lg = await call({}, 'POST', '/api/pf-catalog/login', { token: 'aaaaaaaa-1111-4111-8111-111111111111', name: 'Sebastian H', user_key: '1' });
  assert.equal(lg.statusCode, 200, lg.body);
  const H = { authorization: 'Bearer ' + lg.json().token };
  const url = '/api/pf-catalog/vehicles';
  r = await call({}, 'GET', '/api/pf-catalog/vehicles/oe');
  assert.equal(r.statusCode, 401, '인증 없으면 401(404 아님)');

  // ② 신규 차종 → 201
  r = await call(H, 'POST', url, { brand: GB, model: 'EX2', year_from: 2025, source: 'refatrix-market', ref: `${TAG}|NEW|GEELY|EX2`,
    oe: [{ cat: 'BALL JOINT', pos: 'Front Lower', oe: '4017020200', price: 1816.76 }] });
  assert.equal(r.statusCode, 201, r.body);
  let j = r.json();
  assert.equal(j.existed, false); assert.deepEqual(j.updated, { oe: 1, dup: 0, fields: [] });
  assert.deepEqual(j.lines, [{ cat: 'BALL JOINT', pos: 'Front Lower', oe: '4017020200', status: 'unlinked', products: [] }]);
  assert.equal(j.warn, ''); assert.deepEqual(j.matches, []);
  assert.equal(j.vehicle.oe_ref[0].by, 'Sebastian H'); assert.ok(j.vehicle.oe_ref[0].at);

  // ③ 기존 차종 K3 · append → 200 existed · ERP 제품찾기 K3 에 붙음 · 56540AW000 unlinked · ctr 힌트 줄 linked
  const k3 = { brand: BR, model: BR + ' K3 Sedán', existing: true, mode: 'append', ref: `${TAG}|M|KIA|KIA K3 Sedán`, source: 'refatrix-market', sales_ytd: 15342,
    oe: [{ cat: 'INNER TIE ROD', pos: 'Front', oe: '56540AW000', price: 735.72, src: '견적서 · KIA · K3 · 02/12/2026', ctr: '' },
      { cat: 'CONTROL ARM', pos: 'Front Lower LH', oe: '54500BCAA0', price: 2356.8, src: '견적서', ctr: '' }] };
  r = await call(H, 'POST', url, k3);
  assert.equal(r.statusCode, 200, r.body);
  j = r.json();
  assert.equal(j.existed, true);
  assert.equal(j.vehicle.model, 'K3', 'ERP 제품찾기 모델 이름으로');
  assert.deepEqual(j.match, { how: 'erp', erp: { model: 'K3', how: 'core', products: 1 } });
  assert.deepEqual(j.updated, { oe: 2, dup: 0, fields: [] });
  assert.deepEqual(j.lines.map((x) => [x.oe, x.status]), [['56540AW000', 'unlinked'], ['54500BCAA0', 'unlinked']]);
  assert.equal(j.vehicle.ref, `${TAG}|M|KIA|KIA K3 Sedán`);
  const vk = j.vehicle.id;
  const row = await one(`SELECT brand_key, model_key, norm_key FROM pf_vehicles WHERE id=$1`, [vk]);
  assert.equal(row.model_key, 'K3');

  // ④ ③ 한 번 더 → updated.oe 0 · dup 2 (멱등)
  r = await call(H, 'POST', url, k3);
  assert.equal(r.statusCode, 200); assert.deepEqual([r.json().updated.oe, r.json().updated.dup], [0, 2]);
  assert.equal(r.json().vehicle.id, vk);
  assert.equal((await one(`SELECT jsonb_array_length(oe_ref) AS n FROM pf_vehicles WHERE id=$1`, [vk])).n, 2);

  // ⑤ 같은 cat+pos 에 다른 OE append → 기존 줄 유지 + 새 줄 · ctr 힌트 · OE 일치
  r = await call(H, 'POST', url, { ...k3, sales_ytd: undefined, oe: [
    { cat: 'INNER TIE ROD', pos: 'Front', oe: '56540-AW111', price: 800, src: '견적서 2' },
    { cat: 'OUTER TIE ROD', pos: 'Front LH', oe: '56825BC000', price: 735.72, ctr: TAG + 'CE52' }] });
  j = r.json();
  assert.deepEqual([j.updated.oe, j.updated.dup], [2, 0]);
  assert.deepEqual(j.lines.map((x) => [x.oe, x.status, x.products]), [['56540-AW111', 'linked', [TAG + 'IT1']], ['56825BC000', 'linked', [TAG + 'CE52']]]);
  assert.deepEqual(j.matches.map((x) => x.code).sort(), [TAG + 'CE52', TAG + 'IT1'].sort());
  const oeRef = (await one(`SELECT oe_ref FROM pf_vehicles WHERE id=$1`, [vk])).oe_ref;
  assert.deepEqual(oeRef.map((o) => o.oe), ['56540AW000', '54500BCAA0', '56540-AW111', '56825BC000'], '기존 줄 그대로');
  assert.equal(oeRef[0].price, 735.72);

  // ⑥ brand 없음 → 422
  r = await call(H, 'POST', url, { model: 'K3' });
  assert.equal(r.statusCode, 422); assert.deepEqual(r.json(), { error: 'brand/model 필수' });
  // existing:true 인데 못 찾음 → 새로 만들고 warn
  r = await call(H, 'POST', url, { brand: BR, model: 'K9 Quoris', existing: true, mode: 'append', oe: [] });
  assert.equal(r.statusCode, 201); assert.equal(r.json().warn, '기존 차종을 찾지 못해 새로 만듦');

  // ⑦ GET vehicles?q=K3 → K3 1건 · products 1 · oe_lines 4 · oe_unlinked 2
  r = await call(H, 'GET', `${url}?q=${encodeURIComponent(BR + ' K3')}`);
  assert.equal(r.statusCode, 200);
  let k = r.json().items.filter((x) => x.id === vk);
  assert.equal(k.length, 1);
  assert.deepEqual([k[0].products, k[0].app_year_from, k[0].app_year_to, k[0].oe_lines, k[0].oe_unlinked], [1, 2019, 2024, 4, 2]);
  r = await call(H, 'GET', `${url}?q=`);
  assert.ok(r.json().items.some((x) => x.id === vk), 'q 비어도 ref 있는 차종');

  // ⑧ GET vehicles/oe?linked=false&q=56540AW000 → 1건
  r = await call(H, 'GET', `${url}/oe?linked=false&q=56540AW000`);
  assert.equal(r.statusCode, 200, r.body);
  j = r.json();
  assert.equal(j.total, 1);
  assert.deepEqual([j.items[0].vehicle_id, j.items[0].model, j.items[0].cat, j.items[0].pos, j.items[0].price, j.items[0].status, j.items[0].by],
    [vk, 'K3', 'INNER TIE ROD', 'Front', 735.72, 'unlinked', 'Sebastian H']);
  r = await call(H, 'GET', `${url}/oe?linked=all&q=${encodeURIComponent(BR)}`);
  assert.equal(r.json().total, 4, '브랜드로도');
  r = await call(H, 'GET', `${url}/oe?linked=true&q=${encodeURIComponent(BR)}`);
  assert.equal(r.json().total, 2);

  // ⑩ confirm 으로 제품 OE 끝에 56540AW000 추가 → 그 줄 linked (rev 증가 · 틀린 rev 409)
  r = await call(H, 'GET', `/api/pf-catalog/items?q=${TAG}IT1&active=all&limit=5&offset=0`);
  const it = r.json().items[0];
  const loaded = { name: it.name, scode: it.scode, app: it.app, oe: it.oe, material: it.material };
  r = await call(H, 'POST', `/api/pf-catalog/items/${it.id}/confirm`, { fields: { ...loaded, oe: it.oe + ' // 56540AW000' }, resolve: {},
    note: '시장 데이터 · 견적 OE · KIA K3 · INNER TIE ROD Front', loaded, rev: it.rev });
  assert.equal(r.statusCode, 200, r.body);
  assert.notEqual(r.json().item.rev, it.rev);
  r = await call(H, 'POST', `/api/pf-catalog/items/${it.id}/confirm`, { fields: { ...loaded, oe: '1' }, loaded, rev: it.rev });
  assert.equal(r.statusCode, 409); assert.match(r.json().message, /다른 사람이 먼저 고쳤습니다/);
  r = await call(H, 'GET', `${url}/oe?linked=false&q=56540AW000`);
  assert.equal(r.json().total, 0, 'unlinked → linked');
  r = await call(H, 'GET', `${url}/oe?linked=true&q=56540AW000`);
  assert.deepEqual(r.json().items[0].products, [TAG + 'IT1']);

  // 예전에 플랫폼 이름으로 따로 만들어진 줄('… K3 Sedán') → 다음 전송 때 ERP 모델 키로 옮긴다
  const BR2 = TAG + 'HYU';
  await query(`INSERT INTO product_applications (product_id, app_text, maker, model, year_from, year_to) VALUES ($1,$2,$3,'Accent',2018,2022)`, [pk.id, BR2 + ' Accent 2018-2022', BR2]);
  const old = await one(`INSERT INTO pf_vehicles (brand, model, brand_key, model_key, norm_key, ref, source, oe_ref) VALUES ($1,$2,$3,$4,$5,$6,'refatrix-market','[]') RETURNING id`,
    [BR2, BR2 + ' Accent Sedán', BR2, BR2 + 'ACCENTSEDAN', BR2 + '|' + BR2 + 'ACCENTSEDAN', `${TAG}|M|HYU|Accent`]);
  r = await call(H, 'POST', url, { brand: BR2, model: BR2 + ' Accent Sedán', ref: `${TAG}|M|HYU|Accent`, existing: true, mode: 'append',
    oe: [{ cat: 'BALL JOINT', pos: 'Front', oe: '51760-1R000', price: 500 }] });
  assert.equal(r.statusCode, 200, r.body);
  assert.equal(r.json().vehicle.id, Number(old.id)); assert.equal(r.json().vehicle.model, 'Accent');
  assert.ok(r.json().updated.fields.includes('erp_key'));
  assert.equal((await one(`SELECT model_key FROM pf_vehicles WHERE id=$1`, [old.id])).model_key, 'ACCENT');

  // ERP 화면 — 차량 도면: K3 에 견적 OE (미연결) · ctr/OE 연결 제품 · 제품 검색 pf_oe
  const { hashPin } = await import('../src/auth.js');
  const dir = Number((await one(`INSERT INTO users (name, role, pin_hash, login_id) VALUES ($1,'director',$2,$3) RETURNING id`, [TAG + 'dir', hashPin('4321'), (TAG + 'dir').toLowerCase()])).id);
  t.after(async () => { await query(`DELETE FROM audit_log WHERE user_id=$1`, [dir]).catch(() => {}); await query(`DELETE FROM users WHERE id=$1`, [dir]).catch(() => {}); });
  const D = { authorization: 'Bearer ' + app.jwt.sign({ sub: dir }) };
  r = await call(D, 'GET', `/api/products/app-models?maker=${encodeURIComponent(BR)}`);
  assert.deepEqual(r.json().groups.filter((g) => g.key === 'K3').length, 1, '제품찾기 모델 목록에 K3 한 줄(중복 없음)');
  r = await call(D, 'GET', `/api/products/vehicle-map?maker=${encodeURIComponent(BR)}&model=K3`);
  assert.equal(r.statusCode, 200, r.body);
  j = r.json();
  assert.deepEqual(j.oe_parts.map((x) => x.oe.join(',')), ['54500BCAA0'], '남은 미연결 = 54500BCAA0');
  assert.equal(j.oe_parts[0].price, 2356.8); assert.ok(j.oe_parts[0].at);
  assert.ok(j.items.some((x) => x.code === TAG + 'IT1' && x.via === 'oe'), 'OE 로 연결된 제품');
  assert.ok(j.items.some((x) => x.code === TAG + 'CE52'), '적용차종 제품');
  r = await call(D, 'GET', `/api/products?q=54500BCAA0`);
  assert.equal(r.statusCode, 200);
  assert.deepEqual(r.json().pf_oe.map((x) => [x.model, x.cat, x.status, x.price]), [['K3', 'CONTROL ARM', 'unlinked', 2356.8]]);
  r = await call(D, 'GET', `/api/products?q=${encodeURIComponent(BR)}`);
  assert.equal(r.json().pf_oe, undefined, '브랜드 글자로는 견적 OE 를 붙이지 않는다(OE 번호로만)');
});
