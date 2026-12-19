// =====================================================================
// meta_offer.test.mjs — 1210 · 🔎 부품번호 찾기 · 재고 · 오퍼
//   A. 번호 후보 뽑기(codeTokens) — 전화 · 연도 · 금액 빼기
//   B. 실제 서버 + PostgreSQL — 대화 속 CTR 번호 · 경쟁사(MOOG) 번호 → 크로스레퍼런스 → CTR · 차종 매칭 품목 · 가용재고(예약 뺌) · 입고 예정 · 할인가 · 권한
//   C. 화면(jsdom) — 단추 → 표(출처 · 재고 · 단가) · 재고 있는 것만 기본 체크 · 할인 · IVA · 오퍼 문구(스페인어) → 답장 칸
//   실행: TEST_PG_URL=postgres://... node --test test/meta_offer.test.mjs
// =====================================================================
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const PG = process.env.TEST_PG_URL || '';
if (PG) process.env.DATABASE_URL = PG;
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-meta-offer';
process.env.META_ASSIGN_WORKER = '0';
process.env.META_LEADS_WA_LIVE = '0';

test('A. 번호 후보', async () => {
  const { codeTokens } = await import('../src/metaOffer.js');
  const t = codeTokens(['Busco CQ0280L y la moog K80694, mi cel 8112345678', 'Año 2018, son 1250 pesos', 'OE 54500-3SX0A', 'cq-0280-l']);
  const ks = [...t.keys()];
  assert.ok(ks.includes('CQ0280L')); assert.ok(ks.includes('K80694')); assert.ok(ks.includes('545003SX0A'));
  assert.ok(!ks.includes('8112345678'), '전화'); assert.ok(!ks.includes('2018')); assert.ok(!ks.includes('1250'));
  assert.equal(t.get('CQ0280L'), 'CQ0280L', '처음 본 표기');
});

test('B. 실제 서버 + PostgreSQL', { skip: !PG && 'TEST_PG_URL 없음' }, async (t) => {
  const { query, pool } = await import('../src/db.js');
  after(async () => { await pool.end().catch(() => {}); setTimeout(() => process.exit(process.exitCode || 0), 300); });
  const { buildApp } = await import('../src/server.js');
  const { setXrefMasterReady, invalidateXrefMaster } = await import('../src/xrefMaster.js');
  const app = buildApp(); await app.ready(); t.after(() => app.close());
  const one = async (sql, a) => (await query(sql, a)).rows[0];
  const SFX = Date.now().toString(36).slice(-5).toUpperCase();
  const C1 = 'CQ1' + SFX + 'L', C2 = 'CQ2' + SFX + 'R', C3 = 'CB3' + SFX, C4 = 'CT4' + SFX;
  await query(`INSERT INTO products (code, name, list_price, stock_qty) VALUES ($1,'HORQUILLA INF IZQ',1000,5), ($2,'HORQUILLA INF DER',1000,0), ($3,'BUJE',200,3), ($4,'TERMINAL',300,2)`, [C1, C2, C3, C4]);
  // 크로스레퍼런스 마스터: MOOG K9SFX ↔ CTR C3
  const v = await one(`INSERT INTO xref_master_versions (filename, is_active) VALUES ('t.xlsx', true) RETURNING id`);
  await query(`UPDATE xref_master_versions SET is_active = (id = $1)`, [v.id]);
  await query(`INSERT INTO xref_master_rows (version_id, row_no, codes, descripcion) VALUES ($1, 2, $2::jsonb, 'BUJE')`, [v.id, JSON.stringify({ MOOG: ['K9' + SFX], CTR: [C3] })]);
  await query(`INSERT INTO xref_master_codes (version_id, row_no, brand, code, norm_code) VALUES ($1,2,'MOOG',$2,$3), ($1,2,'CTR',$4,$4)`, [v.id, 'K9-' + SFX, 'K9' + SFX, C3]);
  setXrefMasterReady(true); invalidateXrefMaster();
  // C4 는 다른 견적이 2개 예약 → 가용 0
  const msgs = [{ at: '2026-12-10T15:00:00Z', me: false, text: `Hola, busco ${C1.toLowerCase()} y el buje moog K9-${SFX}, también ${C4}. Mi cel 8112345678` },
    { at: '2026-12-10T15:05:00Z', me: true, text: 'Claro, ¿qué año?' }];
  const th = await one(`INSERT INTO meta_threads (platform, thread_id, user_id, name, first_at, last_at, messages, customer_text, in_count, msg_count, status, m_items)
    VALUES ('messenger', $1, $2, 'Juan Pérez', now(), now(), $3::jsonb, 'x', 1, 2, 'nuevo', $4::jsonb) RETURNING id`,
    ['of' + SFX, 'psof' + SFX, JSON.stringify(msgs), JSON.stringify([{ status: 'ok', code: C2, qty: 2, veh: 'Nissan Versa 2018', pieza: 'Horquilla', side: 'R', conf: 'manual' }, { status: 'sin_catalogo', pieza: 'Rótula', veh: 'JAC J4 2019' }])]);
  const id = Number(th.id);
  const mk = async (role, page) => { const u = await one(`INSERT INTO users (name, role, pin_hash, login_id) VALUES ($1,$2,'x',$3) RETURNING id`, [role + SFX + Math.random().toString(36).slice(2, 5), role, role + SFX + Math.random().toString(36).slice(2, 6)]);
    if (page) await query(`INSERT INTO user_page_access (user_id, page_key, device_req, access) VALUES ($1,$2,'anywhere',$3)`, [u.id, page[0], page[1]]);
    return { authorization: 'Bearer ' + app.jwt.sign({ sub: Number(u.id), role }) }; };
  const dir = await mk('director');
  const none = await mk('warehouse');
  const call = (h, url, payload) => app.inject({ method: 'POST', url, payload, headers: h });

  await t.test('B1. 대화 번호 + 크로스레퍼런스 + 매칭 품목 · 재고 · 가격', async () => {
    const r0 = await call(none, `/api/meta-leads/${id}/offer-scan`, {});
    assert.equal(r0.statusCode, 403, '광고 문의 화면 권한 없음');
    const r = await call(dir, `/api/meta-leads/${id}/offer-scan`, { discount: 10 });
    assert.equal(r.statusCode, 200, r.body);
    const b = r.json(); const by = Object.fromEntries(b.lines.map((l) => [l.code, l]));
    assert.deepEqual(Object.keys(by).sort(), [C1, C2, C3, C4].sort());
    assert.deepEqual(by[C1].src, ['chat']); assert.equal(by[C1].avail, 5); assert.equal(by[C1].said.toUpperCase(), C1);
    assert.deepEqual(by[C3].src, ['chat']); assert.equal(by[C3].brand, 'MOOG'); assert.equal(by[C3].said, 'K9-' + SFX, '경쟁사 번호 → CTR');
    assert.deepEqual(by[C2].src, ['match']); assert.equal(by[C2].qty, 2); assert.equal(by[C2].avail, 0); assert.equal(by[C2].veh, 'Nissan Versa 2018');
    assert.equal(by[C1].list, 1000); assert.equal(by[C1].price, 900, '할인 10%');
    assert.ok(b.lines.findIndex((l) => l.code === C2) > b.lines.findIndex((l) => l.code === C1), '재고 있는 것 먼저');
    assert.deepEqual(b.missing, [{ pieza: 'Rótula', veh: 'JAC J4 2019', status: 'sin_catalogo' }]);
    assert.equal(b.discount, 10);
  });
});

