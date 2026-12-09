// CFDI(0371) 화면 — jsdom (runScripts:'dangerously')
//   refatrix-cfdi.html + refatrix-cfdi-ui.js 를 가짜 fetch 로 띄워 탭·모달·권한 표시를 확인
//   실행: node test/cfdi_front.test.mjs   (jsdom 필요: JSDOM_PATH 로 위치 지정 가능)
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(process.env.JSDOM_PATH || import.meta.url);
const { JSDOM } = require('jsdom');
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const uiJs = readFileSync(resolve(root, 'refatrix-cfdi-ui.js'), 'utf8');

const meta = (role) => ({
  ready: true, env: 'test', migrated: true, can_issue: role !== 'sales', is_director: role === 'director', mail_ready: true, smtp_user: 'facturacion@refatrix.com.mx',
  settings: { issuer_id: 'iss', issuer_name: 'REFATRIX', expedition_zip: '64000', serie_i: 'R', serie_e: 'NC', serie_p: 'P', auto_email: true },
  catalogs: {
    payment_forms: { '01': 'Efectivo', '03': 'Transferencia', '04': 'Tarjeta', '15': 'Condonación', '99': 'Por definir' },
    cancel_reasons: { '01': 'a', '02': 'b', '03': 'c', '04': 'd' }, tax_regimes: { '601': 'General', '616': 'Sin obligaciones' },
    cfdi_uses: { G01: 'Mercancías', G03: 'Gastos', S01: 'Sin efectos', CP01: 'Pagos' },
  },
});
function routes(role, state) {
  return {
    'GET /api/cfdi/meta': () => meta(role),
    'GET /api/cfdi/kpis': () => ({ month_stamped: 3, unstamped_sales: 1, pending_rep: 2, rep_urgent: 1, pending_nc: 0, cancel_requested: 0, pending: 0, errors_7d: 0 }),
    'GET /api/cfdi/fiscalapi/me': () => ({ ok: true, env: 'test', balance: 50 }),
    'GET /api/cfdi/docs': () => ({ items: [{ id: 9, kind: 'I', status: 'stamped', env: 'test', serie: 'R', folio: '1', uuid: 'AAAAAAAA-0000-4000-8000-000000000001', total_mxn: 116, payment_method: 'PPD', sales_invoice_id: 5, customer_code: 'C-1', customer_name: 'Sol', created: '2026-12-08 10:00', stamped: '2026-12-08 10:00', by_name: 'Maria', replaced: 0 }] }),
    'GET /api/cfdi/pending/sales': () => ({ items: [{ id: 5, inv_date: '2026-12-08', sat_no: 'TMP-1', subtotal_mxn: 100, iva_mxn: 16, total_mxn: 116, credit_days: 30, customer_code: 'C-1', customer_name: 'Sol', rfc: 'SON120515AB3', fiscal_ok: true }] }),
    'GET /api/cfdi/pending/rep': () => ({ items: [{ payment_id: 7, pay_date: '2026-11-20', customer_code: 'C-1', customer_name: 'Sol', account_name: 'BBVA', invoices: 1, rep_amount: 116, deadline: '2026-12-05', days_left: -3 }] }),
    'PUT /api/cfdi/customers/77/fiscal': (b) => { state.fiscal = b; state.fixed = true; return { ok: true }; },
    'POST /api/cfdi/invoice/6/preview': () => state.fixed
      ? { blocking: false, errors: [], checks: [{ key: 'name', ok: true, level: 'error', msg: 'Razón social MBS ARRENDADORA' }], method: 'PPD', form: '99', use: 'G01', env: 'test', recipient: { rfc: 'MAR120515AB3', name: 'MBS' }, serie: 'R', next_folio: 1, email: null, customer: { id: 77, code: 'C-0072', name: 'MBS ARRENDADORA', rfc: 'MAR120515AB3', fiscal_name: 'MBS ARRENDADORA', tax_regime: '601', fiscal_zip: '64000', has_csf: false } }
      : { blocking: true, errors: ['x'], checks: [{ key: 'name', ok: false, level: 'error', msg: 'Razón social(SAT 등록명)이 비어 있습니다' }, { key: 'regime', ok: false, level: 'error', msg: 'Régimen fiscal 이 비어 있습니다' }, { key: 'zip', ok: false, level: 'error', msg: 'CP fiscal(5자리)이 비어 있거나 형식이 틀렸습니다' }], method: 'PPD', form: '99', use: 'G01', env: 'test', recipient: { rfc: 'MAR120515AB3', name: 'MBS' }, serie: 'R', next_folio: 1, email: null, customer: { id: 77, code: 'C-0072', name: 'MBS ARRENDADORA', rfc: 'MAR120515AB3', fiscal_name: null, tax_regime: null, fiscal_zip: null, has_csf: false } },
    'POST /api/cfdi/invoice/5/draft-pdf': (b) => { state.draft = b; return state.blocked ? { error: 'checks_failed', note: 'Prefactura 를 만들 수 없습니다 — Clave SAT 없는 제품' } : { ok: true, file_name: 'Prefactura_R-1_C-0312.pdf', data: 'data:application/pdf;base64,JVBERi0=' }; },
    'POST /api/cfdi/invoice/5/preview': () => state.blocked
      ? { blocking: true, errors: ['x'], checks: [{ ok: false, level: 'error', msg: 'Clave SAT 없는 제품 1개' }], method: 'PPD', form: '99', use: 'G01', env: 'test', recipient: { rfc: 'SON120515AB3', name: 'SOL' }, serie: 'R', next_folio: 1, email: 'a@b.mx' }
      : { blocking: false, errors: [], checks: [{ ok: true, level: 'error', msg: '금액 일치' }], method: 'PPD', form: '99', use: 'G01', env: 'test', recipient: { rfc: 'SON120515AB3', name: 'SOL' }, serie: 'R', next_folio: 1, email: 'a@b.mx', oc: { quote_no: 'Q-2026-0099', customer_po: 'OC-77' } },
    'POST /api/cfdi/invoice/5/stamp': (b) => { state.stampBody = b; return { ok: true, cfdi_id: 9, uuid: 'AAAAAAAA-0000-4000-8000-000000000001', serie: 'R', folio: '1' }; },
    'PUT /api/cfdi/settings/print-mail': (b) => { state.printMail = b; return { ok: true, settings: {} }; },
    'POST /api/cfdi/docs/9/pdf': () => { state.rebuilt = true; return { ok: true, note: '인쇄본(PDF)을 다시 만들었습니다' }; },
    'POST /api/cfdi/docs/9/send': (b) => { state.sent = b; return { ok: true, note: 'x@y.mx 로 보냈습니다' }; },
    'GET /api/cfdi/settings': () => ({ settings: { bank_name: 'BBVA', bank_clabe: '012580001195119384', issuer_address: 'Pedraplen 133', inquiry_whatsapp: '+52 81 1111 2222', sat_desc: { '25174203': 'Junta de bola' }, mail_from: 'facturacion@refatrix.com.mx', mail_bcc: 'archivo@refatrix.com.mx', serie_i: 'R', serie_e: 'NC', serie_p: 'P', next_folio_i: 2, next_folio_e: 1, next_folio_p: 1, default_unit: 'H87', nc_payment_form: '15', auto_email: true, expedition_zip: '64000', issuer_id: 'iss' }, accounts: [{ id: 1, name: 'BBVA', cfdi_payment_form: '03' }], products_missing_satcode: [{ id: 3, code: 'X-1', name: 'Pieza', invoices: 2 }] }),
    'POST /api/cfdi/products/satcode-paste': (b) => { state.paste = b; return { ok: true, dry_run: true, summary: { rows: 2, change: 5, invalid: 0, unmatched: 0, promo_skipped: 0 }, rows: [{ key: 'CB', sat_code: '25174800', unit: null, exact: 0, prefix: 5, change: 5, same: 0, kept: 0 }], invalid: [], unmatched: [], sample: [{ code: 'CBKH-28', from: null, to: '25174800', by: 'CB' }] }; },
    'GET /api/cfdi/products/satcode-plan': () => ({ missing: 2, groups: [{ key: 'alpha:CBKH', basis: 'alpha', prefix: 'CBKH', sources: [{ sat_code: '25174800', n: 5 }], suggested: '25174800', conflict: false, products: [{ id: 3, code: 'CBKH-99' }] }, { key: 'none:ZZ', basis: 'none', prefix: 'ZZ', sources: [], suggested: '', conflict: false, products: [{ id: 4, code: 'ZZ-1' }] }] }),
    'GET /api/cfdi/invoice/5': () => ({ invoice: { id: 5, total_mxn: 116, sat_no: 'AAAA', credit_days: 30 }, docs: [{ id: 9, kind: 'I', status: 'stamped', env: 'test', serie: 'R', folio: '1', uuid: 'AAAAAAAA-0000-4000-8000-000000000001', total_mxn: 116, payment_method: 'PPD', payment_form: '99', cfdi_use: 'G01', by_name: 'Maria', stamped: '2026-12-08' }], reps: [{ serie: 'P', folio: '1', partiality: 1, status: 'stamped', amount: 50, prev_balance: 116, remaining: 66 }], active: { id: 9, kind: 'I', status: 'stamped', env: 'test', serie: 'R', folio: '1', uuid: 'AAAAAAAA-0000-4000-8000-000000000001', total_mxn: 116, payment_method: 'PPD', payment_form: '99', cfdi_use: 'G01' }, amount_differs: false, manual: false }),
  };
}
async function boot(role, state = {}) {
  let html = readFileSync(resolve(root, 'refatrix-cfdi.html'), 'utf8');
  html = html.replace(/<script src="refatrix-cfdi-ui\.js[^"]*"><\/script>/, '<script>' + uiJs.replace(/<\/script>/g, '<\\/script>') + '</script>')
    .replace(/<script src="refatrix-nav\.js[^"]*"><\/script>/, '')
    .replace(/<link[^>]+>/g, '');
  const R = routes(role, state);
  const dom = new JSDOM(html, {
    runScripts: 'dangerously', url: 'https://erp.example/refatrix-cfdi.html',
    beforeParse(w) {
      w.sessionStorage.setItem('refatrix_session', JSON.stringify({ token: 'h.eyJleHAiOjk5OTk5OTk5OTl9.s', api: 'https://api.example', user: { name: 'U', role } }));
      w.fetch = async (url, o = {}) => {
        const u = new URL(url); const key = `${(o.method || 'GET')} ${u.pathname}`;
        const fn = R[key];
        const data = fn ? fn(o.body ? JSON.parse(o.body) : null) : { error: 'nf:' + key };
        return { ok: !!fn, status: fn ? 200 : 404, json: async () => data };
      };
      w.alert = () => {}; w.scrollTo = () => {};
    },
  });
  const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms));
  await tick(80);
  return { dom, w: dom.window, d: dom.window.document, tick };
}
let pass = 0; const ok = (m) => { pass++; console.log('  ✓', m); };

