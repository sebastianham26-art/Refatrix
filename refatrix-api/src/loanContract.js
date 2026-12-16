// ===== 차입 계약 — 일정 계산 · 계약서 PDF (영문·국문 / 스페인어) — 0391 · 2026-12-15 =====
// 계약 = 차입금 계획. buildSchedule() 이 입금·이자·원금 상환 일정을 만들고, buildContractPdf() 가 계약서를 찍는다.
// 비어 있는 값은 「__________」로 인쇄 — 손으로 채울 수 있게(발행은 막지 않음).
import PDFDocument from 'pdfkit';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const FONT_DIR = join(HERE, '..', 'assets', 'fonts');
const KR = join(FONT_DIR, 'IBMPlexSansKR-Regular.ttf');
const KRB = join(FONT_DIR, 'IBMPlexSansKR-SemiBold.ttf');
const LAT = join(FONT_DIR, 'IBMPlexSans-Regular.ttf');      // 한글 폰트에 á é ó ñ 등이 없어 라틴 글자는 이 폰트로
const LATB = join(FONT_DIR, 'IBMPlexSans-SemiBold.ttf');
const HANGUL_RE = /([\u1100-\u11FF\u2460-\u24FF\u3000-\u303F\u3130-\u318F\u3200-\u32FF\uAC00-\uD7AF\uFF00-\uFFEF]+)/;
// 글꼴 고르기: 한글이 있으면 한글 폰트로 찍고, 그 안에서 악센트 라틴 글자(á é ó ñ …)가 든 단어만 라틴 폰트로 바꾼다.
//   (한글 폰트에 그 글자가 없음) — 단어 단위로만 바꿔 줄바꿈이 어색하게 끊기지 않게.
const ACCENT_WORD_RE = /(\S*[\u00C0-\u024F]\S*)/;
export function fontRuns(txt) {
  const t = String(txt == null ? '' : txt);
  if (!HANGUL_RE.test(t)) return t ? [{ s: t, ko: false }] : [];
  return t.split(ACCENT_WORD_RE).filter((x) => x !== '').map((x) => ({ s: x, ko: !ACCENT_WORD_RE.test(x) }));
}
function mtext(doc, txt, x, y, opts = {}, bold = false) {
  const runs = fontRuns(txt);
  if (!runs.length) runs.push({ s: ' ', ko: false });
  runs.forEach((r, i) => {
    doc.font(r.ko ? (bold ? 'KRB' : 'KR') : (bold ? 'LB' : 'L'));
    const o = { ...opts, continued: i < runs.length - 1 };
    if (i === 0 && x != null) doc.text(r.s, x, y, o); else doc.text(r.s, o);
  });
}
const r2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
export const BLANK = '__________';
const B = (v) => (v != null && String(v).trim() ? String(v).trim() : BLANK);

// ── 숫자 → 글자 ──────────────────────────────────────────
const UNI = ['', 'UN', 'DOS', 'TRES', 'CUATRO', 'CINCO', 'SEIS', 'SIETE', 'OCHO', 'NUEVE', 'DIEZ', 'ONCE', 'DOCE', 'TRECE', 'CATORCE',
  'QUINCE', 'DIECISÉIS', 'DIECISIETE', 'DIECIOCHO', 'DIECINUEVE', 'VEINTE', 'VEINTIÚN', 'VEINTIDÓS', 'VEINTITRÉS', 'VEINTICUATRO',
  'VEINTICINCO', 'VEINTISÉIS', 'VEINTISIETE', 'VEINTIOCHO', 'VEINTINUEVE'];
const DEC = ['', '', '', 'TREINTA', 'CUARENTA', 'CINCUENTA', 'SESENTA', 'SETENTA', 'OCHENTA', 'NOVENTA'];
const CEN = ['', 'CIENTO', 'DOSCIENTOS', 'TRESCIENTOS', 'CUATROCIENTOS', 'QUINIENTOS', 'SEISCIENTOS', 'SETECIENTOS', 'OCHOCIENTOS', 'NOVECIENTOS'];
function under1000(n) {
  if (n === 0) return '';
  if (n === 100) return 'CIEN';
  const c = Math.floor(n / 100), r = n % 100;
  let s = CEN[c];
  if (r) { const t = r < 30 ? UNI[r] : DEC[Math.floor(r / 10)] + (r % 10 ? ' Y ' + UNI[r % 10] : ''); s = (s ? s + ' ' : '') + t; }
  return s;
}
export function intToWordsEs(n) {
  n = Math.floor(Math.abs(Number(n) || 0));
  if (n === 0) return 'CERO';
  const parts = [], mill = Math.floor(n / 1e6), miles = Math.floor((n % 1e6) / 1000), resto = n % 1000;
  if (mill) parts.push(mill >= 1000 ? intToWordsEs(mill) + ' MILLONES' : (mill === 1 ? 'UN MILLÓN' : under1000(mill) + ' MILLONES'));
  if (miles) parts.push(miles === 1 ? 'MIL' : under1000(miles) + ' MIL');
  if (resto) parts.push(under1000(resto));
  return parts.join(' ');
}
export function amountWordsEs(amount, currency = 'MXN') {
  const v = Math.round(Math.abs(Number(amount) || 0) * 100);
  const ent = Math.floor(v / 100), cts = String(v % 100).padStart(2, '0');
  const w = intToWordsEs(ent), de = /MILLÓN$|MILLONES$/.test(w) ? ' DE' : '';
  if (currency === 'USD') return `${w}${de} ${ent === 1 ? 'DÓLAR' : 'DÓLARES'} ${cts}/100 USD (DÓLARES DE LOS ESTADOS UNIDOS DE AMÉRICA)`;
  return `${w}${de} ${ent === 1 ? 'PESO' : 'PESOS'} ${cts}/100 M.N.`;
}
const EN1 = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen',
  'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
