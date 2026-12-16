// 0383 화면 — 재무 › 거래 등록: 구분 버튼 · 이체/환전 · SAT · 차입 · 계정과목 추가칸 · 거래일 ERP 환율 · 목록 배지 · 재분류(디렉터)
//   jsdom + fetch 스텁(서버 불필요). 실행: node test/txn_move_front.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { JSDOM } from 'jsdom';

const HERE = dirname(fileURLToPath(import.meta.url));
const FIN = readFileSync(join(HERE, '..', '..', 'refatrix-finance.html'), 'utf8');
assert.match(FIN, /<title>[^<]*fin-1215close<\/title>/);
assert.match(FIN, /\.wrap\{max-width:none;width:100%/, 'full width');
const blk = FIN.slice(FIN.indexOf('0383 거래 구분 (2026-12-11 mvt)'), FIN.indexOf('// ===== 엑셀 일괄 등록'));
assert.doesNotMatch(blk, /\son(click|change|input)=/i, 'no inline handlers in new code');

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const token = 'h.' + b64({ sub: 1, exp: Math.floor(Date.now() / 1000) + 3600 }) + '.s';
const ACCS = [{ id: 1, name: 'BBVA MXN', currency: 'MXN', balance: 0 }, { id: 2, name: 'Shinhan MXN', currency: 'MXN', balance: 0 }, { id: 3, name: 'Shinhan USD', currency: 'USD', balance: 0 }];
const CATS = [['4010', '제품 매출', '수익'], ['4030', '환차익', '수익'], ['2010', '차입금', '비손익'], ['6010', '급여', '판관비'], ['6011', 'IMSS·INFONAVIT', '판관비'],
  ['6031', '은행수수료', '판관비'], ['6040', '세금과공과', '판관비'], ['6130', '기타경비', '판관비'], ['2050', 'SAT 세금 납부', '세금납부'], ['9010', '계좌간 이체·환전', '이체']]
  .map(([code, name, group_name]) => ({ code, name, group_name }));
const TXNS = [
  { id: 11, txn_date: '2026-12-11', direction: 'out', account_id: 2, account_name: 'Shinhan MXN', amount: 100000, amount_mxn: 100000, currency: 'MXN', fx_rate: 1, status: 'actual', approved: true, kind: 'general', category_code: '9010', category_name: '계좌간 이체·환전', move_type: 'transfer', move_group_id: 7, move_meta: { fx: false }, move_other_account: 'BBVA MXN', source: 'manual' },
  { id: 12, txn_date: '2026-12-17', direction: 'out', account_id: 1, account_name: 'BBVA MXN', amount: 5314.66, amount_mxn: 5314.66, currency: 'MXN', fx_rate: 1, status: 'actual', approved: true, kind: 'general', category_code: '2050', move_type: 'sat', move_group_id: 8, move_meta: { tax_type: 'iva', period: '2026-11' }, source: 'manual' },
  { id: 13, txn_date: '2026-11-04', direction: 'in', account_id: 1, account_name: 'BBVA MXN', amount: 250000, amount_mxn: 250000, currency: 'MXN', fx_rate: 1, status: 'actual', approved: true, kind: 'general', category_code: '9010', move_type: 'transfer', move_group_id: 9, move_meta: { fx: false, linked: true }, move_other_account: 'Shinhan MXN', source: 'manual' },
  { id: 14, txn_date: '2026-12-12', direction: 'out', account_id: 1, account_name: 'BBVA MXN', amount: 2704.6, amount_mxn: 2704.6, currency: 'MXN', fx_rate: 1, status: 'actual', approved: true, kind: 'general', category_code: '6010', move_type: 'general', move_meta: { week: 50 }, source: 'manual' },
];

async function boot(role) {
  const posts = [];
  const dom = new JSDOM(FIN.replace(/<script src="refatrix-nav\.js[^"]*"><\/script>/, ''), {
    url: 'http://erp.test/refatrix-finance.html', runScripts: 'dangerously', pretendToBeVisual: true,
    beforeParse(w) {
      w.sessionStorage.setItem('refatrix_session', JSON.stringify({ token, api: '', user: { name: 'T', role } }));
      w.confirm = () => true; w.alert = () => {}; w.scrollTo = () => {};
      w.fetch = async (url, opts = {}) => {
        const u = String(url); let body = {};
        if (opts.method === 'POST') posts.push({ url: u.replace(/^.*\/api/, '/api'), body: opts.body ? JSON.parse(opts.body) : null });
        if (u.includes('/api/fx/usd-mxn')) body = { rate: 18.0, asOf: '2026-12-11', source: 'banxico SF60653 (DOF)', banxico_enabled: true };
        else if (u.includes('/api/fx/krw')) body = { rate: 1400 };
        else if (u.includes('/api/fx/rate')) { const d = new URL(u, 'http://x').searchParams.get('date'); body = { rate: d === '2026-12-10' ? 17.9 : 18.2, date: d, source: 'banxico SF60653 (DOF)', official: true }; }
        else if (u.includes('/api/categories')) body = { items: CATS };
        else if (u.includes('/api/accounts')) body = { items: ACCS, accounts: ACCS };
        else if (u.includes('/api/transactions/pending-plans')) { const today = new Date().toISOString().slice(0, 10);
          body = { items: [{ id: 77, status: 'plan', direction: 'out', currency: 'MXN', amount: 10000, plan_amount: 10000, txn_date: today, plan_date: today, account_id: 1, account_name: 'BBVA MXN',
            category_code: '6040', category_name: '세금과공과', memo: '[전자결재] ISR·IVA 11월', kind: 'general', approval: { doc_id: 5, doc_no: 'AP-2026-0123', title: 'SAT 11월분', seq: 1, pay_n: 1 } }] }; }
        else if (/\/api\/transactions\/77\/confirm-sat/.test(u)) body = { ok: true, ids: [77, 78], group_id: 50, approved: true, total: 10000, pl_amount: 149.53, non_pl_amount: 9850.47, plan_amount: 10000, diff: 0 };
        else if (u.includes('/api/transactions/transfer-candidates')) body = { from: '2026-08-01', items: [{ out: { id: 21, txn_date: '2026-11-03', account_name: 'Shinhan MXN', amount: 80000, currency: 'MXN', category_code: '6130', category_name: '기타경비' }, in: { id: 22, txn_date: '2026-11-03', account_name: 'BBVA MXN', amount: 80000, currency: 'MXN', category_code: null }, gap_days: 0 }] };
        else if (u.includes('/api/transactions/transfer')) body = { ok: true, ids: [31, 32], group_id: 40, approved: true, fx: true, bank_rate: 17.9889, erp_rate: 18.2, diff_mxn: -1371.0 };
        else if (u.includes('/api/transactions/sat')) body = { ok: true, ids: [1, 2], group_id: 41, approved: true, total: 105.5, pl_amount: 5.5, non_pl_amount: 100 };
        else if (u.includes('/api/transactions/loan')) body = { ok: true, id: 50, approved: true, amount_mxn: 70070, category_code: '2010' };
        else if (u.includes('/api/transactions/link-transfer')) body = { ok: true, group_id: 42, fx: false };
        else if (u.includes('/api/transactions/unlink-transfer')) body = { ok: true, n: 2 };
        else if (/\/api\/transactions(\?|$)/.test(u) && opts.method === 'POST') body = { id: 60, approved: true, amount_mxn: 1820, fx_rate: 18.2 };
        else if (/\/api\/transactions\?/.test(u)) body = { items: TXNS, has_more: false, limit: 200, offset: 0, balance_after: false };
        else body = { items: [] };
        return { ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) };
      };
    },
  });
  const w = dom.window, $ = (id) => w.document.getElementById(id);
  const wait = async (fn, ms = 3000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { try { if (fn()) return true; } catch { /* */ } await new Promise((r) => setTimeout(r, 20)); } throw new Error('timeout ' + fn); };
  await new Promise((r) => setTimeout(r, 60));
  await wait(() => $('t-acc').options.length > 1);
  $('tabNew').click();
  await new Promise((r) => setTimeout(r, 40));
  const fire = (id, ev = 'change') => $(id).dispatchEvent(new w.Event(ev, { bubbles: true }));
  return { w, $, posts, dom, wait, fire };
}

