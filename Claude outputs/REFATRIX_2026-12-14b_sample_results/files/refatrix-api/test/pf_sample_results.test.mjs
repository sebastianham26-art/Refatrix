// =====================================================================
// pf_sample_results.test.mjs — 2026-12-14 · [REFATRIX-SAMPLE-RESULT] 샘플 판정 결과 · 샘플 진행 신규 CTR (0385)
//   A. 순수 — 판정 본문 검사(ref · result 필수 · 별칭 · OE 샘플 · 사양 · 시각) · 샘플 진행 create 규칙(category 필수 · pos 경고)
//   B. 실제 서버 + PostgreSQL(TEST_PG_URL) — 요청서 6번 시험 1~5 그대로 + 보강
//      1) POST /items 예시(ZZ9001) → 201 · 개발 중 (샘플 신규) · 제품 카탈로그 · OE 54500-1E000 · SYD 1505033 검색
//      2) 같은 코드 → 409 { error, item }
//      3) sample-results new → 201 · ERP 목록 · 제품 상세 「샘플 판정」 · 신규 생성 출처
//      4) 같은 ref match · CB0999 → 최신 값 · 이력 1건 / 같은 내용 재전송 → 이력 안 늘어남
//      5) nomatch · ctr 빈 값 · note → 목록 · 배지
//      + 422 · 501(0385 전) · health · 개발요청 배지 · 권한 · 시험 데이터 삭제
//   실행: TEST_PG_URL=postgres://... node --test --test-concurrency=1 test/pf_sample_results.test.mjs
// =====================================================================
import { test, after } from 'node:test';
import assert from 'node:assert/strict';

const PG = process.env.TEST_PG_URL || '';
if (PG) process.env.DATABASE_URL = PG;
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-pf-sres';
process.env.PRODUCT_PUSH_DEBOUNCE_MS = '20';
const S = await import('../src/pfSampleResults.js');
const C = await import('../src/pfCatalogCreate.js');

test('A. 본문 검사', () => {
  const ok = S.parseSampleResult({
    ref: 'trk:1505033', sample: { kind: 'syd', code: '1505033', label: '1505033', rows: ['P1 · KIA Rio 2018-2023 · CONTROL ARM Front Lower LH'] },
    result: 'new', result_label: '신규 코드', ctr: ' cq7001 ', note: '치수 다름', spec: { name: 'X', cat: 'CONTROL ARM' },
    by: 'CTR Kim', at: '2026-12-14T08:12:30Z', effect: { st: 'sent', msg: 'ERP 신규 제품 생성 완료' }, source: 'refatrix-sample-track' });
  assert.equal(ok.error, undefined);
  assert.equal(ok.values.ctr, 'CQ7001'); assert.equal(ok.values.sample_norm, '1505033'); assert.equal(ok.values.judged_at, '2026-12-14T08:12:30.000Z');
  assert.deepEqual(ok.values.sample_rows, ['P1 · KIA Rio 2018-2023 · CONTROL ARM Front Lower LH']);
  const oe = S.parseSampleResult({ ref: 'trk:OE:54500BCAA0', sample: { kind: 'oe', code: 'OE:54500BCAA0', label: '54500BCAA0' }, result: 'hold', note: '대기' });
  assert.equal(oe.values.sample_kind, 'oe'); assert.equal(oe.values.sample_norm, '54500BCAA0'); assert.equal(oe.values.result_label, '보류'); assert.equal(oe.values.spec, null);
  const noSample = S.parseSampleResult({ ref: 'trk:OE:12345-AB', result: 'nomatch' });
  assert.equal(noSample.values.sample_kind, 'oe'); assert.equal(noSample.values.sample_label, '12345-AB'); assert.equal(noSample.values.sample_norm, '12345AB');
  assert.equal(S.parseSampleResult({ result: 'new' }).error, 'ref · result 필수');
  assert.equal(S.parseSampleResult({ ref: 'x' }).error, 'ref · result 필수');
  assert.equal(S.parseSampleResult({ ref: 'x', result: 'maybe' }).code, 'bad_result');
  assert.equal(S.parseSampleResult(null).error, 'ref · result 필수');
  assert.equal(S.canonResult('매칭 확정'), 'match'); assert.equal(S.canonResult('NO_MATCH'), 'nomatch'); assert.equal(S.canonResult('대체'), 'alt');
  assert.equal(S.parseSampleResult({ ref: 'x', result: 'new', at: 'nonsense' }).values.judged_at, null);

  // 샘플 진행 create 규칙
  const base = { code: 'ZZ9001', name: 'CONTROL ARM FRONT LOWER LH', source: 'refatrix-sample-track' };
  assert.equal(C.parseCreate({ ...base }).error, 'category_required');
  assert.equal(C.parseCreate({ ...base, source: 'refatrix-rowreview' }).error, undefined, '다른 출처는 category 없어도 그대로');
  const p = C.parseCreate({ ...base, category: 'CONTROL ARM', pos: 'FR LWR LH?', sample: { kind: 'syd', code: '1505033', label: '1505033' }, by: 'CTR Kim' });
  assert.equal(p.error, undefined); assert.equal(p.category, 'ctl'); assert.equal(p.values.pos, null); assert.equal(p.pos_raw, 'FR LWR LH?');
  assert.deepEqual(p.warnings.map((w) => w.type), ['pos_unknown']); assert.equal(p.by, 'CTR Kim'); assert.equal(p.sample.code, '1505033');
  assert.equal(C.parseCreate({ ...base, category: 'ctl', pos: 'FR LWR LH?', source: 'refatrix-sample-review' }).error, 'bad_pos', '다른 출처는 기존 400 bad_pos 그대로');
  assert.equal(C.parseCreate({ ...base, category: 'CONTROL ARM', pos: 'Front Lower LH' }).values.pos, 'Delantera Inferior Izquierda');
  assert.equal(C.devStatusOf('refatrix-sample-track'), '개발 중 (샘플 신규)');
});