const EN10 = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];
function en1000(n) {
  const h = Math.floor(n / 100), r = n % 100, out = [];
  if (h) out.push(EN1[h] + ' Hundred');
  if (r) out.push(r < 20 ? EN1[r] : EN10[Math.floor(r / 10)] + (r % 10 ? '-' + EN1[r % 10] : ''));
  return out.join(' ');
}
export function intToWordsEn(n) {
  n = Math.floor(Math.abs(Number(n) || 0));
  if (n === 0) return 'Zero';
  const scales = [[1e9, 'Billion'], [1e6, 'Million'], [1e3, 'Thousand']], out = [];
  for (const [v, w] of scales) if (n >= v) { out.push(en1000(Math.floor(n / v)) + ' ' + w); n %= v; }
  if (n) out.push(en1000(n));
  return out.join(' ');
}
const CUR_EN = { USD: ['US Dollar', 'US Dollars'], MXN: ['Mexican Peso', 'Mexican Pesos'], KRW: ['Korean Won', 'Korean Won'] };
const CUR_KO = { USD: '미합중국 달러', MXN: '멕시코 페소', KRW: '대한민국 원' };
export function amountWordsEn(amount, currency = 'USD') {
  const v = Math.round(Math.abs(Number(amount) || 0) * 100), ent = Math.floor(v / 100), cts = v % 100;
  const nm = CUR_EN[currency] || [currency, currency];
  return `${intToWordsEn(ent)} ${ent === 1 ? nm[0] : nm[1]}${cts ? ` and ${String(cts).padStart(2, '0')}/100` : ''}`;
}
export const fmtNum = (n) => Math.abs(Number(n) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export function money(n, cur) { return `$${fmtNum(n)} ${cur === 'USD' ? 'USD' : 'M.N.'}`; }

// ── 날짜 ────────────────────────────────────────────────
const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const ymd = (d) => /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(d || ''));
export function fechaLarga(d) { const m = ymd(d); return m ? `${Number(m[3])} de ${MESES[Number(m[2]) - 1]} de ${m[1]}` : BLANK; }
export function dateEn(d) { const m = ymd(d); return m ? `${MONTHS[Number(m[2]) - 1]} ${Number(m[3])}, ${m[1]}` : BLANK; }
export function dateKo(d) { const m = ymd(d); return m ? `${m[1]}년 ${Number(m[2])}월 ${Number(m[3])}일` : BLANK; }
export function addMonths(d, n) {
  const [y, m, day] = String(d).split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1 + Number(n), 1));
  const last = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0)).getUTCDate();
  t.setUTCDate(Math.min(day, last));
  return t.toISOString().slice(0, 10);
}
export function addDays(d, n) { const t = new Date(Date.parse(d + 'T00:00:00Z') + n * 86400000); return t.toISOString().slice(0, 10); }
const days = (a, b) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86400000);
export function simpleInterest(amount, ratePct, from, to) {
  const n = days(from, to);
  return n > 0 ? r2(Number(amount) * (Number(ratePct) / 100) * n / 365) : 0;
}

// ── 일정 ────────────────────────────────────────────────
export const STEP = { monthly: 1, quarterly: 3, semiannual: 6, annual: 12, maturity: 0 };
// c: { amount, rate_pct, disburse_date, term_start, maturity_date, interest_schedule, repayment }
// → [{ seq, kind:'disburse'|'interest'|'principal', due_date, amount, outstanding, days? }]
export function buildSchedule(c) {
  const P = r2(c.amount), rate = Number(c.rate_pct) || 0;
  const step = STEP[c.interest_schedule] ?? 12;
  const start = c.term_start || c.disburse_date, mat = c.maturity_date, disb = c.disburse_date;
  const dates = [];
  if (step > 0) {
    for (let k = 1; k < 1000; k++) { const d = addMonths(start, k * step); if (d >= mat) break; if (d > disb) dates.push(d); }
  }
  dates.push(mat);
  const inst = c.repayment === 'installments' && dates.length > 1;
  const per = inst ? Math.floor((P / dates.length) * 100) / 100 : 0;
  const rows = [{ seq: 0, kind: 'disburse', due_date: disb, amount: P, outstanding: P }];
  let out = P, prev = disb, seq = 1;
  dates.forEach((d, i) => {
    const it = simpleInterest(out, rate, prev, d);
    if (it > 0) rows.push({ seq: seq++, kind: 'interest', due_date: d, amount: it, outstanding: out, days: days(prev, d) });
    const last = i === dates.length - 1;
    const pr = inst ? (last ? r2(out) : per) : (last ? r2(out) : 0);
    if (pr > 0) { out = r2(out - pr); rows.push({ seq: seq++, kind: 'principal', due_date: d, amount: pr, outstanding: out }); }
    prev = d;
  });
  return rows;
}
export function scheduleTotals(rows) {
  return { interest: r2(rows.filter((r) => r.kind === 'interest').reduce((s, r) => s + r.amount, 0)),
    principal: r2(rows.filter((r) => r.kind === 'principal').reduce((s, r) => s + r.amount, 0)),
    payments: rows.filter((r) => r.kind !== 'disburse').length };
}