{ // 영업지원
  const st = {}; const { w, d, tick } = await boot('sales_support', st);
  assert.equal(d.getElementById('app').style.display, 'block');
  assert.match(d.getElementById('envBadge').innerHTML, /테스트/);
  assert.equal(d.getElementById('c-sales').textContent, '1');
  assert.ok(d.getElementById('c-rep').classList.contains('red'));
  assert.match(d.getElementById('docsBody').textContent, /R-1/);
  assert.match(d.getElementById('kpis').textContent, /이번 달 발행3/);
  ok('부팅: 테스트 배지 · 탭 숫자(REP 급함=빨강) · 발행 내역');
  d.querySelector('#tabs button[data-s="sales"]').click(); await tick();
  assert.match(d.getElementById('salesBody').textContent, /#5/);
  assert.match(d.getElementById('salesBody').textContent, /100\.00.*16\.00.*116\.00/);
  d.querySelector('#salesBody button[data-i="0"]').click(); await tick(60);
  const modal = d.querySelector('.rcf-modal');
  assert.ok(modal); assert.match(modal.textContent, /금액 일치/); assert.match(modal.textContent, /테스트/);
  const go = modal.querySelector('[data-x="go"]'); assert.equal(go.disabled, false);
  assert.equal(modal.querySelector('[data-k="form"]').disabled, true);   // PPD → 99 고정
  assert.match(modal.innerHTML, /Q-2026-0099/);
  assert.equal(modal.querySelector('[data-k="po"]').value, 'OC-77');
  assert.equal(modal.querySelector('[data-k="emailto"]').value, 'a@b.mx');
  assert.equal(modal.querySelector('[data-k="email"]').disabled, false);
  const po = modal.querySelector('[data-k="po"]'); po.value = 'OC-78'; po.dispatchEvent(new w.Event('input'));
  const et = modal.querySelector('[data-k="emailto"]'); et.value = 'a@b.mx, compras@b.mx'; et.dispatchEvent(new w.Event('input'));
  modal.querySelector('[data-x="draft"]').click(); await tick(40);
  assert.deepEqual(st.draft, { method: 'PPD', form: '99', use: 'G01', customer_po: 'OC-78' });
  assert.equal(modal.querySelector('.rcf-out').textContent, '');
  ok('점검 창 「Prefactura PDF」: 지금 고른 Método·Forma·Uso·발주번호로 요청');
  st.draft = null;
  d.querySelector('#salesBody button[data-d="0"]').click(); await tick(40);
  assert.deepEqual(st.draft, {});
  ok('미발행 매출 목록 「Prefactura」 버튼');
  go.click(); await tick(60);
  assert.match(modal.querySelector('.rcf-out').textContent, /SAT 발행 완료/);
  assert.deepEqual(st.stampBody, { method: 'PPD', form: '99', use: 'G01', email: true, email_to: 'a@b.mx, compras@b.mx', customer_po: 'OC-78', replace: false });
  ok('미발행 매출 → 점검 모달(PPD 면 Forma 잠금 · OC 견적+발주 · 받을 메일 편집) → 발행 → 완료 표시 · 보낸 값');
  modal.querySelector('[data-x="close"]').click();
  d.querySelector('#tabs button[data-s="rep"]').click(); await tick();
  assert.match(d.getElementById('repBody').textContent, /마감 3일 지남/);
  assert.ok(d.querySelector('#repBody .dl.red'));
  ok('REP 미발행: 마감 지남 빨강');
  d.querySelector('#tabs button[data-s="set"]').click(); await tick(60);
  assert.equal(d.getElementById('s-zip').disabled, true);
  assert.equal(d.getElementById('s-save'), null);
  await tick(60);
  d.querySelector('#tabs button[data-s="sat"]').click(); await tick(60);
  assert.equal(d.querySelector('#satPlan input[data-sc="0"]').value, '25174800');
  assert.equal(d.querySelector('#satPlan input[data-sc="0"]').disabled, true);
  assert.equal(d.getElementById('sp-apply'), null);
  ok('설정: 비디렉터는 읽기 전용');
  d.querySelector('#tabs button[data-s="sat"]').click(); await tick(60);
  assert.match(d.getElementById('satPlan').textContent, /CBKH/);
  d.getElementById('sp-text').value = '제품코드\tClave SAT\nCB\t25174800\nCR 25171900\n\n';
  d.getElementById('sp-prev').click(); await tick(60);
  assert.deepEqual(st.paste.rows, [{ key: 'CB', sat_code: '25174800', unit: '' }, { key: 'CR', sat_code: '25171900', unit: '' }]);
  assert.equal(st.paste.dry_run, true);
  assert.match(d.getElementById('sp-res').textContent, /바뀔 제품 5/);
  assert.equal(d.getElementById('sp-do').style.display, 'none');   // 비디렉터 = 적용 버튼 없음
  ok('Clave SAT 탭: 붙여넣기 파싱(탭·공백·제목줄 건너뜀) → 미리보기 · 비디렉터 적용 버튼 없음');
  w.close();
}
{ // 영업사원 — 발행 버튼 막힘 / 점검 실패 시 막힘
  const { w, d, tick } = await boot('sales', { blocked: true });
  d.querySelector('#tabs button[data-s="sales"]').click(); await tick();
  assert.equal(d.querySelector('#salesBody button[data-i="0"]').disabled, true);
  w.RfxCfdi.openIngreso(5); await tick(60);
  const m = d.querySelector('.rcf-modal');
  assert.equal(m.querySelector('[data-x="go"]').disabled, true);
  assert.match(m.textContent, /Clave SAT 없는 제품/);
  assert.match(m.textContent, /발행 권한/);
  ok('영업사원: 발행 버튼 비활성 · 점검 실패 내용 표시');
  const db = m.querySelector('[data-x="draft"]');
  assert.equal(db.disabled, false);
  db.click(); await tick(40);
  assert.match(m.querySelector('.rcf-out').textContent, /Prefactura 를 만들 수 없습니다/);
  ok('Prefactura: 영업도 누를 수 있음 · 발행이 막히면 사유 표시');
  w.close();
}
{ // 점검 창에서 고객 세무정보 바로 입력
  const st = {}; const { w, d, tick } = await boot('sales_support', st);
  w.RfxCfdi.openIngreso(6); await tick(60);
  let m = d.querySelector('.rcf-modal');
  assert.equal(m.querySelector('[data-x="go"]').disabled, true);
  m.querySelector('[data-x="fisopen"]').click();
  m.querySelector('[data-f="fiscal_name"]').value = 'mbs arrendadora';
  m.querySelector('[data-f="tax_regime"]').value = '601';
  m.querySelector('[data-f="fiscal_zip"]').value = '640';
  m.querySelector('[data-x="fissave"]').click(); await tick(30);
  assert.match(m.querySelector('[data-x="fisout"]').textContent, /5자리/);
  assert.equal(st.fiscal, undefined);
  m.querySelector('[data-f="fiscal_zip"]').value = '64000';
  m.querySelector('[data-x="fissave"]').click(); await tick(80);
  assert.equal(st.fiscal.tax_regime, '601'); assert.equal(st.fiscal.fiscal_zip, '64000');
  assert.equal(m.querySelector('[data-x="go"]').disabled, false);
  assert.equal(m.querySelector('[data-x="fisopen"]'), null);
  ok('점검 창: 세무정보 비면 「여기서 바로 입력」 → CP 5자리 검사 → 저장 → 다시 점검 → 발행 가능');
  w.close();
}
{ // 매출 세부 패널 — 디렉터
  const { w, d, tick } = await boot('director');
  const box = d.createElement('div'); d.body.appendChild(box);
  await w.RfxCfdi.mountInvoicePanel(box, 5); await tick(40);
  assert.match(box.textContent, /Vigente/); assert.match(box.textContent, /AAAAAAAA-0000-4000-8000-000000000001/);
  assert.ok(box.querySelector('[data-x="cancel"]')); assert.ok(box.querySelector('[data-x="repl"]')); assert.ok(box.querySelector('[data-x="xml"]'));
  assert.match(box.textContent, /이력 · REP \(1\)/);
  box.querySelector('[data-x="cancel"]').click(); await tick(40);
  const cm = d.querySelector('.rcf-modal');
  assert.match(cm.textContent, /자동으로 되돌리지 않습니다/);
  assert.equal(cm.querySelector('[data-k="replwrap"]').style.display, 'none');
  cm.querySelector('[data-k="reason"]').value = '01'; cm.querySelector('[data-k="reason"]').dispatchEvent(new w.Event('change'));
  assert.equal(cm.querySelector('[data-k="replwrap"]').style.display, 'flex');
  ok('매출 세부 패널: UUID · XML/PDF · 대체발행 · 디렉터 취소(사유 01 이면 대체 UUID 칸) · REP 이력');
  w.close();
}
{ // 설정 — 인쇄본·메일 (디렉터)
  const st = {};
  const { w, d, tick } = await boot('director', st);
  d.querySelector('#tabs button[data-s="set"]').click(); await tick(80);
  assert.equal(d.getElementById('p-bank').value, 'BBVA');
  assert.equal(d.getElementById('p-clabe').value, '012580001195119384');
  assert.equal(d.getElementById('p-sat').value, '25174203\tJunta de bola');
  assert.match(d.getElementById('setBody').textContent, /메일 서버 설정됨/);
  d.getElementById('p-sat').value = '25174203\tJunta de bola\n25172000 Componentes de sistema de suspensión\nmal formato';
  d.getElementById('p-save').click(); await tick(40);
  assert.match(d.getElementById('p-msg').textContent, /형식 확인/); assert.equal(st.printMail, undefined);
  d.getElementById('p-sat').value = '25174203\tJunta de bola\n25172000 Componentes de sistema de suspensión';
  d.getElementById('p-cc').value = 'conta@refatrix.com.mx';
  d.getElementById('p-save').click(); await tick(60);
  assert.deepEqual(st.printMail.sat_desc, { 25174203: 'Junta de bola', 25172000: 'Componentes de sistema de suspensión' });
  assert.equal(st.printMail.mail_cc, 'conta@refatrix.com.mx'); assert.equal(st.printMail.mail_bcc, 'archivo@refatrix.com.mx');
  assert.match(d.getElementById('p-msg').textContent, /저장했습니다/);
  ok('설정 › 인쇄본·메일: 값 표시 · Clave SAT 설명 줄 검사 · 저장 본문');
  // 매출 패널: PDF 다시 만들기 · 메일 창
  const box = d.createElement('div'); d.body.appendChild(box);
  await w.RfxCfdi.mountInvoicePanel(box, 5); await tick(40);
  box.querySelector('[data-x="rpdf"]').click(); await tick(40);
  assert.equal(st.rebuilt, true);
  d.querySelectorAll('.rcf-modal').forEach((x) => x.remove());
  box.querySelector('[data-x="mail"]').click(); await tick(40);
  const mm = d.querySelector('.rcf-modal');
  assert.match(mm.textContent, /facturacion@refatrix\.com\.mx/);
  mm.querySelector('[data-k="to"]').value = 'x@y.mx'; mm.querySelector('[data-x="go"]').click(); await tick(40);
  assert.deepEqual(st.sent, { email: 'x@y.mx' }); assert.match(mm.querySelector('.rcf-out').textContent, /보냈습니다/);
  ok('매출 패널: PDF 다시 만들기 · 메일 창(보내는 주소 표시 · 받는 주소 입력)');
  w.close();
}
console.log(`\nCFDI 화면: ${pass} 통과`);
