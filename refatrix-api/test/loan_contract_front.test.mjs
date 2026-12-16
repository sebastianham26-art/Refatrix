// 0391 화면 — 재무 › 차입금: 디렉터 탭 · 새 계약 양식(①~㉑) · 미리보기 · 발행(→ PDF) · 계약 목록(일정·다시 만들기·취소) ·
//   계약 없는 차입/과거 거래 → 양식 채움 · 재분류 · 거래 등록 차입 → 「계약서·상환 일정 발행」 연결. jsdom + fetch 스텁.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { JSDOM } from 'jsdom';

const HERE = dirname(fileURLToPath(import.meta.url));
const FIN = readFileSync(join(HERE, '..', '..', 'refatrix-finance.html'), 'utf8');
const NAV = readFileSync(join(HERE, '..', '..', 'refatrix-nav.js'), 'utf8');
assert.match(FIN, /<title>[^<]*fin-1215loan<\/title>/);
assert.match(NAV, /finLoan:\{file:'refatrix-finance\.html'[^}]*tab:'loan'\}/);
assert.match(NAV, /finLoan:'__director__'/);
const blk = FIN.slice(FIN.indexOf('// ===== 0391 차입금'), FIN.indexOf("$('go').addEventListener('click',login);"));
assert.ok(blk.length > 4000);
assert.doesNotMatch(blk, /\son(click|change|input)=/i);
assert.doesNotMatch(FIN.slice(FIN.indexOf('id="loanCard"'), FIN.indexOf('id="apprCard"')), /\son(click|change|input)=/i);
for (const n of ['①', '②', '③', '④', '⑤', '⑨', '⑩', '⑪', '⑫', '⑬', '⑭', '⑮', '⑯', '⑰', '⑱', '⑲', '⑳', '㉑']) assert.ok(FIN.includes(n + ' '), 'field ' + n);

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const token = 'h.' + b64({ sub: 1, exp: Math.floor(Date.now() / 1000) + 3600 }) + '.s';
const ACCS = [{ id: 1, name: 'BBVA MXN', currency: 'MXN', balance: 0 }, { id: 3, name: 'Shinhan USD', currency: 'USD', balance: 0 }];
const OVERVIEW = {
  today: '2026-12-15',
  contracts: [{ id: 5, contract_no: 'MUT-2026-001', lang: 'en_ko', status: 'issued', amount: 50000, currency: 'USD', rate_pct: 6, interest_schedule: 'annual', repayment: 'bullet',
    txn_id: 10, has_pdf: true, disburse_date: '2026-11-09', maturity_date: '2036-11-04', agreement_date: '2026-11-05', lender: 'LEEAN CORPORATION CO., LTD.', account_name: 'Shinhan USD',
    n_pay: 11, n_done: 0, disb_status: 'actual', next_due: { date: '2027-11-05', kind: 'interest', amount: 2967.12 }, interest_total: 29967.12, interest_to_date: 299.18 }],
  borrows_without_contract: [{ id: 11, txn_date: '2026-11-20', amount: 200000, currency: 'MXN', account_id: 1, account_name: 'BBVA MXN', loan_kind: 'borrow', counterparty: 'Recimty Tech', reclass: false }],
  loans: [{ id: 11, txn_date: '2026-11-20', amount: 200000, currency: 'MXN', account_id: 1, account_name: 'BBVA MXN', loan_kind: 'borrow', counterparty: 'Recimty Tech', reclass: false }],
  balances: [{ counterparty: 'LEEAN CORPORATION CO., LTD.', currency: 'USD', borrowed: 50000, repaid: 0, owed: 50000, lent: 0, collected: 0, receivable: 0, capital: 0 }],
  parties: [{ id: 1, name: 'LEEAN CORPORATION CO., LTD.', person_type: 'PM', country: 'Republic of Korea', reg_no: '110111', rfc: '', address: 'Seoul', rep_name: 'J. LEE', rep_title: 'CEO', repay_account: 'KEB 123' }],
  borrower: { name: 'REFATRIX, S. DE R.L. DE C.V.', rfc: 'REF220511AB1', address: 'Monterrey' },
  settings: { borrower_rep: 'TAEK JIN, OH', borrower_rep_title: 'President', default_rate: 6, default_years: 1, default_interest: 'annual', sign_place: 'Monterrey, Nuevo León, Mexico' },
};
const CANDS = { items: [{ id: 20, txn_date: '2026-11-09', direction: 'in', amount: 50000, currency: 'USD', account_id: 3, category_code: '4020', category_name: '기타수입', memo: 'Préstamo LEEAN', account_name: 'Shinhan USD', suggest: 'borrow', counterparty_guess: 'LEEAN', likely: true }] };
const LINK = { items: [{ id: 20, txn_date: '2026-11-09', amount: 50000, currency: 'USD', status: 'actual', category: '4020 기타수입', memo: 'Préstamo LEEAN', exact: true }] };
const PREVIEW = { currency: 'USD', totals: { interest: 29967.12, principal: 50000, payments: 11 }, missing: ['⑰ 연체이자율'],
  schedule: [{ seq: 0, kind: 'disburse', due_date: '2026-11-09', amount: 50000, outstanding: 50000 }, { seq: 1, kind: 'interest', due_date: '2027-11-05', amount: 2967.12, outstanding: 50000, days: 361 },
    { seq: 2, kind: 'principal', due_date: '2036-11-04', amount: 50000, outstanding: 0 }] };