// ── 문구 ────────────────────────────────────────────────
const INT_EN = { maturity: 'in a single payment on the Maturity Date, together with the principal',
  monthly: 'monthly in arrears, on each monthly anniversary of the commencement date of the term and on the Maturity Date',
  quarterly: 'quarterly in arrears, every three (3) months from the commencement date of the term and on the Maturity Date',
  semiannual: 'semi-annually in arrears, every six (6) months from the commencement date of the term and on the Maturity Date',
  annual: 'annually in arrears, on each anniversary of the commencement date of the term and on the Maturity Date' };
const INT_KO = { maturity: '만기일에 원금과 함께 일시에', monthly: '대부기간 개시일로부터 매월 해당일 및 만기일에 후급으로',
  quarterly: '대부기간 개시일로부터 3개월마다 및 만기일에 후급으로', semiannual: '대부기간 개시일로부터 6개월마다 및 만기일에 후급으로',
  annual: '대부기간 개시일로부터 매 1년이 되는 날 및 만기일에 후급으로' };
const INT_ES = { maturity: 'Los intereses devengados se pagarán junto con el capital en la fecha de vencimiento.',
  monthly: 'Los intereses se pagarán mensualmente, por periodos vencidos, en cada aniversario mensual de la fecha de inicio del plazo y en la fecha de vencimiento.',
  quarterly: 'Los intereses se pagarán trimestralmente, por periodos vencidos, cada tres meses a partir de la fecha de inicio del plazo y en la fecha de vencimiento.',
  semiannual: 'Los intereses se pagarán semestralmente, por periodos vencidos, cada seis meses a partir de la fecha de inicio del plazo y en la fecha de vencimiento.',
  annual: 'Los intereses se pagarán anualmente, por periodos vencidos, en cada aniversario de la fecha de inicio del plazo y en la fecha de vencimiento.' };
export const INT_LABEL_KO = { maturity: '만기 일시', monthly: '매월', quarterly: '분기(3개월)', semiannual: '반기(6개월)', annual: '매년' };
function repayEn(c, n) { return c.repayment === 'installments' && n > 1 ? `in ${n} equal installments on each interest payment date` : 'in a single payment on the Maturity Date'; }
function repayKo(c, n) { return c.repayment === 'installments' && n > 1 ? `각 이자 지급일에 ${n}회 균등 분할하여` : '만기일에 일시에'; }
const pct = (v) => (v == null || v === '' ? BLANK : String(Number(v)));

