// =====================================================================
// 0414 · 판촉물(비매출) — 화면(jsdom) 검증
//   실행: node --test test/quote_promo_front.test.mjs   (jsdom 필요)
// =====================================================================
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url';
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
let JSDOM; try { ({ JSDOM } = await import('jsdom')); } catch { /* skip */ }
const opts = JSDOM ? {} : { skip: 'jsdom 미설치' };
const tick = (ms = 60) => new Promise((r) => setTimeout(r, ms));
const DOMS = []; after(() => { DOMS.forEach((d) => { try { d.window.close(); } catch (_) {} }); setTimeout(() => process.exit(), 200).unref(); });
async function boot(file, role, routes, extra = {}) {
  const calls = []; const ses = JSON.stringify({ token: 't', api: 'https://api.test', user: { id: 1, name: 'D', role } }); const printed = []; const alerts = [];
  const dom = new JSDOM(read(file), { runScripts: 'dangerously', url: 'https://example.test/' + file, beforeParse(w) {
    for (const k of ['refatrix_session', 'refatrix_portal_session', 'session']) { w.sessionStorage.setItem(k, ses); w.localStorage.setItem(k, ses); }
    w.localStorage.setItem('wh_lang', extra.lang || 'ko');
    w.alert = (m) => alerts.push(String(m)); w.confirm = () => true; w.prompt = () => '오출고';
    w.open = () => { const b = []; return { document: { open() {}, write(h) { b.push(h); }, close() { printed.push(b.join('')); } }, focus() {}, print() {} }; };
    w.fetch = async (url, init = {}) => { const u = String(url).replace('https://api.test', ''); const body = init.body ? JSON.parse(init.body) : null; const m = init.method || 'GET'; calls.push({ m, u, body });
      const r = routes(m, u, body); const [st, o] = Array.isArray(r) ? r : [200, r === undefined ? {} : r]; return { ok: st < 400, status: st, json: async () => JSON.parse(JSON.stringify(o)) }; };
  } });
  DOMS.push(dom); await new Promise((r) => dom.window.addEventListener('load', r)); await tick(120);
  if (dom.window.document.getElementById('app')?.classList.contains('hidden')) { dom.window.document.getElementById('go')?.click(); await tick(120); }
  return { w: dom.window, $: (id) => dom.window.document.getElementById(id), calls, printed, alerts, run: (c) => dom.window.eval(c) };
}
const L = (code, over = {}) => ({ input_code: code, matched: true, product_id: 1, ctr_code: code, syd_codes: [], product_name: code + ' n', qty: 2, list_price: 0, discount_rate: 0, final_price: 0, line_subtotal: 0, line_iva: 0, line_total: 0, avail_stock: 9, stock_flag: 'ok', ...over });

test('견적 작성 — 제안 → 체크 → is_promo 저장 · 부품 경고 · 비우면 해제', opts, async () => {
  let pvLines = [L('PRO002')];
  const p = await boot('refatrix-quote.html', 'director', (m, u, b) => {
    if (u === '/api/login') return { token: 't', user: { id: 1, name: 'D', role: 'director' } };
    if (u.startsWith('/api/customers')) return { items: [{ id: 5, name: 'Cli', discount: 40 }] };
    if (u === '/api/quotes/preview') return { lines: pvLines, totals: { total: 0 }, kits: [] };
    if (u === '/api/quotes' && m === 'POST') return b.is_promo && b.lines.some((x) => x.code === 'CB1') ? [400, { error: 'promo_only_pro', note: 'NOTA' }] : { id: 1, quote_no: 'Q-1', short_lines: [{ code: 'PRO002', qty: 2, reserved: 1 }] };
    return { items: [] };
  });
  p.run(`document.getElementById('custSel').innerHTML='<option value="5" data-disc="40">Cli</option>'; document.getElementById('custSel').value='5'; lines=[{code:'PRO002',qty:2}]; recalc();`); await tick();
  assert.ok(p.$('promoAskBtn'), 'PRO 만 있으면 체크를 제안'); p.$('promoAskBtn').click(); await tick();
  assert.equal(p.$('promoChk').checked, true); assert.equal(p.calls.filter((c) => c.u === '/api/quotes/preview').at(-1).body.is_promo, true);
  assert.match(p.$('saveBtn').textContent, /판촉물/); assert.equal(p.$('sellerSel').closest('div').style.display, 'none');
  p.run('saveQuote()'); await tick(); const sv = p.calls.find((c) => c.u === '/api/quotes' && c.m === 'POST'); assert.equal(sv.body.is_promo, true); assert.ok(!('seller_id' in sv.body));
  assert.match(p.$('saveMsg').textContent, /판촉물 견적 저장됨: Q-1.*확보분만 출고됩니다: PRO002 확보 1\/2$/);
  pvLines = [L('PRO002'), L('CB1')]; p.run(`lines.push({code:'CB1',qty:1}); recalc();`); await tick();
  assert.match(p.$('promoBad').textContent, /CB1/); p.run('saveQuote()'); await tick(); assert.match(p.$('saveMsg').textContent, /NOTA/);
  p.$('promoChk').click(); await tick(); assert.equal(p.$('promoBad'), null); assert.equal(p.$('promoAskBtn'), null); assert.equal(p.$('saveBtn').textContent, '견적 저장');
  p.$('promoChk').click(); p.run('clearLines()'); assert.equal(p.$('promoChk').checked, false, '다음 견적으로 체크가 따라가지 않는다');
});