// ── 디렉터 ──
{
  const { $, posts, dom, wait, fire, w } = await boot('director');
  // 구분 버튼 4개 · 기본 일반
  const segs = [...w.document.querySelectorAll('#mvSeg .segb')].map((b) => b.dataset.mv);
  assert.deepEqual(segs, ['gen', 'xfer', 'sat', 'loan']);
  assert.equal($('mv-gen').classList.contains('hidden'), false);
  // 계정과목 드롭다운: 9010·2050 없음
  const opts = [...$('t-cat').options].map((o) => o.value);
  assert.ok(!opts.includes('9010') && !opts.includes('2050') && opts.includes('6011'), opts.join(','));

  // 일반 · USD 계좌 → 통화 자동 USD · 거래일 ERP 환율 표시
  $('t-acc').value = '3'; fire('t-acc');
  await wait(() => !$('t-fxinfo').classList.contains('hidden'));
  assert.equal($('t-cur').value, 'USD');
  $('t-amt').value = '100'; fire('t-amt', 'input');
  await wait(() => /1,820\.00/.test($('t-fxinfo').textContent));
  assert.match($('t-fxinfo').textContent, /Banxico 공식\(DOF\)/);
  // 계정과목 6011 → 분리 칸 · 합계 불일치면 저장 막힘
  $('t-cat').value = '6011'; fire('t-cat');
  assert.ok($('mx-imss'));
  $('mx-imss').value = '60'; $('mx-rcv').value = '30'; $('mx-inf').value = '5';
  $('t-save').click();
  await wait(() => /합계가 금액과 다릅니다/.test($('newMsg').textContent));
  $('mx-inf').value = '10';
  $('t-save').click();
  await wait(() => posts.some((p) => p.url === '/api/transactions'));
  const gp = posts.find((p) => p.url === '/api/transactions').body;
  assert.equal(gp.fx_rate, null, 'empty fx → server uses date rate');
  assert.deepEqual(gp.move_meta, { period: gp.move_meta.period, imss: 60, rcv: 30, infonavit: 10 });
  // 6040 → SAT 안내
  $('t-cat').value = '6040'; fire('t-cat');
  assert.match($('t-mvx').textContent, /SAT 납부/);
  // 6010 → 주차
  $('t-cat').value = '6010'; fire('t-cat'); assert.ok($('mx-week'));

  // 이체·환전: USD→MXN 이면 받은 금액 칸
  w.document.querySelector('#mvSeg [data-mv="xfer"]').click();
  assert.equal($('mv-xfer').classList.contains('hidden'), false);
  assert.equal($('mv-gen').classList.contains('hidden'), true);
  $('x-from').value = '3'; $('x-to').value = '2'; fire('x-from');
  await wait(() => !$('x-amt2-w').classList.contains('hidden'));
  assert.equal($('x-save').textContent, '환전 등록');
  $('x-amt').value = '6500'; fire('x-amt', 'input');
  $('x-amt2').value = '116928'; fire('x-amt2', 'input');
  await wait(() => /은행 적용 환율/.test($('x-info').textContent));
  assert.match($('x-info').textContent, /17\.9889/);
  $('x-save').click();
  await wait(() => /환전 등록 완료/.test($('x-msg').textContent));
  const tp = posts.find((p) => p.url === '/api/transactions/transfer').body;
  assert.deepEqual([tp.from_account_id, tp.to_account_id, tp.amount_from, tp.amount_to], [3, 2, 6500, 116928]);
  // 같은 통화면 받은 금액 칸 숨김
  $('x-from').value = '2'; $('x-to').value = '1'; fire('x-to');
  await wait(() => $('x-amt2-w').classList.contains('hidden'));
  assert.equal($('x-save').textContent, '이체 등록');

  // SAT: 계좌 목록 MXN만 · 합계 점검 · 빈 줄 무시
  w.document.querySelector('#mvSeg [data-mv="sat"]').click();
  assert.deepEqual([...$('s-acc').options].map((o) => o.value), ['1', '2']);
  // 기본 = 합계 한 줄. 출금액 넣고 가산세 추가 → 첫 줄 자동 = 출금액 − 가산세
  let rows = [...w.document.querySelectorAll('#s-lines .satrow')];
  assert.equal(rows.length, 1);
  assert.equal(rows[0].querySelector('.s-type').value, 'total');
  $('s-total').value = '105.5'; fire('s-total', 'input');
  assert.equal(rows[0].querySelector('.s-amt').value, '105.50');
  $('s-add-rec').click();
  rows = [...w.document.querySelectorAll('#s-lines .satrow')];
  assert.equal(rows[1].querySelector('.s-type').value, 'recargos');
  rows[1].querySelector('.s-amt').value = '5.5'; rows[1].querySelector('.s-amt').dispatchEvent(new w.Event('input', { bubbles: true }));
  assert.equal(rows[0].querySelector('.s-amt').value, '100.00');
  assert.match($('s-check').textContent, /= 은행 출금액 ✓/);
  assert.match($('s-check').textContent, /손익 5\.50/);
  $('s-save').click();
  await wait(() => /SAT 납부 등록 완료/.test($('s-msg').textContent));
  const sp = posts.find((p) => p.url === '/api/transactions/sat').body;
  assert.deepEqual(sp.lines, [{ tax_type: 'total', amount: 100 }, { tax_type: 'recargos', amount: 5.5 }]);
  assert.equal(sp.total, 105.5);

  // 차입
  w.document.querySelector('#mvSeg [data-mv="loan"]').click();
  $('l-kind').value = 'borrow'; $('l-cp').value = 'Kukhan Jang'; $('l-acc').value = '3'; fire('l-acc'); $('l-amt').value = '3850'; fire('l-amt', 'input');
  await wait(() => /MXN 환산/.test($('l-info').textContent));
  $('l-save').click();
  await wait(() => /등록 완료/.test($('l-msg').textContent));
  assert.deepEqual(posts.find((p) => p.url === '/api/transactions/loan').body.counterparty, 'Kukhan Jang');

  // 예정 내역 → 🧾 SAT 납부로 처리 (전자결재 예정)
  let alertMsg = '';
  w.alert = (x) => { alertMsg = String(x); };
  await wait(() => w.document.querySelector('#ppBody .pp-do'));
  w.document.querySelector('#ppBody .pp-do').click();
  await wait(() => w.document.querySelector('.pp-form:not(.hidden) .satp-open'));
  const ppf = w.document.querySelector('.pp-form:not(.hidden)');
  const so = ppf.querySelector('.satp-open');
  assert.ok(so.classList.contains('gold'), 'likely SAT highlighted');
  so.click();
  let sl = [...ppf.querySelectorAll('.satp-lines .satrow')];
  assert.deepEqual([sl.length, sl[0].querySelector('.s-type').value, sl[0].querySelector('.s-amt').value], [1, 'total', '10000.00']);
  ppf.querySelector('.satp-rec').click();
  sl = [...ppf.querySelectorAll('.satp-lines .satrow')];
  sl[1].querySelector('.s-amt').value = '149.53'; sl[1].querySelector('.s-amt').dispatchEvent(new w.Event('input', { bubbles: true }));
  assert.equal(sl[0].querySelector('.s-amt').value, '9850.47');
  assert.match(ppf.querySelector('.satp-check').textContent, /= 실제 금액 ✓/);
  ppf.querySelector('.satp-go').click();
  await wait(() => posts.some((p) => /confirm-sat/.test(p.url)) && alertMsg);
  const cs = posts.find((p) => /confirm-sat/.test(p.url));
  assert.equal(cs.url, '/api/transactions/77/confirm-sat');
  assert.deepEqual(cs.body.lines, [{ tax_type: 'total', amount: 9850.47 }, { tax_type: 'recargos', amount: 149.53 }]);
  assert.equal(cs.body.account_id, 1);
  assert.match(alertMsg, /SAT 납부로 실적 처리/); assert.match(alertMsg, /AP-2026-0123/);
  assert.ok(!posts.some((p) => /\/77\/confirm-pay/.test(p.url)), 'no confirm-pay');

  // 재분류(디렉터): 보임 · 후보 · 묶기
  assert.equal($('mvReclass').classList.contains('hidden'), false);
  $('rc-load').click();
  await wait(() => w.document.querySelector('#rc-body .rc-link'));
  w.document.querySelector('#rc-body .rc-link').click();
  await wait(() => posts.some((p) => p.url === '/api/transactions/link-transfer'));
  assert.deepEqual(posts.find((p) => p.url === '/api/transactions/link-transfer').body, { out_id: 21, in_id: 22 });

  // 거래 목록 배지 · 되돌리기(재분류 묶음만)
  $('tabTxn').click();
  await wait(() => w.document.querySelectorAll('#txnBody .txn-row').length === 4);
  const txt = $('txnBody').textContent;
  assert.match(txt, /🔁 이체 → BBVA MXN/); assert.match(txt, /🧾 SAT 2026-11/); assert.match(txt, /SEMANA 50/);
  const un = w.document.querySelectorAll('#txnBody .mv-unlink');
  assert.equal(un.length, 1, 'unlink only for linked group');
  un[0].click();
  await wait(() => posts.some((p) => p.url === '/api/transactions/unlink-transfer'));
  assert.deepEqual(posts.find((p) => p.url === '/api/transactions/unlink-transfer').body, { group_id: 9 });
  assert.ok(w.document.querySelectorAll('#txnBody .txn-det:not(.hidden)').length === 0, 'unlink click did not open row');
  dom.window.close();
}
// ── 재무담당: 재분류 숨김 ──
{
  const { $, dom } = await boot('treasury');
  assert.equal($('mvReclass').classList.contains('hidden'), true);
  dom.window.close();
}
console.log('TXN MOVE FRONT OK');
process.exit(0);
