// 0390 화면 — 재무 › 월 마감: 디렉터만 탭 · 미리보기(빠지는 계좌·점검·CONTPAQi 계정) · 저장 · zip 내려받기
//   jsdom + fetch 스텁(서버 불필요). 실행: node test/month_close_front.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { JSDOM } from 'jsdom';

const HERE = dirname(fileURLToPath(import.meta.url));
const FIN = readFileSync(join(HERE, '..', '..', 'refatrix-finance.html'), 'utf8');
const NAV = readFileSync(join(HERE, '..', '..', 'refatrix-nav.js'), 'utf8');
assert.match(FIN, /<title>[^<]*fin-1215close<\/title>/);
assert.match(NAV, /finClose:\{file:'refatrix-finance\.html'[^}]*tab:'close'\}/);
assert.match(NAV, /finClose:'__director__'/);
assert.match(NAV, /"finClose": "Cierre mensual \(despacho\)"/);
const blk = FIN.slice(FIN.indexOf('// ===== 월 마감 패키지 (2026-12-15)'), FIN.indexOf("$('go').addEventListener('click',login);"));
assert.ok(blk.length > 1000);
assert.doesNotMatch(blk, /\son(click|change|input)=/i, 'no inline handlers');
const card = FIN.slice(FIN.indexOf('id="closeCard"'), FIN.indexOf('id="apprCard"'));
assert.doesNotMatch(card, /\son(click|change|input)=/i);

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const token = 'h.' + b64({ sub: 1, exp: Math.floor(Date.now() / 1000) + 3600 }) + '.s';
const PREVIEW = {
  ym: '2026-11', from: '2026-11-01', to: '2026-11-30',
  accounts: [
    { id: 1, name: 'BBVA MXN', currency: 'MXN', included: true, reason: 'auto', reason_ko: '', contpaqi_cuenta: '1021006 BBVA MXN Nómina', open: 1000, close: 1500, n_month: 8 },
    { id: 2, name: 'Shinhan USD', currency: 'USD', included: true, reason: 'auto', reason_ko: '', contpaqi_cuenta: '', open: 0, close: -1000, n_month: 1 },
    { id: 3, name: '금고 MXN', currency: 'MXN', included: false, reason: 'efectivo', reason_ko: '현금(금고) 계좌', contpaqi_cuenta: '', open: 0, close: 5000, n_month: 2 },
    { id: 4, name: 'Banco Privado', currency: 'MXN', included: false, reason: 'no_deducible', reason_ko: '불공제 계좌', contpaqi_cuenta: '', open: 0, close: 0, n_month: 1 },
  ],
  counts: { movimientos: 9, in_mxn: 29900, out_mxn: 30860, transfer: 3, sat: 2, loan: 0, emitidos: 1, emitidos_xml: 1, recibidos: 2, recibidos_xml: 2, recibidos_excluidos: 1, comprobantes: 2, excluded_accounts: 2 },
  rate_end: { rate: 18.4, date: '2026-11-28', source: 'banxico SF60653 (DOF)' },
  checks: [{ code: 'sin_cfdi', level: 'warn', ko: '지출인데 CFDI·첨부가 없음', es: 'x', count: 1, items: [{ id: 5, fecha: '2026-11-10', account_id: 1, direction: 'out', amount: 1160, currency: 'MXN', memo: 'Papelería', extra: '' }] }],
  cats: [{ code: '6080', name: '소프트웨어·IT', group_name: '판관비', contpaqi_cuenta: '6090009 Software' }, { code: '6130', name: '기타경비', group_name: '판관비', contpaqi_cuenta: '' }],
  last_run: null,
};