async function boot(role) {
  const calls = [];
  const dom = new JSDOM(FIN.replace(/<script src="refatrix-nav\.js[^"]*"><\/script>/, ''), {
    url: 'http://erp.test/refatrix-finance.html', runScripts: 'dangerously', pretendToBeVisual: true,
    beforeParse(w) {
      w.sessionStorage.setItem('refatrix_session', JSON.stringify({ token, api: '', user: { name: 'T', role } }));
      w.confirm = () => true; w.alert = () => {}; w.scrollTo = () => {}; w.HTMLElement.prototype.scrollIntoView = () => {};
      w.URL.createObjectURL = () => 'blob:x'; w.URL.revokeObjectURL = () => {};
      w.HTMLAnchorElement.prototype.click = function () { calls.push({ download: this.download }); };
      w.fetch = async (url, opts = {}) => {
        const u = String(url).replace(/^.*\/api/, '/api'); let body = { items: [] };
        calls.push({ url: u, method: opts.method || 'GET', body: opts.body ? JSON.parse(opts.body) : null });
        const hdr = { get: (k) => (/disposition/i.test(k) ? 'attachment; filename="Contrato_mutuo_MUT-2026-002.pdf"' : null) };
        if (u.includes('/api/fx/usd-mxn')) body = { rate: 18, source: 'x' };
        else if (u.includes('/api/categories')) body = { items: [{ code: '6130', name: '기타경비', group_name: '판관비' }] };
        else if (u.includes('/api/accounts')) body = { items: ACCS, accounts: ACCS };
        else if (u === '/api/transactions/loan') body = { ok: true, id: 99, approved: true, amount_mxn: 200000, category_code: '2010' };
        else if (/\/api\/loans\/contracts\/\d+\/pdf/.test(u)) return { ok: true, status: 200, headers: hdr, blob: async () => ({ size: 9000 }) };
        else if (/\/api\/loans\/contracts\/\d+\/regenerate/.test(u)) body = { ok: true, contract_no: 'MUT-2026-001', missing: [] };
        else if (/\/api\/loans\/contracts\/\d+\/cancel/.test(u)) body = { ok: true, contract_no: 'MUT-2026-001', deleted_plans: 11 };
        else if (/\/api\/loans\/contracts\/\d+$/.test(u)) body = { contract: { currency: 'USD' }, schedule: [{ seq: 1, kind: 'interest', due_date: '2027-11-05', amount: 2967.12, txn_id: 31, state: 'plan' }] };
        else if (u === '/api/loans/overview') body = OVERVIEW;
        else if (u.startsWith('/api/loans/reclass-candidates')) body = CANDS;
        else if (u.startsWith('/api/loans/link-candidates')) body = LINK;
        else if (u === '/api/loans/preview') body = PREVIEW;
        else if (u === '/api/loans/issue') body = { ok: true, id: 6, contract_no: 'MUT-2026-002', txn_id: 20, linked: true, rows: 12, missing: ['⑰ 연체이자율'], totals: PREVIEW.totals };
        else if (u === '/api/loans/reclass') body = { ok: true, id: 20, category_code: '2010', prev_category: '4020' };
        else if (u === '/api/loans/settings') body = { ok: true };
        return { ok: true, status: 200, headers: hdr, json: async () => body, text: async () => JSON.stringify(body) };
      };
    },
  });
  const w = dom.window, $ = (id) => w.document.getElementById(id);
  const wait = async (fn, ms = 3000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { try { if (fn()) return true; } catch { /* */ } await new Promise((r) => setTimeout(r, 20)); } throw new Error('timeout ' + fn); };
  await new Promise((r) => setTimeout(r, 60));
  await wait(() => $('l-acc').options.length > 0);
  return { w, $, calls, dom, wait };
}