// c = 계약 전체: { contract_no, lang, amount, currency, rate_pct, agreement_date, disburse_date, term_start, maturity_date,
//   interest_schedule, repayment, default_rate_pct, governing_law_en/ko, forum_en/ko, sign_place, lender_repay_account,
//   borrower_account_text, account_name, lender:{name, person_type, country, reg_no, rfc, address, rep_name, rep_title},
//   borrower:{name, rfc, address, rep, rep_title}, n_payments }
export function enKoSections(c) {
  const L = c.lender || {}, Bo = c.borrower || {};
  const amtEn = `${c.currency} ${fmtNum(c.amount)} (${amountWordsEn(c.amount, c.currency)})`;
  const amtKo = `${CUR_KO[c.currency] || c.currency} ${fmtNum(c.amount)}`;
  const lenderRep = L.rep_name ? `${L.rep_name}${L.rep_title ? ', ' + L.rep_title : ''}` : BLANK;
  const borRep = Bo.rep ? `${Bo.rep}${Bo.rep_title ? ', ' + Bo.rep_title : ''}` : BLANK;
  const acct = c.borrower_account_text || c.account_name;
  const nInst = c.n_payments || 1;
  const art = (en, ko, pEn, pKo) => ({ h: `${en} / ${ko}`, en: pEn, ko: pKo });
  return {
    title: 'LOAN AGREEMENT', titleKo: '금전소비대차계약서',
    intro: [`This Loan Agreement (the "Agreement") is made and entered into on ${dateEn(c.agreement_date)} by and between:`,
      `본 금전소비대차계약(이하 "본 계약")은 ${dateKo(c.agreement_date)}에 아래 당사자 사이에 체결된다.`],
    lender: [`${B(L.name)}, a ${L.person_type === 'PF' ? 'natural person of' : 'company incorporated under the laws of'} ${B(L.country)}, with ${L.person_type === 'PF' ? 'tax identification' : 'registration'} no. ${B(L.reg_no || L.rfc)} and its address at ${B(L.address)}${L.person_type === 'PF' ? '' : `, represented by ${lenderRep}`} (the "Lender").`,
      `${B(L.country)} ${L.person_type === 'PF' ? '국적의 개인으로 납세번호' : '법률에 따라 설립되고 등록번호'} ${B(L.reg_no || L.rfc)}, 주소 ${B(L.address)}${L.person_type === 'PF' ? '인' : `에 소재하며 ${lenderRep}가 대표하는`} ${B(L.name)} (이하 "대주").`],
    borrower: [`${B(Bo.name)}, a company incorporated under the laws of the United Mexican States, with RFC ${B(Bo.rfc)} and its registered address at ${B(Bo.address)}, represented by ${borRep} (the "Borrower").`,
      `멕시코합중국 법률에 따라 설립되고 RFC ${B(Bo.rfc)}, 주소 ${B(Bo.address)}에 소재하며 ${borRep}가 대표하는 ${B(Bo.name)} (이하 "차주").`],
    parties: ['The Lender and the Borrower are each a "Party" and together the "Parties".', '대주와 차주를 각각 "당사자", 함께 "당사자들"이라 한다.'],
    recitals: ['The Borrower wishes to borrow funds for its working capital and business operations, and the Lender agrees to lend such funds on the terms set out in this Agreement. The Parties therefore agree as follows.',
      '차주는 운영자금 및 사업 수행을 위하여 자금을 차입하고자 하며, 대주는 본 계약에서 정한 조건에 따라 이를 대여하기로 한다. 이에 당사자들은 다음과 같이 합의한다.'],
    articles: [
      art('Article 1. Loan', '제1조 (대부금)',
        `The Lender agrees to lend to the Borrower the principal amount of ${amtEn} (the "Loan"), and the Borrower agrees to repay the Loan together with interest in accordance with this Agreement.`,
        `대주는 차주에게 원금 ${amtKo}(이하 "대부금")을 대여하고, 차주는 본 계약에 따라 대부금과 이자를 상환한다.`),
      art('Article 2. Disbursement', '제2조 (지급)',
        `The Lender shall disburse the Loan in a single amount on ${dateEn(c.disburse_date)} by wire transfer to the Borrower's account ${B(acct)}. The Borrower's bank credit advice, or the Loan Receipt in the Annex, shall be conclusive evidence of disbursement.`,
        `대주는 ${dateKo(c.disburse_date)}에 대부금 전액을 차주 계좌 ${B(acct)}로 송금하여 지급한다. 차주 은행의 입금 확인서 또는 별첨 대부금 영수증명서를 지급의 증빙으로 한다.`),
      art('Article 3. Interest', '제3조 (이자)',
        `3.1 The outstanding principal shall bear interest at a fixed rate of ${pct(c.rate_pct)}% per annum, from (and including) the disbursement date to (but excluding) the date of full repayment. 3.2 Interest shall be calculated on a simple (non-compounding) basis on the actual number of days elapsed, on the basis of a 365-day year. 3.3 Interest shall be paid ${INT_EN[c.interest_schedule] || BLANK}.`,
        `3.1 대부금 잔액에 대하여 지급일(당일 포함)부터 전액 상환일(당일 제외)까지 연 ${pct(c.rate_pct)}%의 고정이율로 이자를 부과한다. 3.2 이자는 단리로 하며, 실제 경과일수를 기준으로 1년을 365일로 하여 계산한다. 3.3 이자는 ${INT_KO[c.interest_schedule] || BLANK} 지급한다.`),
      art('Article 4. Term and Repayment', '제4조 (기간 및 상환)',
        `The term of the Loan is from ${dateEn(c.term_start)} to ${dateEn(c.maturity_date)} (the "Maturity Date"). The Borrower shall repay the principal ${repayEn(c, nInst)}, and any outstanding principal and accrued interest shall be due and payable in full on the Maturity Date.`,
        `대부기간은 ${dateKo(c.term_start)}부터 ${dateKo(c.maturity_date)}(이하 "만기일")까지로 한다. 차주는 원금을 ${repayKo(c, nInst)} 상환하며, 만기일에 남은 원금과 발생한 이자 전액을 지급한다.`),
      art('Article 5. Prepayment', '제5조 (기한 전 상환)',
        'The Borrower may prepay all or part of the Loan at any time without premium or penalty, by giving the Lender at least ten (10) days\' prior written notice. Any prepayment shall be applied first to accrued interest and then to principal.',
        '차주는 대주에게 10일 전까지 서면으로 통지하여 언제든지 대부금의 전부 또는 일부를 수수료나 위약금 없이 기한 전에 상환할 수 있다. 기한 전 상환금은 발생한 이자에 먼저 충당하고 나머지를 원금에 충당한다.'),
      art('Article 6. Payments', '제6조 (지급 방법)',
        `All payments shall be made in the currency of the Loan by wire transfer to the Lender's account ${B(c.lender_repay_account)} or to another account the Lender designates in writing. Bank charges of the remitting bank shall be borne by the Borrower, and those of the receiving bank by the Lender. If a payment date is not a business day in both Mexico and the Lender's country, payment shall be made on the next business day.`,
        `모든 지급은 대부금과 같은 통화로 대주 계좌 ${B(c.lender_repay_account)} 또는 대주가 서면으로 지정하는 다른 계좌로 송금한다. 송금 은행 수수료는 차주가, 수취 은행 수수료는 대주가 부담한다. 지급일이 멕시코와 대주 소재국 중 어느 한 곳이라도 영업일이 아닌 경우 다음 영업일에 지급한다.`),
      art('Article 7. Taxes', '제7조 (세금)',
        'Each Party shall bear its own taxes. Where the Borrower is required by applicable law to withhold tax on interest paid to the Lender, the Borrower shall withhold and remit such tax to the competent tax authority, the net amount paid shall discharge the Borrower\'s obligation for that payment, and the Borrower shall provide the Lender with the withholding certificate. The Lender shall provide the documents reasonably required to apply any applicable tax treaty, including a certificate of tax residence.',
        '각 당사자는 자신에게 부과되는 세금을 부담한다. 관련 법령에 따라 차주가 대주에게 지급하는 이자에 대하여 원천징수 의무가 있는 경우 차주는 이를 원천징수하여 관할 세무당국에 납부하며, 원천징수 후 금액을 지급함으로써 해당 지급 의무를 이행한 것으로 본다. 차주는 대주에게 원천징수 영수증을 교부한다. 대주는 조세조약 적용에 필요한 거주자증명서 등 서류를 차주에게 제공한다.'),
      art('Article 8. Default Interest', '제8조 (연체이자)',
        `Any amount not paid when due shall bear default interest at ${pct(c.default_rate_pct)}% per annum, from the due date until the date of actual payment, in place of the rate in Article 3.`,
        `지급기일에 지급하지 않은 금액에는 지급기일부터 실제 지급일까지 제3조의 이율 대신 연 ${pct(c.default_rate_pct)}%의 연체이자를 부과한다.`),
      art('Article 9. Use of Proceeds', '제9조 (자금 용도)',
        'The Borrower shall use the Loan for its working capital and lawful business purposes only.', '차주는 대부금을 운영자금 및 적법한 사업 목적으로만 사용한다.'),
      art('Article 10. Representations and Warranties', '제10조 (진술 및 보장)',
        'Each Party represents and warrants that: (a) it is duly incorporated and validly existing under the laws of its jurisdiction; (b) it has full power and authority to enter into and perform this Agreement, and its signatory is duly authorized; and (c) this Agreement constitutes its legal, valid and binding obligation. The Lender further represents that the funds lent are of lawful origin.',
        '각 당사자는 다음을 진술하고 보장한다. (a) 소재국 법률에 따라 적법하게 설립되어 유효하게 존속하고 있다. (b) 본 계약을 체결하고 이행할 권한이 있으며, 서명자는 적법하게 권한을 위임받았다. (c) 본 계약은 자신에 대하여 적법하고 유효하며 구속력 있는 의무를 구성한다. 대주는 대여 자금의 출처가 적법함을 추가로 진술한다.'),
      art('Article 11. Events of Default', '제11조 (기한의 이익 상실)',
        'If (a) the Borrower fails to pay any amount when due and does not remedy the failure within thirty (30) days after written notice from the Lender, or (b) the Borrower becomes insolvent, is declared bankrupt (concurso mercantil) or is dissolved or liquidated, the Lender may, by written notice, declare all outstanding principal and accrued interest immediately due and payable.',
        '(a) 차주가 지급기일에 지급하지 않고 대주의 서면 통지를 받은 날부터 30일 이내에 이를 해소하지 않는 경우, 또는 (b) 차주가 지급불능 상태가 되거나 파산(concurso mercantil) 선고를 받거나 해산 또는 청산되는 경우, 대주는 서면 통지로 남은 원금과 발생한 이자 전액의 즉시 지급을 청구할 수 있다.'),
      art('Article 12. Notices', '제12조 (통지)',
        'All notices under this Agreement shall be in writing and delivered by hand, courier or e-mail to the addresses stated above, or to another address a Party notifies in writing.',
        '본 계약에 따른 모든 통지는 서면으로 하며, 위에 적은 주소 또는 당사자가 서면으로 통지한 다른 주소로 직접 전달, 특송 또는 전자우편으로 한다.'),
      art('Article 13. Assignment', '제13조 (양도)',
        'Neither Party may assign or transfer its rights or obligations under this Agreement without the prior written consent of the other Party.',
        '어느 당사자도 상대방의 사전 서면 동의 없이 본 계약상의 권리 또는 의무를 양도하거나 이전할 수 없다.'),
      art('Article 14. Governing Law and Disputes', '제14조 (준거법 및 분쟁 해결)',
        `This Agreement shall be governed by the laws of ${B(c.governing_law_en)}. Any dispute arising out of or in connection with this Agreement shall be finally resolved by ${B(c.forum_en)}.`,
        `본 계약은 ${B(c.governing_law_ko)} 법률에 따라 해석된다. 본 계약과 관련하여 발생하는 모든 분쟁은 ${B(c.forum_ko)}에서 최종 해결한다.`),
      art('Article 15. Language', '제15조 (언어)',
        'This Agreement is executed in English and Korean. In case of any discrepancy between the two versions, the English version shall prevail.',
        '본 계약은 영문과 국문으로 작성한다. 두 언어본의 내용이 서로 다른 경우 영문본이 우선한다.'),
      art('Article 16. Entire Agreement and Amendment', '제16조 (완전합의 및 변경)',
        'This Agreement, including its Annex, constitutes the entire agreement between the Parties regarding the Loan and supersedes all prior understandings. Any amendment, including an extension of the term, shall be valid only if made in writing and signed by both Parties.',
        '본 계약(별첨 포함)은 대부금에 관한 당사자들 사이의 완전한 합의를 구성하며 이전의 모든 합의를 대체한다. 기간 연장을 포함한 본 계약의 변경은 양 당사자가 서면으로 작성하여 서명한 경우에만 효력이 있다.'),
      art('Article 17. Counterparts', '제17조 (계약서 부수)',
        'This Agreement is executed in two (2) original counterparts, one for each Party, each of which shall be deemed an original.',
        '본 계약서는 원본 2부를 작성하여 각 당사자가 1부씩 보관하며, 각각을 원본으로 본다.'),
    ],
    witness: [`IN WITNESS WHEREOF, the Parties have caused this Agreement to be executed by their duly authorized representatives at ${B(c.sign_place)} on the date first written above.`,
      `이상의 합의를 증명하기 위하여 당사자들은 위 계약 체결일에 ${B(c.sign_place)}에서 정당한 권한을 가진 대표자가 본 계약서에 서명한다.`],
    sign: { lender: { company: B(L.name), name: B(L.rep_name || (L.person_type === 'PF' ? L.name : '')), title: B(L.person_type === 'PF' ? '—' : L.rep_title) },
      borrower: { company: B(Bo.name), name: B(Bo.rep), title: B(Bo.rep_title) }, date: dateEn(c.agreement_date) },
    receipt: {
      rows1: [['Lender / 대주', B(L.name)], ['Borrower / 차주', B(Bo.name)], ["Borrower's Representative / 차주 대표자", B(Bo.rep)]],
      rows2: [['Receipt Date / 수령일', c.disburse_date || BLANK], ['Principal Amount / 대부원금', `${c.currency} ${fmtNum(c.amount)}`],
        ['Interest Rate / 이자율', `${pct(c.rate_pct)}% per annum / 연 ${pct(c.rate_pct)}%`], ['Loan Term / 대부기간', `From ${c.term_start || BLANK} To ${c.maturity_date || BLANK}`]],
      en: `The Borrower, ${B(Bo.name)}, hereby acknowledges the receipt of the principal amount of ${c.currency} ${fmtNum(c.amount)} from ${B(L.name)} on ${dateEn(c.disburse_date)}. The Borrower agrees to comply with the terms and conditions of the Loan Agreement dated ${dateEn(c.agreement_date)}, including the repayment of the principal and the stipulated interest by the Maturity Date.`,
      ko: `차주 ${B(Bo.name)}는 ${B(L.name)}로부터 ${amtKo}의 대부금을 ${dateKo(c.disburse_date)}에 수령하였음을 확인한다. 차주는 ${dateKo(c.agreement_date)}자 금전소비대차계약의 조건에 따라 만기일까지 원금 및 약정 이자를 상환할 것을 약속한다.`,
      rows3: [['Date / 일자', c.disburse_date || BLANK], ['Borrower / 차주', B(Bo.name)], ['By (Representative) / 서명', ''], ['Name / 성명', B(Bo.rep)], ['Title / 직위', B(Bo.rep_title)]],
    },
  };
}