test('B. 실제 서버 + PostgreSQL', { skip: !PG && 'TEST_PG_URL 없음' }, async (t) => {
  const { query, pool } = await import('../src/db.js');
  const TAG = 'sresT_';
  const MINE = `SELECT id FROM products WHERE code IN ('ZZ9001','ZZ9002')`;
  async function cleanup() {
    for (const tb of ['pf_catalog_confirms', 'pf_catalog_review', 'pf_catalog_rounds', 'pf_catalog_creates', 'product_factory_log']) await query(`DELETE FROM ${tb} WHERE product_id IN (${MINE})`).catch(() => {});
    for (const tb of ['product_change_log', 'product_syd_codes', 'product_applications', 'product_oe_codes']) await query(`DELETE FROM ${tb} WHERE product_id IN (${MINE})`).catch(() => {});
    await query(`DELETE FROM crm_customer_outbox WHERE entity='product'`).catch(() => {});
    await query(`DELETE FROM products WHERE id IN (${MINE})`);
    await query(`DELETE FROM products WHERE code = 'CB0999' AND name LIKE '${TAG}%'`);
    await query(`DELETE FROM pf_sample_result_hist WHERE ref LIKE 'trk:ZZT%' OR ref = 'trk:1505033'`);
    await query(`DELETE FROM pf_sample_result WHERE ref LIKE 'trk:ZZT%' OR ref = 'trk:1505033'`);
    await query(`DELETE FROM product_dev_requests WHERE input_code LIKE '${TAG}%' OR note = '${TAG}'`).catch(() => {});
    await query(`DELETE FROM user_page_access WHERE user_id IN (SELECT id FROM users WHERE login_id LIKE '${TAG}%')`).catch(() => {});
    await query(`DELETE FROM users WHERE login_id LIKE '${TAG}%'`).catch(() => {});
  }
  after(async () => { await cleanup().catch((e) => console.error('cleanup', e.message)); await pool.end().catch(() => {}); setTimeout(() => process.exit(process.exitCode || 0), 300); });

  const V = await import('../src/surveyViewer.js');
  const keep = V.platformApi.log;
  V.platformApi.log = async (tok) => (tok.startsWith('aaaaaaaa') ? { ok: true } : { ok: false, invalid: true });
  t.after(() => { V.platformApi.log = keep; });
  const { buildApp } = await import('../src/server.js');
  const app = buildApp(); await app.ready();
  t.after(() => app.close());
  const call = (h, method, url, payload) => app.inject({ method, url, payload, headers: h });
  await cleanup();

  const lg = await call({}, 'POST', '/api/pf-catalog/login', { token: 'aaaaaaaa-1111-4111-8111-111111111111', name: 'CTR Kim', user_key: '77' });
  assert.equal(lg.statusCode, 200, lg.body);
  const H = { authorization: 'Bearer ' + lg.json().token };
  const mk = async (role, login) => {
    const ex = (await query(`SELECT id FROM users WHERE login_id=$1`, [TAG + login])).rows[0];   // 지난 실행이 남긴 사용자(로그 FK 로 못 지움) 재사용
    if (ex) { await query(`UPDATE users SET role=$2 WHERE id=$1`, [ex.id, role]); return Number(ex.id); }
    return Number((await query(`INSERT INTO users (name, role, pin_hash, login_id) VALUES ($1,$2,'x',$3) RETURNING id`, [TAG + login, role, TAG + login])).rows[0].id);
  };
  const dir = await mk('director', 'dir'), wh = await mk('warehouse', 'wh');
  const E = (id) => ({ authorization: 'Bearer ' + app.jwt.sign({ sub: id }) });

  // health
  let r = await call({}, 'GET', '/api/pf-catalog/health');
  assert.equal(r.json().migrations.pf_catalog_create, true); assert.equal(r.json().migrations.sample_results, true);
  assert.ok(r.json().routes.includes('items.create') && r.json().routes.includes('sample-results'));
  console.log('[health]', JSON.stringify({ version: r.json().version, migrations: r.json().migrations }));

  // ── 1) POST /items (요청서 예시 · 시험 코드 ZZ9001) ──
  const body = {
    code: 'ZZ9001', name: 'CONTROL ARM FRONT LOWER LH', category: 'CONTROL ARM',
    oe: '54500-1E000 // 54500-1G000 // 54500-1H000', pos: 'Front Lower LH', material: 'Steel // Rubber',
    app: 'KIA Rio 2018-2023 // Hyundai Accent 2018-2022', scode: '1505033 // 1505034',
    note: '샘플 후속조치 · ✚ 신규 코드 · SYD 1505033 · CTR Kim', source: 'refatrix-sample-track',
    sample: { kind: 'syd', code: '1505033', label: '1505033' }, by: 'CTR Kim',
  };
  r = await call(H, 'POST', '/api/pf-catalog/items', body);
  assert.equal(r.statusCode, 201, r.body);
  let j = r.json();
  assert.equal(j.status, '개발 중 (샘플 신규)'); assert.equal(j.item.erp_status, '개발 중 (샘플 신규)'); assert.equal(j.item.code, 'ZZ9001');
  const pid = Number(j.item.id);
  console.log('[1] 201', JSON.stringify({ id: pid, code: j.item.code, status: j.status, warnings: j.warnings }));
  const prow = (await query(`SELECT is_active, inactive_reason, factory_status, mount_pos, material, list_price, stock_qty FROM products WHERE id=$1`, [pid])).rows[0];
  assert.equal(prow.is_active, false); assert.match(prow.inactive_reason, /^개발 중 \(샘플 신규\)/); assert.equal(prow.factory_status, 'development');
  assert.equal(prow.mount_pos, 'Delantera Inferior Izquierda'); assert.equal(prow.material, 'Steel // Rubber');
  assert.equal(Number(prow.list_price || 0), 0); assert.equal(Number(prow.stock_qty || 0), 0);
  const cr = (await query(`SELECT category, source, sample, created_by_name, note FROM pf_catalog_creates WHERE product_id=$1`, [pid])).rows[0];
  assert.equal(cr.category, 'ctl'); assert.equal(cr.source, 'refatrix-sample-track'); assert.deepEqual(cr.sample, { kind: 'syd', code: '1505033', label: '1505033' });
  assert.equal(cr.created_by_name, 'CTR Kim'); assert.match(cr.note, /SYD 1505033/);
  const syd = (await query(`SELECT syd_code FROM product_syd_codes WHERE product_id=$1 ORDER BY 1`, [pid])).rows.map((x) => x.syd_code);
  assert.deepEqual(syd, ['1505033', '1505034']);
  // 제품 카탈로그 · 제품 검색(OE · SYD) · 제품찾기 · 플랫폼 목록
  for (const q of ['ZZ9001', '54500-1E000', '1505033']) {
    r = await call(E(dir), 'GET', '/api/products?q=' + encodeURIComponent(q));
    assert.equal(r.statusCode, 200, r.body);
    const items = r.json().items || r.json().products || r.json();
    assert.ok(JSON.stringify(items).includes('ZZ9001'), `ERP 제품 검색 ${q}`);
  }
  // 경쟁사 코드 화면(refatrix-finder · /api/finder/search)은 원래 CTR · SYD · 경쟁사 코드만 찾는다(OE 없음) — SYD 로 확인
  r = await call(E(dir), 'GET', '/api/finder/search?q=1505033');
  assert.equal(r.statusCode, 200, r.body); assert.ok(r.body.includes('ZZ9001'), '경쟁사 코드 화면 SYD');
  r = await call(H, 'GET', '/api/pf-catalog/items?q=1505033');
  assert.ok(r.json().items.some((x) => x.code === 'ZZ9001'), '플랫폼 목록 SYD');
  console.log('[1] 검색 OK — 제품 검색 · 제품 찾기(/api/products) ZZ9001 · OE 54500-1E000 · SYD 1505033 · 경쟁사 코드 화면 SYD');

  // ── 2) 같은 코드 → 409 { error, item } ──
  r = await call(H, 'POST', '/api/pf-catalog/items', body);
  assert.equal(r.statusCode, 409); assert.equal(r.json().error, 'CODE_EXISTS'); assert.equal(r.json().item.code, 'ZZ9001'); assert.equal(r.json().item.id, pid);
  console.log('[2] 409', JSON.stringify({ error: r.json().error, item: r.json().item }));
  // 필수 누락 → 422 (샘플 진행만) · 다른 출처는 400 그대로
  r = await call(H, 'POST', '/api/pf-catalog/items', { ...body, code: 'ZZ9002', category: '' });
  assert.equal(r.statusCode, 422); assert.equal(r.json().error, 'code · name · category 필수'); assert.equal(r.json().code, 'category_required');
  r = await call(H, 'POST', '/api/pf-catalog/items', { ...body, code: '', category: 'X' });
  assert.equal(r.statusCode, 422);
  r = await call(H, 'POST', '/api/pf-catalog/items', { ...body, code: 'ZZ9002', name: '', source: 'refatrix-sample-review' });
  assert.equal(r.statusCode, 400, '다른 출처는 기존 400');
  assert.equal((await query(`SELECT COUNT(*)::int n FROM products WHERE code='ZZ9002'`)).rows[0].n, 0);

  // ── 3) sample-results new → 201 · 목록 · 제품 상세 ──
  const sr = {
    ref: 'trk:1505033',
    sample: { kind: 'syd', code: '1505033', label: '1505033', rows: ['P1 · KIA Rio 2018-2023 · CONTROL ARM Front Lower LH'] },
    result: 'new', result_label: '신규 코드', ctr: 'ZZ9001', note: '치수 다름 — 신규 금형 필요',
    spec: { name: 'CONTROL ARM FRONT LOWER LH', cat: 'CONTROL ARM', oe: '54500-1E000 // 54500-1G000', pos: 'Front Lower LH', material: 'Steel // Rubber', app: 'KIA Rio 2018-2023', syd: '1505033 // 1505034' },
    by: 'CTR Kim', at: '2026-12-14T08:12:30Z', effect: { st: 'sent', msg: 'ERP 신규 제품 생성 완료' }, source: 'refatrix-sample-track',
  };
  assert.equal((await call({}, 'POST', '/api/pf-catalog/sample-results', sr)).statusCode, 401, '토큰 없음');
  r = await call(H, 'POST', '/api/pf-catalog/sample-results', sr);
  assert.equal(r.statusCode, 201, r.body);
  j = r.json(); assert.equal(j.item.ref, 'trk:1505033'); assert.equal(j.item.result, 'new'); assert.equal(j.item.product_id, pid); assert.equal(j.item.received_by, 'CTR Kim');
  const srId = j.item.id;
  console.log('[3] 201', JSON.stringify({ id: srId, ref: j.item.ref, result: j.item.result, ctr: j.item.ctr, product_id: j.item.product_id }));
  r = await call(E(dir), 'GET', '/api/sample-results');
  let row = r.json().items.find((x) => x.ref === 'trk:1505033');
  assert.ok(row); assert.equal(row.result, 'new'); assert.equal(row.spec.cat, 'CONTROL ARM'); assert.equal(row.effect.msg, 'ERP 신규 제품 생성 완료'); assert.equal(r.json().counts.new >= 1, true);
  r = await call(E(dir), 'GET', `/api/sample-results/product/${pid}`);
  j = r.json(); assert.equal(j.items.length, 1); assert.equal(j.items[0].result, 'new');
  assert.deepEqual(j.created.sample, { kind: 'syd', code: '1505033', label: '1505033' }); assert.equal(j.created.by, 'CTR Kim'); assert.equal(j.created.source, 'refatrix-sample-track');
  console.log('[3] 제품 상세', JSON.stringify({ items: j.items.length, created: j.created }));
  // 같은 내용 재전송 → 200 · changed false · 이력 없음
  r = await call(H, 'POST', '/api/pf-catalog/sample-results', JSON.parse(JSON.stringify(sr)));
  assert.equal(r.statusCode, 200); assert.equal(r.json().changed, false); assert.equal(r.json().item.history, 0);
  // 키 순서만 다른 사양 — 같은 내용
  r = await call(H, 'POST', '/api/pf-catalog/sample-results', { ...sr, spec: Object.fromEntries(Object.entries(sr.spec).reverse()) });
  assert.equal(r.json().changed, false, 'JSON 키 순서는 내용 변경이 아니다');

  // ── 4) 같은 ref · match · CB0999 → 최신 값 · 이력 1건 ──
  r = await call(H, 'POST', '/api/pf-catalog/sample-results', { ...sr, result: 'match', result_label: '매칭 확정', ctr: 'CB0999', note: '기존 CB0999와 일치', spec: null, effect: { st: 'sent', msg: 'SYD 연결' } });
  assert.equal(r.statusCode, 200); assert.equal(r.json().changed, true);
  j = r.json().item; assert.equal(j.id, srId); assert.equal(j.result, 'match'); assert.equal(j.ctr, 'CB0999'); assert.equal(j.history, 1); assert.equal(j.revisions, 2);
  r = await call(E(dir), 'GET', `/api/sample-results/${srId}/history`);
  assert.equal(r.json().current.result, 'match'); assert.equal(r.json().history.length, 1); assert.equal(r.json().history[0].result, 'new'); assert.equal(r.json().history[0].ctr, 'ZZ9001');
  console.log('[4] 200', JSON.stringify({ result: j.result, ctr: j.ctr, history: r.json().history.map((h) => ({ result: h.result, ctr: h.ctr })) }));
  r = await call(E(dir), 'GET', `/api/sample-results/product/${pid}`);
  assert.equal(r.json().items.length, 0, 'ZZ9001 로 판정된 샘플은 이제 없음'); assert.ok(r.json().created, '신규 생성 출처는 그대로');

  // ── 5) nomatch · ctr 빈 값 · note → 목록 빨간 배지(result nomatch) ──
  r = await call(H, 'POST', '/api/pf-catalog/sample-results', { ref: 'trk:ZZT-OE1', sample: { kind: 'oe', code: 'OE:ZZT48820X', label: 'ZZT48820X', rows: [] },
    result: 'nomatch', ctr: '', note: '수요 적음 — 개발 안 함', by: 'CTR Kim', at: '2026-12-14T09:00:00Z', effect: null, source: 'refatrix-sample-track' });
  assert.equal(r.statusCode, 201); assert.equal(r.json().item.ctr, ''); assert.equal(r.json().item.product_id, null);
  r = await call(E(dir), 'GET', '/api/sample-results?result=nomatch');
  assert.ok(r.json().items.every((x) => x.result === 'nomatch')); row = r.json().items.find((x) => x.ref === 'trk:ZZT-OE1');
  assert.equal(row.note, '수요 적음 — 개발 안 함'); assert.equal(row.sample.kind, 'oe');
  console.log('[5] 201', JSON.stringify({ ref: row.ref, result: row.result, ctr: row.ctr, note: row.note }));

  // 필터 · 검색
  r = await call(E(dir), 'GET', '/api/sample-results?q=zzt48820'); assert.equal(r.json().items.length, 1);
  r = await call(E(dir), 'GET', '/api/sample-results?q=CB0999'); assert.ok(r.json().items.some((x) => x.ref === 'trk:1505033'));
  r = await call(E(dir), 'GET', '/api/sample-results?q=54500-1E000'); assert.equal(r.json().items.length, 0, '사양이 null 로 바뀌어 OE 검색에서 빠짐');
  r = await call(E(dir), 'GET', '/api/sample-results?from=2026-12-14&to=2026-12-14&by=' + encodeURIComponent('CTR Kim'));
  assert.ok(r.json().items.length >= 2); assert.ok(r.json().judges.includes('CTR Kim'));
  r = await call(E(dir), 'GET', '/api/sample-results?from=2026-12-15'); assert.ok(!r.json().items.some((x) => x.ref.startsWith('trk:ZZT')));

  // 개발요청 배지 index
  r = await call(E(dir), 'GET', '/api/sample-results/badges');
  assert.equal(r.json().ready, true); assert.equal(r.json().items['1505033'].result, 'match'); assert.equal(r.json().items.ZZT48820X.result, 'nomatch');

  // 422 · 권한 · 501
  r = await call(H, 'POST', '/api/pf-catalog/sample-results', { ref: 'trk:ZZT-2' }); assert.equal(r.statusCode, 422); assert.equal(r.json().error, 'ref · result 필수');
  r = await call(H, 'POST', '/api/pf-catalog/sample-results', { ref: 'trk:ZZT-2', result: 'perhaps' }); assert.equal(r.statusCode, 422);
  assert.equal((await call(E(dir), 'POST', '/api/pf-catalog/sample-results', sr)).statusCode, 401, 'ERP 토큰으로는 못 씀');
  assert.equal((await call(E(wh), 'GET', '/api/sample-results')).statusCode, 403, '창고는 권한 없음');
  assert.equal((await call({}, 'GET', '/api/sample-results')).statusCode, 401);
  S.setSampleResultsReady(false);
  const realQuery = (await import('../src/db.js')).query;
  void realQuery;
  // 0385 전 흉내 — 준비 플래그 false + 30초 안 재검사 없음
  r = await call(H, 'POST', '/api/pf-catalog/sample-results', sr); assert.equal(r.statusCode, 501); assert.equal(r.json().error, 'migration_required');
  r = await call(E(dir), 'GET', '/api/sample-results/badges'); assert.equal(r.json().ready, false);
  r = await call(E(dir), 'GET', '/api/sample-results'); assert.equal(r.statusCode, 503);
  S.setSampleResultsReady(true);

  // 시험 후 삭제(요청서 6-6) — after 의 cleanup 이 ZZ9001 · 시험 ref 를 지운다
});