{ const { $, dom } = await boot('treasury'); assert.equal($('tabLoan').classList.contains('hidden'), true); dom.window.close(); }
{
  const { $, calls, dom, wait, w } = await boot('director');
  assert.equal($('tabLoan').classList.contains('hidden'), false);
  $('tabLoan').click();
  await wait(() => $('ln-body').textContent.includes('MUT-2026-001'));
  const txt = $('ln-body').textContent;
  assert.ok(txt.includes('입금됨') && txt.includes('0/11') && txt.includes('2027-11-05') && txt.includes('Recimty Tech') && txt.includes('Préstamo LEEAN'));
  // 일정 펼치기 · 다시 만들기 · 취소
  w.document.querySelector('#ln-body .ln-sch[data-id="5"]').click();
  await wait(() => !$('ln-sch-5').classList.contains('hidden') && $('ln-sch-5').textContent.includes('예정'));
  w.document.querySelector('#ln-body .ln-regen[data-id="5"]').click();
  await wait(() => $('ln-msg').textContent.includes('빈칸 없음'));
  w.document.querySelector('#ln-body .ln-cancel[data-id="5"]').click();
  await wait(() => $('ln-msg').textContent.includes('예정 11건 삭제'));

  // 과거 기타수입 → 「📝 계약 발행」: 양식이 채워지고 입금 연결 선택됨
  w.document.querySelector('#ln-body .ln-rc-issue[data-id="20"]').click();
  await wait(() => !$('ln-form').classList.contains('hidden') && $('lf-link').value === '20');
  assert.deepEqual([$('lf-l-name').value, $('lf-acc').value, $('lf-amt').value, $('lf-disb').value], ['LEEAN', '3', '50000', '2026-11-09']);
  assert.equal($('lf-amt-l').textContent, '⑩ 대부원금 (USD)');
  assert.equal($('lf-b-rep').value, 'TAEK JIN, OH');
  assert.equal($('lf-end').value, '2027-11-08');            // 기본 1년
  // 대주 선택 → 저장된 정보 자동 채움
  $('lf-l-name').value = 'LEEAN CORPORATION CO., LTD.'; $('lf-l-name').dispatchEvent(new w.Event('change'));
  assert.deepEqual([$('lf-l-country').value, $('lf-l-rep').value, $('lf-l-acct').value], ['Republic of Korea', 'J. LEE', 'KEB 123']);
  // 기간 10년 · 준거법·분쟁 프리셋
  $('lf-start').value = '2026-11-05';
  w.document.querySelector('#ln-form .lf-yrs[data-y="10"]').click();
  assert.equal($('lf-end').value, '2036-11-04');
  $('lf-law-p').value = 'mx'; $('lf-law-p').dispatchEvent(new w.Event('change'));
  $('lf-forum-p').value = 'mty'; $('lf-forum-p').dispatchEvent(new w.Event('change'));
  assert.deepEqual([$('lf-law-ko').value, $('lf-forum-en').value], ['멕시코합중국', 'the competent courts of Monterrey, Nuevo León, Mexico']);
  // 미리보기
  $('lf-preview').click();
  await wait(() => $('lf-out').textContent.includes('이자 합계') && $('lf-out').textContent.includes('⑰ 연체이자율'));
  const pv = calls.filter((c) => c.url === '/api/loans/preview').pop().body;
  assert.deepEqual([pv.account_id, pv.amount, pv.term_start, pv.maturity_date, pv.rate_pct, pv.link_txn_id, pv.lang, pv.lender.name, pv.lender.rep_title, pv.governing_law_en],
    [3, 50000, '2026-11-05', '2036-11-04', 6, 20, 'en_ko', 'LEEAN CORPORATION CO., LTD.', 'CEO', 'the United Mexican States']);
  // 발행 → PDF 내려받기 · 양식 닫힘 · 안내
  const nDl = calls.filter((c) => c.download).length;
  $('lf-issue').click();
  await wait(() => calls.filter((c) => c.download).length > nDl);
  assert.equal(calls.filter((c) => c.download).pop().download, 'Contrato_mutuo_MUT-2026-002.pdf');
  assert.ok(calls.some((c) => c.url === '/api/loans/contracts/6/pdf'));
  await wait(() => $('ln-msg').textContent.includes('MUT-2026-002 발행') && $('ln-msg').textContent.includes('일정 12건'));
  assert.equal($('ln-form').classList.contains('hidden'), true);
  // 계약 없는 차입 → 양식
  w.document.querySelector('#ln-body .ln-wo[data-id="11"]').click();
  await wait(() => $('lf-l-name').value === 'Recimty Tech' && $('lf-acc').value === '1');
  // 재분류(바꾸기)
  w.document.querySelector('#ln-body .ln-rc[data-id="20"]').click();
  await wait(() => calls.some((c) => c.url === '/api/loans/reclass'));
  assert.deepEqual(calls.find((c) => c.url === '/api/loans/reclass').body, { txn_id: 20, loan_kind: 'borrow', counterparty: 'LEEAN' });

  // 거래 등록 › 차입 등록 → 「📝 계약서 · 상환 일정 발행」 → 차입금 탭 양식
  $('tabNew').click(); await new Promise((r) => setTimeout(r, 30));
  w.document.querySelector('#mvSeg .segb[data-mv="loan"]').click();
  $('l-kind').value = 'borrow'; $('l-cp').value = 'Mexcor'; $('l-acc').value = '1'; $('l-date').value = '2026-12-10'; $('l-amt').value = '70000';
  $('l-save').click();
  await wait(() => [...$('l-msg').querySelectorAll('button')].some((b) => b.textContent.includes('계약서')));
  [...$('l-msg').querySelectorAll('button')].find((b) => b.textContent.includes('계약서')).click();
  await wait(() => !$('loanCard').classList.contains('hidden') && $('lf-l-name').value === 'Mexcor' && $('lf-link').value === '99' || ($('lf-l-name').value === 'Mexcor' && $('lf-amt').value === '70000'));
  assert.equal($('lf-disb').value, '2026-12-10');
  dom.window.close();
}
console.log('loan_contract_front OK');