export function esParagraphs(c) {
  const L = c.lender || {}, Bo = c.borrower || {};
  const rate = Number(c.rate_pct);
  const rateTxt = `${pct(c.rate_pct)}% (${intToWordsEs(Math.floor(rate)).toLowerCase()}${rate % 1 ? ' punto ' + String(rate.toFixed(2)).split('.')[1].replace(/0+$/, '') : ''} por ciento)`;
  const lenderId = L.rfc ? `con Registro Federal de Contribuyentes ${L.rfc}` : `con número de identificación fiscal ${B(L.reg_no)}`;
  const lenderIs = L.person_type === 'PM' ? `${B(L.name)}, sociedad representada en este acto por ${B(L.rep_name)}` : `${B(L.name)}, por su propio derecho`;
  const amt = `${money(c.amount, c.currency)} (${amountWordsEs(c.amount, c.currency)})`;
  const n = c.n_payments || 1;
  const repay = c.repayment === 'installments' && n > 1 ? `en ${n} pagos iguales en cada fecha de pago de intereses` : 'en un solo pago en la fecha de vencimiento';
  const acct = c.borrower_account_text || c.account_name;
  return {
    title: 'CONTRATO DE MUTUO CON INTERÉS',
    intro: `Contrato de mutuo con interés que celebran, por una parte, ${lenderIs}, a quien en lo sucesivo se le denominará "EL MUTUANTE", y por la otra parte, ${B(Bo.name)}, representada en este acto por ${B(Bo.rep)} en su carácter de ${Bo.rep_title || 'Representante legal'}, a quien en lo sucesivo se le denominará "LA MUTUARIA", al tenor de las siguientes declaraciones y cláusulas:`,
    decl: [
      ['I. Declara EL MUTUANTE:', [`a) Llamarse ${B(L.name)}, ${L.person_type === 'PM' ? 'constituida conforme a las leyes de' : 'de nacionalidad'} ${B(L.country)}, ${lenderId}, con domicilio en ${B(L.address)}.`,
        'b) Que cuenta con la capacidad legal y con los recursos propios y de procedencia lícita necesarios para otorgar el préstamo objeto de este contrato.']],
      ['II. Declara LA MUTUARIA:', [`a) Ser una sociedad constituida conforme a las leyes de los Estados Unidos Mexicanos, con Registro Federal de Contribuyentes ${B(Bo.rfc)} y domicilio en ${B(Bo.address)}.`,
        'b) Que su representante cuenta con facultades suficientes para celebrar el presente contrato, mismas que no le han sido revocadas ni limitadas.',
        'c) Que requiere el préstamo para destinarlo a capital de trabajo y a las actividades propias de su objeto social.']],
      ['III. Declaran ambas partes:', ['Que se reconocen mutuamente la personalidad con la que comparecen y que es su voluntad celebrar el presente contrato.']],
    ],
    clauses: [
      ['PRIMERA. Objeto.', `EL MUTUANTE entrega en mutuo a LA MUTUARIA la cantidad de ${amt}, y LA MUTUARIA se obliga a restituir una cantidad igual, en la misma especie y calidad, más los intereses pactados en este contrato.`],
      ['SEGUNDA. Entrega.', `La cantidad mutuada se entrega el ${fechaLarga(c.disburse_date)} mediante depósito o transferencia a la cuenta bancaria de LA MUTUARIA ${B(acct)}. El comprobante bancario de dicha operación hace las veces del recibo más amplio que en derecho proceda.`],
      ['TERCERA. Plazo y pago.', `El plazo inicia el ${fechaLarga(c.term_start)} y vence el ${fechaLarga(c.maturity_date)}. LA MUTUARIA restituirá el capital ${repay}. LA MUTUARIA podrá realizar pagos anticipados, totales o parciales, sin penalización alguna; los pagos se aplicarán primero a intereses devengados y después a capital.`],
      ['CUARTA. Intereses.', `El capital insoluto causará intereses ordinarios a una tasa fija anual de ${rateTxt}, calculados sobre los días naturales efectivamente transcurridos y con base en un año de 365 días. ${INT_ES[c.interest_schedule] || ''}`],
      ['QUINTA. Lugar y forma de pago.', `Los pagos se realizarán mediante transferencia electrónica a la cuenta de EL MUTUANTE ${B(c.lender_repay_account)} o a la que designe por escrito${c.currency === 'USD' ? ', en dólares de los Estados Unidos de América o en su equivalente en moneda nacional al tipo de cambio publicado por el Banco de México en el Diario Oficial de la Federación el día hábil anterior a la fecha de pago, conforme a la legislación aplicable' : ', en moneda nacional'}.`],
      ['SEXTA. Impuestos.', 'Cada parte será responsable de los impuestos que le correspondan conforme a las disposiciones fiscales aplicables. En su caso, LA MUTUARIA efectuará las retenciones de impuestos que procedan sobre los intereses y entregará al MUTUANTE la constancia correspondiente.'],
      ['SÉPTIMA. Intereses moratorios.', `Las cantidades no pagadas a su vencimiento causarán intereses moratorios a una tasa anual de ${pct(c.default_rate_pct)}%, desde la fecha de vencimiento hasta su pago total, en sustitución de la tasa ordinaria.`],
      ['OCTAVA. Vencimiento anticipado.', 'EL MUTUANTE podrá dar por vencido anticipadamente el plazo si LA MUTUARIA incumple cualquiera de sus obligaciones de pago y no subsana el incumplimiento dentro de los treinta días naturales siguientes a que le sea notificado por escrito.'],
      ['NOVENA. Modificaciones y domicilios.', 'Cualquier modificación a este contrato, incluida la ampliación del plazo, deberá constar por escrito firmado por ambas partes. Para todos los efectos del presente contrato, las partes señalan como sus domicilios los indicados en sus declaraciones.'],
      ['DÉCIMA. Jurisdicción.', `Para la interpretación y cumplimiento del presente contrato, las partes se someten a las leyes de ${B(c.governing_law_es || 'los Estados Unidos Mexicanos')} y a ${B(c.forum_es || `los tribunales competentes de ${c.sign_place || 'Monterrey, Nuevo León'}`)}, renunciando a cualquier otro fuero que pudiera corresponderles por razón de sus domicilios presentes o futuros.`],
    ],
    closing: `Leído que fue el presente contrato y enteradas las partes de su contenido y alcance legal, lo firman por duplicado en ${B(c.sign_place)}, el ${fechaLarga(c.agreement_date)}.`,
    sign: [['EL MUTUANTE', B(L.name), L.person_type === 'PM' ? `Representada por: ${B(L.rep_name)}` : ''], ['LA MUTUARIA', B(Bo.name), `Representada por: ${B(Bo.rep)}`]],
  };
}