// ───── C. 화면 ─────
const here = dirname(fileURLToPath(import.meta.url));
const MTL = resolve(here, '..', '..', 'refatrix-metaleads.html');
let JSDOM = null;
try { ({ JSDOM } = await import('jsdom')); } catch { /* skip */ }
const tick = (ms = 250) => new Promise((r) => setTimeout(r, ms));
test('C. 화면 — 🔎 부품번호 찾기 · 재고 · 오퍼 (jsdom)', { skip: (!JSDOM || !existsSync(MTL)) && 'jsdom 없음' }, async () => {
  const calls = [];
  const LEAD = { id: 5, platform: 'messenger', name: 'Juan Pérez', status: 'nuevo', messages: [{ at: '2026-12-10T15:00:00Z', me: false, text: 'busco CQ0280L' }], portal: null, items: [] };
  const SCAN = { id: 5, rematch: true, discount: 0, items: [{ status: 'ok', code: 'CQ0281R', qty: 2, veh: 'Nissan Versa 2018', pieza: 'Horquilla' }], missing: [{ pieza: 'Rótula', veh: 'JAC', status: 'sin_catalogo' }],
    lines: [{ code: 'CQ0280L', src: ['chat'], said: 'cq0280l', qty: 1, name: 'HORQUILLA INF IZQ', avail: 5, incoming: 0, eta: null, list: 1000, price: 1000, found: true },
      { code: 'CB0099', src: ['chat'], said: 'K80694', brand: 'MOOG', qty: 1, name: 'BUJE', avail: 3, incoming: 0, eta: null, list: 200, price: 200, found: true },
      { code: 'CQ0281R', src: ['match'], qty: 2, veh: 'Nissan Versa 2018', name: 'HORQUILLA INF DER', avail: 0, incoming: 40, eta: '2026-12-20', list: 1000, price: 1000, found: true }] };
  const dom = new JSDOM(readFileSync(MTL, 'utf-8').replace(/<script src="https:\/\/cdn[^>]+><\/script>/, ''), {
    runScripts: 'dangerously', url: 'https://example.test/refatrix-metaleads.html',
    beforeParse(w) {
      w.sessionStorage.setItem('refatrix_session', JSON.stringify({ token: 'T', api: 'https://api.test', user: { name: 'U', role: 'director' } }));
      w.alert = () => {}; w.confirm = () => true; w.scrollTo = () => {}; w.HTMLElement.prototype.scrollIntoView = () => {};
      w.fetch = async (u0, opt = {}) => {
        const u = String(u0); const method = opt.method || 'GET'; const body = opt.body ? JSON.parse(opt.body) : null; calls.push({ u, method, body });
        const json = (d, s = 200) => ({ ok: s < 400, status: s, json: async () => d });
        if (u.endsWith('/api/meta-leads/5/offer-scan')) return json(SCAN);
        if (u.endsWith('/api/meta-leads/5')) return json(LEAD);
        if (u.includes('/api/meta-leads/status')) return json({ configured: true, migrated: true, page_id: '1', page: { name: 'CTR' }, counts: { total: 1 }, ai: {}, match: {}, states: [] });
        if (u.includes('/api/meta-leads/list')) return json({ items: [{ id: 5, platform: 'messenger', name: 'Juan Pérez', status: 'nuevo', last_mx: '2026-12-10 09:00', first_mx: '2026-12-10' }], stock: {} });
        return json({});
      };
    },
  });
  const w = dom.window, d = w.document;
  await new Promise((r) => { if (d.readyState === 'complete') r(); else w.addEventListener('load', r); }); await tick(600);
  assert.match(d.title, /mtl-1219c/);
  d.querySelector('#lTable tr[data-id="5"]').dispatchEvent(new w.MouseEvent('click', { bubbles: true })); await tick(400);
  assert.ok(d.getElementById('oScan'), '단추'); assert.ok(d.getElementById('oText'), 'Facebook 답장 칸');
  d.getElementById('oScan').click(); await tick(300);
  assert.ok(calls.some((x) => x.u.endsWith('/offer-scan') && x.method === 'POST'));
  const off = d.getElementById('oOffer');
  assert.match(off.textContent, /찾은 부품번호 3개/); assert.match(off.textContent, /재고 있음 2 · 없음 1/);
  assert.match(off.textContent, /💬 대화 K80694/, '경쟁사 번호 표시'); assert.match(off.textContent, /🚗 차종 매칭/);
  assert.match(off.textContent, /입고 예정 40 · 12\/20/); assert.match(off.textContent, /Rótula/);
  assert.match(d.getElementById('oItems').textContent, /CQ0281R/, '매칭 결과로 품목 칸도 새로');
  const chk = [...off.querySelectorAll('[data-osel]')].map((c) => c.checked); assert.deepEqual(chk, [true, true, false], '재고 있는 것만 기본 체크');
  assert.match(off.textContent, /\$1,160\.00/, 'IVA 포함 기본');
  d.getElementById('oDisc').value = '10'; d.getElementById('oDisc').dispatchEvent(new w.Event('change', { bubbles: true })); await tick(30);
  assert.match(d.getElementById('oOffer').textContent, /\$1,044\.00/, '할인 10% + IVA');
  const q = d.querySelector('[data-oqty="CQ0280L"]'); q.value = '2'; q.dispatchEvent(new w.Event('change', { bubbles: true })); await tick(30);
  d.querySelector('[data-osel="CQ0281R"]').checked = true; d.querySelector('[data-osel="CQ0281R"]').dispatchEvent(new w.Event('change', { bubbles: true })); await tick(30);
  d.getElementById('oMake').click(); await tick(30);
  const txt = d.getElementById('oOfferText').value;
  assert.match(txt, /^Hola Juan, gracias por escribirnos/);
  assert.match(txt, /HORQUILLA INF IZQ CQ0280L — \$1,044\.00 c\/u × 2 = \$2,088\.00/);
  assert.match(txt, /BUJE CB0099 — \$208\.80 c\/u/);
  assert.match(txt, /Total: \$2,296\.80/);
  assert.match(txt, /sin existencia \(le aviso en cuanto llegue\):\n• HORQUILLA INF DER CQ0281R — llega aprox\. 20\/12/);
  assert.match(txt, /Precios con IVA incluido\. ¿Se las apartamos\?/);
  d.getElementById('oOfferIns').click(); await tick(30);
  assert.equal(d.getElementById('oText').value, txt, '답장 칸에 넣기(보내기는 직원)');
  assert.ok(!calls.some((x) => /\/messenger|\/reply|\/send/.test(x.u) && x.method === 'POST'), '자동으로 보내지 않음');
  w.close();
});