const Q = (id, over) => ({ id, quote_no: 'Q-' + id, quote_date: new Date().toISOString().slice(0, 10), status: 'draft', total_mxn: 100, subtotal_mxn: 86, total_qty: 2, sku_count: 1, party_name: "Pepe's", open: true, reserve_expires_at: new Date(Date.now() + 9e6).toISOString(), cls: { ok: 1, ok_qty: 2, ok_amt: 100 }, ...over });
async function list(role = 'director', state = {}) {
  return boot('refatrix-quotelist.html', role, (m, u, b) => {
    if (u === '/api/login') return { token: 't', user: { id: 1, name: 'D', role } };
    if (u.startsWith('/api/quotes?')) return { items: [Q(1, { is_promo: true, total_mxn: 0, cls: { ok: 1, ok_qty: 2, ok_amt: 0 } }), Q(2, {}), Q(3, { is_promo: true, status: 'promo_issued', open: false, promo_issue_date: '2026-12-30' })] };
    if (u === '/api/quotes/1/convert-preview') return { is_promo: true, packed: !!state.packed, counts: {}, in_stock: [{ product_id: 9, ctr_code: 'PRO002', product_name: 'Gorra', qty: 2, avail: 2, rack_location: 'A1' }], pick_items: [{ product_id: 9, ctr_code: 'PRO002', product_name: 'Gorra', qty: 2, avail: 2, rack_location: 'A1' }], shortage: [], new_dev: [], no_price_items: [] };
    if (u === '/api/quotes/1/packing-doc') return { has: !!state.doc, file_name: 'f' };
    if (u === '/api/quotes/1/promo-issue') return { ok: true, issued: [{}], total_qty: 2, missing: [] };
    if (u === '/api/quotes/3/promo-cancel') { state.cancel = b; return { ok: true }; }
    if (/^\/api\/quotes\/\d+$/.test(u)) { const id = Number(u.split('/').pop()); return { quote: { id, quote_no: 'Q-' + id, status: id === 3 ? 'promo_issued' : 'draft', is_promo: id !== 2, promo_issue_date: '2026-12-30T00:00:00Z', customer_id: 5, party_name: 'Pepe', reserve_expires_at: new Date(Date.now() + 9e6).toISOString(), subtotal_mxn: 0, iva_mxn: 0, total_mxn: 0 }, lines: [{ product_id: 9, ctr_code: 'PRO002', product_name: 'Gorra', qty: 2, reserved_qty: 2, list_price: 0, final_price: 0, line_total: 0, live_flag: 'ok' }], kits: [] }; }
    if (u.startsWith('/api/promo-issues/legacy') && m === 'GET') return { items: [{ invoice_id: 7, date: '2026-10-01', sat_no: 'TMP-0001', customer_name: 'X', quote_no: 'Q-9', lines: 'PRO002 ×1', movable: true }, { invoice_id: 8, date: '2026-10-01', customer_name: 'X', lines: 'PRO002 ×1', movable: false, reason: '이유있음' }] };
    if (u.startsWith('/api/promo-issues/legacy')) return { ok: true };
    if (u.startsWith('/api/promo-issues')) return { can_cost: role === 'director', items: [
      { kind: 'issue', date: '2026-12-30', quote_no: 'Q-3', customer_id: 5, customer_name: '<b>Pepe</b>', code: 'PRO002', product_name: 'Gorra', qty: 2, cost: 70 },
      { kind: 'issue', date: '2026-11-30', quote_no: 'Q-4', customer_id: 6, customer_name: 'Ana', code: 'PRO003', product_name: 'Bolsa', qty: 5, cost: null },
      { kind: 'issue', date: '2026-11-29', quote_no: 'Q-5', customer_id: 6, customer_name: 'Ana', code: 'PRO003', product_name: 'Bolsa', qty: 50, cost: 1, cancelled: true, reverse_reason: 'r' }] };
    return { items: [], open: 0 };
  });
}
test('견적 목록 — 배지·필터·합계 제외 · 판촉 출고 확정 창', opts, async () => {
  const state = {}; const p = await list('director', state);
  const rows = () => [...p.w.document.querySelectorAll('#listWrap tbody tr')].map((r) => r.textContent.replace(/\s+/g, ' '));
  assert.equal(rows().length, 3); assert.match(rows()[0], /🎁 판촉물.*비매출.*🎁 출고 확정/); assert.match(rows()[1], /매출 전환/); assert.match(rows()[2], /판촉 출고.*2026-12-30.*출고완료/);
  assert.match(p.$('clsBanner').textContent, /미결 견적 1건/);
  p.w.document.querySelector('[data-kind="promo"]').click(); assert.equal(rows().length, 2); p.w.document.querySelector('[data-kind="sale"]').click(); assert.equal(rows().length, 1); p.w.document.querySelector('[data-kind="all"]').click();
  [...p.w.document.querySelectorAll('#listWrap button')].find((b) => /🎁 출고 확정/.test(b.textContent)).click(); await tick(150);
  assert.equal(p.$('cvTitle').textContent, '🎁 판촉 출고 확정'); assert.equal(p.$('cvSellerWrap').style.display, 'none'); assert.match(p.$('cvNote').textContent, /인보이스·SAT·입금예정은 만들지 않습니다/); assert.equal(p.$('cvBtn').disabled, true); assert.match(p.$('cvPreview').textContent, /출고 SKU 1개 · 총수량 2개/);
  assert.ok(!/매출/.test(p.$('cvPreview').textContent), p.$('cvPreview').textContent);
  p.run('printPickList()'); await tick(150); assert.match(p.printed.at(-1), /MATERIAL PROMOCIONAL — SIN VENTA/);
  state.doc = true; p.run('refreshPackingDoc().then(()=>{renderPreview(cvPreviewData);updateCvGate();})'); await tick(); assert.equal(p.$('cvBtn').disabled, false); assert.ok(p.$('cvPackWarn'), '스캔 미완료 안내');
  p.$('cvBtn').click(); await tick(); assert.ok(p.calls.some((c) => c.u === '/api/quotes/1/promo-issue')); assert.ok(!p.calls.some((c) => /\/convert$/.test(c.u))); assert.match(p.$('cvMsg').textContent, /재고 차감/);
  // 일반 견적 창은 원래대로
  p.run(`openConvert(2,false,'x')`); await tick(100); assert.equal(p.$('cvTitle').textContent, '매출 전환'); assert.equal(p.$('cvSellerWrap').style.display, ''); assert.equal(p.$('cvBtn').textContent, '전환 실행');
});
test('견적 상세 — 구분 변경 · 출고 취소(디렉터만) · 인쇄', opts, async () => {
  const state = {}; const p = await list('director', state);
  await p.run('openDetail(1)'); await tick(); assert.match(p.$('dtPromoBar').textContent, /비매출/); p.$('dtPromoFlip').click(); await tick(); const put = p.calls.find((c) => c.m === 'PUT'); assert.equal(put.body.is_promo, false); assert.equal(put.body.lines[0].product_id, 9);
  await p.run('openDetail(2)'); await tick(); assert.match(p.$('dtPromoFlip').textContent, /판촉물로 변경/);
  await p.run('openDetail(3)'); await tick(); assert.match(p.$('dtBody').textContent, /✔ 출고됨/); p.$('dtPromoCancel').click(); await tick(); assert.deepEqual(state.cancel, { reason: '오출고' });
  await p.run('printQuotePdf()'); await tick(); assert.match(p.printed.at(-1), /MATERIAL PROMOCIONAL/); assert.ok(!/>COTIZACIÓN</.test(p.printed.at(-1)));
  const s = await list('sales_support'); await s.run('openDetail(3)'); await tick(); assert.equal(s.$('dtPromoCancel'), null);
});
test('출고 내역 팝업 — 합계(취소 제외) · 원가 없음 표시 · 이스케이프 · 과거 정리', opts, async () => {
  for (const role of ['director', 'sales_support']) {
    const p = await list(role); p.w.eval(read('refatrix-promo.js')); await tick(250); assert.ok(p.$('pmOpen')); p.$('pmOpen').click(); await tick();
    const t = p.$('pmBody').textContent; assert.match(t, /수량 합계 7개/); assert.equal(p.$('pmBody').querySelector('tbody b'), null); assert.match(p.$('pmBody').innerHTML, /&lt;b&gt;Pepe/);
    assert.equal(/원가/.test(t), role === 'director'); if (role === 'director') assert.match(t, /원가 없음 1줄/);
    for (const v of ['prod', 'month', 'list']) { p.$('pmT_' + v).click(); assert.ok(p.$('pmBody').querySelectorAll('tbody tr').length >= 2, v); }
    assert.equal(!!p.$('pmT_legacy'), role === 'director');
    if (role === 'director') { p.$('pmT_legacy').click(); await tick(); assert.equal(p.w.document.querySelectorAll('[data-move]').length, 1); assert.match(p.$('pmBody').textContent, /이유있음/); p.w.document.querySelector('[data-move]').click(); await tick(); assert.ok(p.calls.some((c) => c.m === 'POST' && c.u === '/api/promo-issues/legacy/7/move')); }
  }
});
test('창고 — 출고 대기 SAT 경고 없음 · 라벨·패킹리스트 문구(PDF·HTML)', opts, async () => {
  const ship = (o) => ({ quote_id: 1, quote_no: 'Q-1', customer: 'C', is_promo: true, promo_issued: true, sat_no: null, has_sat: false, box_count: 1, total_qty: 2, sku_count: 1, kits: [], boxes: [{ box_id: 1, box_no: 1, box_qty: 2, box_sku: 1, lines: [{ ctr_code: 'PRO002', syd_code: '', qty: 2, product_name: 'Gorra' }] }], ...o });
  const p = await boot('refatrix-warehouse.html', 'warehouse', (m, u) => {
    if (/ship-queue/.test(u)) return { count: 3, items: [{ quote_id: 1, quote_no: 'Q-1', customer: 'C', is_promo: true, promo_issued: true, box_count: 1 }, { quote_id: 2, quote_no: 'Q-2', customer: 'C', is_promo: true, promo_issued: false, box_count: 1 }, { quote_id: 3, quote_no: 'Q-3', customer: 'C', box_count: 1 }] };
    if (/packing-queue$/.test(u)) return { count: 1, items: [{ quote_id: 1, quote_no: 'Q-1', customer: 'C', is_promo: true, printed_at: '2026-12-30T00:00:00Z', total_qty: 2, packed_qty: 0 }] };
    if (/\/ship\/1$/.test(u)) return ship(); return {};
  });
  const cards = [...p.$('shipQueue').querySelectorAll('.scard')].map((x) => x.textContent);
  assert.match(cards[0], /판촉물/); assert.ok(!/SAT|확정 전/.test(cards[0])); assert.match(cards[1], /판촉 출고 확정 전/); assert.match(cards[2], /SAT 번호를 넣으세요/);
  assert.match(p.$('queue').textContent, /판촉물/);
  const H = p.w.__WH__; for (const f of ['buildPackingListHTML', 'buildLabelsHTML']) { const h = H[f](ship()); assert.match(h, /Material promocional – sin valor comercial/, f); assert.ok(!/No\. de factura/.test(h), f); assert.match(H[f](ship({ is_promo: false })), /No\. de factura:<\/b> PENDIENTE/, f); }
});