function newDoc(c, title) {
  const doc = new PDFDocument({ size: 'LETTER', margins: { top: 54, left: 60, right: 60, bottom: 60 }, bufferPages: true,
    info: { Title: `${title} ${c.contract_no || ''}`.trim(), Author: 'Refatrix ERP', Subject: c.contract_no || '' } });
  const chunks = []; doc.on('data', (b) => chunks.push(b));
  const done = new Promise((res, rej) => { doc.on('end', () => res(Buffer.concat(chunks))); doc.on('error', rej); });
  return { doc, done };
}
function footer(doc, no, F) {
  const range = doc.bufferedPageRange();
  for (let i = 0; i < range.count; i++) {
    doc.switchToPage(range.start + i);
    doc.page.margins.bottom = 0;
    doc.font(F).fontSize(8).fillColor('#888').text(`${no || ''} · ${i + 1} / ${range.count}`, 60, 792 - 40, { width: 612 - 120, align: 'center', lineBreak: false });
  }
}

async function pdfEnKo(c) {
  const s = enKoSections(c);
  const { doc, done } = newDoc(c, 'Loan Agreement');
  doc.registerFont('KR', KR); doc.registerFont('KRB', KRB); doc.registerFont('L', LAT); doc.registerFont('LB', LATB);
  const W = 612 - 120, X = 60;
  const p = (txt, o = {}) => { doc.fontSize(o.size || 9.5).fillColor(o.color || '#111'); mtext(doc, txt, X, doc.y, { width: W, align: o.align || 'justify', lineGap: 1.6 }, !!o.bold); doc.moveDown(o.gap == null ? 0.45 : o.gap); };
  doc.font('L').fontSize(8).fillColor('#666').text(`No. ${c.contract_no || ''}`, X, undefined, { width: W, align: 'right' });
  doc.moveDown(0.6);
  p(`${s.title} / ${s.titleKo}`, { bold: true, size: 14, align: 'center', gap: 0.9 });
  p(s.intro[0]); p(s.intro[1], { gap: 0.7 });
  p('LENDER / 대주', { bold: true, gap: 0.25 }); p(s.lender[0]); p(s.lender[1], { gap: 0.6 });
  p('BORROWER / 차주', { bold: true, gap: 0.25 }); p(s.borrower[0]); p(s.borrower[1], { gap: 0.6 });
  p(s.parties[0]); p(s.parties[1], { gap: 0.6 });
  p('RECITALS / 전문', { bold: true, gap: 0.25 }); p(s.recitals[0]); p(s.recitals[1], { gap: 0.8 });
  for (const a of s.articles) {
    if (doc.y > 792 - 60 - 70) doc.addPage();
    p(a.h, { bold: true, gap: 0.25 }); p(a.en); p(a.ko, { color: '#333', gap: 0.7 });
  }
  if (doc.y > 792 - 60 - 230) doc.addPage();
  p(s.witness[0]); p(s.witness[1], { gap: 1.2 });
  // 서명 표
  const y0 = doc.y, colW = (W - 30) / 2;
  [['LENDER / 대주', s.sign.lender], ['BORROWER / 차주', s.sign.borrower]].forEach(([role, v], i) => {
    const x = X + i * (colW + 30);
    doc.fontSize(10).fillColor('#111'); mtext(doc, role, x, y0, { width: colW }, true);
    doc.fontSize(9.5); mtext(doc, v.company, x, y0 + 16, { width: colW });
    doc.moveTo(x, y0 + 82).lineTo(x + colW, y0 + 82).lineWidth(0.7).strokeColor('#333').stroke();
    doc.fontSize(8.5).fillColor('#555'); mtext(doc, 'Signature / 서명', x, y0 + 86, { width: colW });
    doc.fillColor('#111').fontSize(9.5); mtext(doc, `Name / 성명: ${v.name}`, x, y0 + 102, { width: colW });
    mtext(doc, `Title / 직위: ${v.title}`, x, y0 + 116, { width: colW });
    mtext(doc, `Date / 일자: ${s.sign.date}`, x, y0 + 130, { width: colW });
  });
  // 별첨 — 영수증명서
  doc.addPage();
  p('ANNEX – LOAN RECEIPT AND ACKNOWLEDGMENT', { bold: true, size: 12.5, align: 'center', gap: 0.1 });
  p('별첨 – 대부금 영수증명서', { bold: true, size: 11.5, align: 'center', gap: 1 });
  const table = (title, rows) => {
    p(title, { bold: true, gap: 0.3 });
    for (const [k, v] of rows) {
      const y = doc.y;
      doc.fontSize(9.5).fillColor('#444'); mtext(doc, k, X, y, { width: 200 });
      const h1 = doc.y - y;
      doc.fillColor('#111'); mtext(doc, v || ' ', X + 210, y, { width: W - 210 });
      doc.y = Math.max(doc.y, y + h1) + 4;
      doc.moveTo(X, doc.y - 2).lineTo(X + W, doc.y - 2).lineWidth(0.3).strokeColor('#ccc').stroke();
    }
    doc.moveDown(0.7);
  };
  table('1. Parties / 거래당사자', s.receipt.rows1);
  table('2. Loan Details / 대부내역', s.receipt.rows2);
  p('3. Acknowledgment of Receipt / 영수 확인', { bold: true, gap: 0.3 });
  p(s.receipt.en); p(s.receipt.ko, { color: '#333', gap: 0.8 });
  table('4. Signature / 서명', s.receipt.rows3);
  footer(doc, c.contract_no, 'L');
  doc.end();
  return done;
}

