// 2026-12-08 · 수입입고 [마감] 탭 — 「미등재 팔렛 재고 등재」 PIN 버튼이 눌리지 않던 문제(반응 없음) 회귀 테스트
//   원인: 버튼에 클릭을 연결한 뒤 아래 「창고 종료」 칸을 b.innerHTML+= 로 덧붙여 버튼 DOM 이 새로 만들어지며 연결이 끊김.
//   실행: JSDOM=<jsdom 경로> node test/inbound_close_btn_ui.test.mjs
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { createRequire } from 'module';

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const { JSDOM } = require(process.env.JSDOM || 'jsdom');
const HTML = fs.readFileSync(path.join(here, '..', 'refatrix-inbound.html'), 'utf8')
  .replace(/<script src="refatrix-nav\.js[^"]*"><\/script>/, '')
  .replace(/<script src="https:\/\/cdnjs[^"]*"><\/script>/, '');

let pass = 0, fail = 0;
const t = (n, c, e) => { if (c) { pass++; console.log('✅ ' + n); } else { fail++; console.log('❌ ' + n + (e !== undefined ? ' — ' + JSON.stringify(e) : '')); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const calls = [];
const now = '2026-12-08T17:00:00Z';
const item = (id, put) => ({ id, input_code: 'CE0839L', product_id: 1, cartons: 2, qty: 32, scanned_cartons: 2, put_cartons: put, rack: null, zone: null });
const DETAIL = {
  shipment: { id: 77, status: 'receiving', invoice_no: 'INV-1', created_at: now, wh_check: { ready: false, reason: 'put_pending', pallets: 3, put_pending: 2, recv_pending: 2 } },
  pallets: [
    { id: 1, order_no: 'PO-1', pl_no: '1', status: 'checked', checked_at: now, received_at: now, cartons_expected: 2, qty_expected: 32, items: [item(11, 2)] },
    { id: 2, order_no: 'PO-1', pl_no: '2', status: 'checked', checked_at: now, received_at: null, cartons_expected: 2, qty_expected: 32, items: [item(12, 1)] },
    { id: 3, order_no: 'PO-1', pl_no: '3', status: 'checked', checked_at: now, received_at: null, cartons_expected: 2, qty_expected: 32, items: [item(13, 0)] },
  ],
};
const dom = new JSDOM(HTML, {
  url: 'https://erp.refatrix.com/refatrix-inbound.html', runScripts: 'dangerously', pretendToBeVisual: true,
  beforeParse(w) {
    w.sessionStorage.setItem('refatrix_session', JSON.stringify({ token: 't', api: 'https://api.test', user: { role: 'director', name: 'x' } }));
    w.localStorage.setItem('wh_lang', 'ko');
    w.confirm = () => true; w.alert = () => {};
    w.fetch = async (url, opt) => {
      const u = String(url); const m = (opt && opt.method) || 'GET';
      const body = opt && opt.body ? JSON.parse(opt.body) : null;
      calls.push({ u, m, body });
      let out = {};
      if (u.endsWith('/api/inbound') && m === 'GET') out = { items: [{ id: 77, status: 'receiving', invoice_no: 'INV-1', pallets: 3, created_at: now }] };
      else if (u.endsWith('/api/inbound/77') && m === 'GET') out = DETAIL;
      else if (u.endsWith('/api/inbound/77/close')) out = { ok: true, pallets_received: 2, stock_applied: 64, piso_applied: 16, po_lines_updated: 1, unmatched: [], unregistered: [] };
      else if (u.includes('/files')) out = { items: [] };
      return { ok: true, status: 200, json: async () => out };
    };
  },
});
const w = dom.window, d = w.document;
await sleep(250);
const ship = d.querySelector('.ship[data-id="77"]');
t('선적 목록 표시', !!ship);
ship && ship.click(); await sleep(150);
const stepBtn = d.querySelector('.step[data-s="close"]');
t('[마감] 탭 버튼', !!stepBtn);
stepBtn && stepBtn.click(); await sleep(100);
const btn = d.getElementById('btnClose');
t('「미등재 팔렛 재고 등재 (2팔렛)」 버튼 표시', !!btn && /미등재 팔렛 재고 등재/.test(btn.textContent) && /2/.test(btn.textContent), btn && btn.textContent);
t('창고 종료 안내도 함께 표시', /아직 종료할 수 없습니다/.test(d.getElementById('stepbody').textContent));
d.getElementById('pin').value = '1234';
btn && btn.click(); await sleep(150);
const c = calls.find((x) => x.u.endsWith('/api/inbound/77/close'));
t('버튼 클릭 → 서버 등재 요청 전송(반응 있음)', !!c && c.m === 'POST' && c.body.pin === '1234', calls.map((x) => x.u));
t('빌드 토큰', /build 20261208auto2/.test(d.title));
console.log(`\n결과: ${pass} 통과 / ${fail} 실패`);
process.exit(fail ? 1 : 0);