async function boot(role) {
  const calls = [];
  const dom = new JSDOM(FIN.replace(/<script src="refatrix-nav\.js[^"]*"><\/script>/, ''), {
    url: 'http://erp.test/refatrix-finance.html', runScripts: 'dangerously', pretendToBeVisual: true,
    beforeParse(w) {
      w.sessionStorage.setItem('refatrix_session', JSON.stringify({ token, api: '', user: { name: 'T', role } }));
      w.confirm = () => true; w.alert = () => {}; w.scrollTo = () => {};
      w.URL.createObjectURL = () => 'blob:x'; w.URL.revokeObjectURL = () => {};
      w.HTMLAnchorElement.prototype.click = function () { calls.push({ download: this.download }); };
      w.fetch = async (url, opts = {}) => {
        const u = String(url).replace(/^.*\/api/, '/api'); let body = { items: [] };
        calls.push({ url: u, method: opts.method || 'GET', body: opts.body ? JSON.parse(opts.body) : null });
        if (u.includes('/api/fx/usd-mxn')) body = { rate: 18.0, asOf: '2026-12-11', source: 'x' };
        else if (u.startsWith('/api/month-close/mapping')) body = { ok: true, accounts: 1, categories: 1 };
        else if (/\/api\/month-close\/\d{4}-\d{2}\/package/.test(u)) {
          return { ok: true, status: 200, blob: async () => ({ size: 20480 }), json: async () => ({}) };
        } else if (/\/api\/month-close\/\d{4}-\d{2}$/.test(u)) body = { ...PREVIEW, ym: u.slice(-7) };
        return { ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) };
      };
    },
  });
  const w = dom.window, $ = (id) => w.document.getElementById(id);
  const wait = async (fn, ms = 3000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { try { if (fn()) return true; } catch { /* */ } await new Promise((r) => setTimeout(r, 20)); } throw new Error('timeout ' + fn); };
  await new Promise((r) => setTimeout(r, 80));
  return { w, $, calls, dom, wait };
}

// 비디렉터 — 탭 숨김
{
  const { $, dom } = await boot('treasury');
  assert.equal($('tabClose').classList.contains('hidden'), true);
  dom.window.close();
}

// 디렉터
{
  const { $, calls, dom, wait, w } = await boot('director');
  assert.equal($('tabClose').classList.contains('hidden'), false);
  $('tabClose').click();
  await wait(() => $('mc-body').textContent.includes('빠지는 계좌'));
  const exp = new Date(); exp.setDate(1); exp.setMonth(exp.getMonth() - 1);
  assert.equal($('mc-month').value, exp.toISOString().slice(0, 7), '기본 = 지난달');
  const body = $('mc-body').textContent;
  assert.ok(body.includes('빠지는 계좌 2개') && body.includes('금고 MXN') && body.includes('불공제 계좌'));
  assert.ok(body.includes('거래 9건') && body.includes('받은 CFDI 2'));
  assert.ok(body.includes('지출인데 CFDI·첨부가 없음') && body.includes('Papelería'));
  // 포함 계좌 표에는 제외 계좌가 없음 · 비어 있는 계정 칸은 노란색
  const accInputs = [...w.document.querySelectorAll('#mc-body .mc-acc')];
  assert.deepEqual(accInputs.map((i) => i.dataset.id), ['1', '2']);
  assert.match(accInputs[1].getAttribute('style'), /fff8dc/);
  // 이전/다음 달
  $('mc-prev').click();
  await wait(() => calls.some((c) => /\/api\/month-close\/\d{4}-\d{2}$/.test(c.url) && c.url.endsWith($('mc-month').value)));
  await new Promise((r) => setTimeout(r, 60));
  // 저장 (다시 그려진 칸)
  const accNow = [...w.document.querySelectorAll('#mc-body .mc-acc')];
  accNow[1].value = '1021008 Shinhan Bank USD';
  w.document.querySelector('#mc-body .mc-cat[data-code="6130"]').value = '6990013 Gastos Varios';
  $('mc-save').click();
  await wait(() => calls.some((c) => c.method === 'PUT'));
  const put = calls.find((c) => c.method === 'PUT');
  assert.equal(put.url, '/api/month-close/mapping');
  assert.deepEqual(put.body.accounts, [{ id: 1, cuenta: '1021006 BBVA MXN Nómina' }, { id: 2, cuenta: '1021008 Shinhan Bank USD' }]);
  assert.ok(put.body.categories.some((c) => c.code === '6130' && c.cuenta === '6990013 Gastos Varios'));
  await wait(() => $('mc-msg').className.includes('ok'));
  // 내려받기
  $('mc-dl').click();
  await wait(() => calls.some((c) => c.download));
  const ym = $('mc-month').value;
  assert.ok(calls.some((c) => c.url === `/api/month-close/${ym}/package`));
  assert.equal(calls.find((c) => c.download).download, `Refatrix_Cierre_${ym}.zip`);
  await wait(() => $('mc-msg').textContent.includes('20 KB'));
  dom.window.close();
}
console.log('month_close_front OK');