async function pdfEs(c) {
  const p0 = esParagraphs(c);
  const { doc, done } = newDoc(c, p0.title);
  const F = 'Helvetica', FB = 'Helvetica-Bold', W = 612 - 120, X = 60;
  const para = (txt, o = {}) => { doc.font(o.bold ? FB : F).fontSize(o.size || 10).fillColor('#111').text(txt, X, undefined, { width: W, align: o.align || 'justify', lineGap: 2 }); doc.moveDown(o.gap == null ? 0.6 : o.gap); };
  doc.font(F).fontSize(8.5).fillColor('#666').text(`Folio ${c.contract_no || ''}`, X, undefined, { width: W, align: 'right' });
  doc.moveDown(0.8);
  para(p0.title, { bold: true, size: 13, align: 'center', gap: 1 });
  para(p0.intro);
  para('D E C L A R A C I O N E S', { bold: true, align: 'center', gap: 0.5 });
  for (const [h, items] of p0.decl) { para(h, { bold: true, gap: 0.3 }); for (const it of items) para(it, { gap: 0.4 }); doc.moveDown(0.2); }
  para('C L Á U S U L A S', { bold: true, align: 'center', gap: 0.5 });
  for (const [h, t] of p0.clauses) {
    doc.font(FB).fontSize(10).fillColor('#111').text(h + ' ', X, undefined, { width: W, continued: true, align: 'justify', lineGap: 2 });
    doc.font(F).text(t, { width: W, align: 'justify', lineGap: 2 });
    doc.moveDown(0.6);
  }
  para(p0.closing, { gap: 2 });
  if (doc.y > 792 - 60 - 150) doc.addPage();
  const y0 = doc.y + 30, colW = (W - 40) / 2;
  p0.sign.forEach(([role, name, rep], i) => {
    const x = X + i * (colW + 40);
    doc.font(FB).fontSize(10).text(role, x, y0, { width: colW, align: 'center' });
    doc.moveTo(x + 10, y0 + 60).lineTo(x + colW - 10, y0 + 60).lineWidth(0.7).strokeColor('#333').stroke();
    doc.font(F).fontSize(9.5).text(name, x, y0 + 66, { width: colW, align: 'center' });
    if (rep) doc.text(rep, x, doc.y + 1, { width: colW, align: 'center' });
  });
  const y1 = y0 + 130;
  ['TESTIGO', 'TESTIGO'].forEach((role, i) => {
    const x = X + i * (colW + 40);
    doc.moveTo(x + 10, y1 + 40).lineTo(x + colW - 10, y1 + 40).lineWidth(0.7).strokeColor('#333').stroke();
    doc.font(F).fontSize(9).text(`${role} — Nombre y firma`, x, y1 + 46, { width: colW, align: 'center' });
  });
  footer(doc, c.contract_no, F);
  doc.end();
  return done;
}

export async function buildContractPdf(c) { return c.lang === 'es' ? pdfEs(c) : pdfEnKo(c); }
