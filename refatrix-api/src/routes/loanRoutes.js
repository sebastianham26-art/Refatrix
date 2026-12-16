// ===== 차입금 — 계약 발행(= 차입금 계획 · 재무 일정 · 계약서) · 과거 거래 재분류 (디렉터 전용) — 0391 · 2026-12-15 =====
//   GET  /api/loans/overview                 계약 목록(일정 진행) · 계약 없는 차입 · 상대방별 잔액 · 설정 · 상대방
//   POST /api/loans/preview                  양식(①~㉑) → 일정 미리보기 · 빈칸 목록
//   POST /api/loans/issue                    발행: 계약 기록 + 예정 거래(입금·이자·원금) + 계약서 PDF(입금 거래 첨부)
//   GET  /api/loans/contracts/:id            일정 상세(각 행의 거래 상태)
//   GET  /api/loans/contracts/:id/pdf        계약서 내려받기
//   POST /api/loans/contracts/:id/regenerate 상대방·서명자 정보 고친 뒤 PDF 다시 만들기(조건·일정 그대로)
//   POST /api/loans/contracts/:id/cancel     발행 취소(실적 처리된 이자·상환이 없을 때) — 남은 예정 거래 삭제
//   GET  /api/loans/link-candidates          이미 받은 입금 연결 후보
//   GET  /api/loans/reclass-candidates · POST /api/loans/reclass · POST /api/loans/unreclass   과거 기타수입 → 차입 등
//   PUT  /api/loans/settings · PUT /api/loans/parties
import { query, withTx } from '../db.js';
import { authGuard, requireDirector } from '../middleware/authGuard.js';
import { logEvent } from '../audit.js';
import { getRateForDate } from '../fx.js';
import { LOAN_KINDS } from '../txnMove.js';
import { buildContractPdf, buildSchedule, scheduleTotals, simpleInterest, STEP } from '../loanContract.js';

const r2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const clean = (s, n = 200) => { const v = String(s == null ? '' : s).replace(/\s+/g, ' ').trim().slice(0, n); return v || null; };
const validDate = (d) => /^\d{4}-\d{2}-\d{2}$/.test(String(d || '')) && !Number.isNaN(Date.parse(d));
const todayMx = () => new Date().toLocaleString('sv-SE', { timeZone: 'America/Monterrey' }).slice(0, 10);
const LOAN_HINT_RE = /pr[eé]stamo|mutuo|차입|대여|빌려|loan|aportaci[oó]n|capital|kukhan|recimty|mexcor|leean/i;
const MIG = { error: 'migration_required', migration: '0391_loan_contracts' };
const PM_RE = /s\.?\s*(de\s+)?r\.?\s*l|s\.?\s*a\.?(\s*de\s*c\.?\s*v)?\b|\bsapi\b|\bllc\b|\binc\b|co\.?,?\s*ltd|corp|gmbh|주식회사|㈜/i;
const INT_KINDS = Object.keys(STEP);

let ready = null;
async function loanReady() {
  if (ready === true) return true;
  try { ready = !!(await query(`SELECT to_regclass('public.loan_schedule') AS t`)).rows[0].t; } catch (e) { ready = false; }
  return ready;
}
async function loadSettings(q = query) {
  return (await q(`SELECT * FROM loan_settings WHERE id=1`)).rows[0]
    || { borrower_rep: null, borrower_rep_title: 'President', default_rate: 6, default_years: 1, default_interest: 'annual', sign_place: 'Monterrey, Nuevo León, Mexico' };
}
async function loadBorrower(q = query) {
  let c = {};
  try { c = (await q(`SELECT issuer_name, issuer_rfc, issuer_address, issuer_display_name FROM cfdi_settings WHERE id=1`)).rows[0] || {}; } catch (e) { c = {}; }
  return { name: c.issuer_name || c.issuer_display_name || null, rfc: c.issuer_rfc || null, address: c.issuer_address || null };
}
const partyOut = (p) => p && ({ id: Number(p.id), name: p.name, person_type: p.person_type, country: p.country || '', reg_no: p.reg_no || '', rfc: p.rfc || '',
  address: p.address || '', rep_name: p.rep_name || '', rep_title: p.rep_title || '', repay_account: p.repay_account || '', email: p.email || '' });

async function upsertParty(q, b, uid) {
  const name = clean(b.name, 120); if (!name) return null;
  const old = (await q(`SELECT * FROM loan_parties WHERE lower(name)=lower($1)`, [name])).rows[0] || {};
  const v = (k, n = 200) => (k in b ? clean(b[k], n) : (old[k] || null));
  const pt = b.person_type === 'PF' || b.person_type === 'PM' ? b.person_type : (old.person_type || (PM_RE.test(name) ? 'PM' : 'PF'));
  const r = await q(
    `INSERT INTO loan_parties (name, person_type, country, reg_no, rfc, address, rep_name, rep_title, repay_account, email, updated_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
     ON CONFLICT ((lower(name))) DO UPDATE SET person_type=EXCLUDED.person_type, country=EXCLUDED.country, reg_no=EXCLUDED.reg_no, rfc=EXCLUDED.rfc,
       address=EXCLUDED.address, rep_name=EXCLUDED.rep_name, rep_title=EXCLUDED.rep_title, repay_account=EXCLUDED.repay_account, email=EXCLUDED.email,
       updated_by=EXCLUDED.updated_by, updated_at=now()
     RETURNING *`,
    [name, pt, v('country', 80), v('reg_no', 60), (v('rfc', 20) || '').toUpperCase() || null, v('address', 300), v('rep_name', 120), v('rep_title', 80),
      v('repay_account', 300), v('email', 120), uid]);
  return r.rows[0];
}

// 양식 → 계약 조건(검증). 반환 { c } 또는 { error }
function normalize(b, acc) {
  const L = b.lender || {};
  if (!clean(L.name)) return { error: 'lender_required' };
  if (!acc) return { error: 'account_required' };
  const amount = r2(b.amount);
  if (!(amount > 0)) return { error: 'bad_amount' };
  const rate = Number(b.rate_pct);
  if (!(rate >= 0 && rate <= 100) || b.rate_pct === '' || b.rate_pct == null) return { error: 'bad_rate' };
  for (const k of ['disburse_date', 'term_start', 'maturity_date']) if (!validDate(b[k])) return { error: 'bad_date', field: k };
  if (!(b.maturity_date > b.disburse_date)) return { error: 'maturity_before_disburse' };
  if (b.term_start > b.maturity_date) return { error: 'bad_term' };
  const interest = INT_KINDS.includes(b.interest_schedule) ? b.interest_schedule : 'annual';
  const dr = b.default_rate_pct === '' || b.default_rate_pct == null ? null : Number(b.default_rate_pct);
  if (dr != null && !(dr >= 0 && dr <= 100)) return { error: 'bad_default_rate' };
  const c = {
    lang: b.lang === 'es' ? 'es' : 'en_ko', amount, currency: acc.currency || 'MXN', rate_pct: rate,
    agreement_date: validDate(b.agreement_date) ? b.agreement_date : b.term_start, disburse_date: b.disburse_date, term_start: b.term_start,
    maturity_date: b.maturity_date, interest_schedule: interest, repayment: b.repayment === 'installments' ? 'installments' : 'bullet',
    default_rate_pct: dr, governing_law_en: clean(b.governing_law_en), governing_law_ko: clean(b.governing_law_ko), forum_en: clean(b.forum_en, 300),
    forum_ko: clean(b.forum_ko, 300), sign_place: clean(b.sign_place, 120), lender_repay_account: clean(b.lender_repay_account ?? L.repay_account, 300),
    borrower_account_text: clean(b.borrower_account_text, 300), account_id: Number(acc.id), account_name: acc.name,
  };
  return { c };
}
function missingOf(c, L, Bo) {
  const m = [];
  const chk = (v, label) => { if (v == null || String(v).trim() === '') m.push(label); };
  chk(L.country, '③ 대주 설립국/국적'); chk(L.reg_no || L.rfc, '③ 대주 등록번호'); chk(L.address, '④ 대주 주소');
  if (L.person_type !== 'PF') { chk(L.rep_name, '⑤ 대주 대표자'); chk(L.rep_title, '⑤ 대주 대표자 직위'); }
  chk(Bo.name, '⑥ 차주 상호(CFDI 설정)'); chk(Bo.rfc, '⑦ 차주 RFC(CFDI 설정)'); chk(Bo.address, '⑧ 차주 주소(CFDI 설정)');
  chk(Bo.rep, '⑨ 차주 대표자'); chk(c.borrower_account_text || c.account_name, '⑫ 수령 계좌');
  chk(c.default_rate_pct, '⑰ 연체이자율');
  if (c.lang === 'en_ko') { chk(c.governing_law_en, '⑱ 준거법'); chk(c.forum_en, '⑲ 분쟁 해결 기관'); }
  chk(c.sign_place, '⑳ 서명 장소'); chk(c.lender_repay_account, '㉑ 대주 상환 계좌');
  return m;
}
async function loadAcc(q, id) {
  if (!Number.isInteger(Number(id))) return null;
  return (await q(`SELECT id, name, currency FROM accounts WHERE id=$1 AND deleted_at IS NULL`, [Number(id)])).rows[0] || null;
}
function pdfData(row, party, Bo, nPayments) {
  const pad = (n) => String(n).padStart(2, '0');
  const d = (v) => (v instanceof Date ? `${v.getFullYear()}-${pad(v.getMonth() + 1)}-${pad(v.getDate())}` : (v ? String(v).slice(0, 10) : null));   // pg DATE = 현지 자정 Date
  return { contract_no: row.contract_no, lang: row.lang, amount: Number(row.amount), currency: row.currency, rate_pct: Number(row.rate_pct),
    agreement_date: d(row.agreement_date), disburse_date: d(row.disburse_date), term_start: d(row.term_start), maturity_date: d(row.maturity_date),
    interest_schedule: row.interest_schedule, repayment: row.repayment, default_rate_pct: row.default_rate_pct == null ? null : Number(row.default_rate_pct),
    governing_law_en: row.governing_law_en, governing_law_ko: row.governing_law_ko, forum_en: row.forum_en, forum_ko: row.forum_ko,
    sign_place: row.sign_place, lender_repay_account: row.lender_repay_account, borrower_account_text: row.borrower_account_text,
    account_name: row.account_name, lender: partyOut(party) || {}, borrower: Bo, n_payments: nPayments };
}
async function attachPdf(q, contractId, txnId, pdf, no, uid, prevFileId) {
  if (prevFileId) await q(`DELETE FROM transaction_files WHERE id=$1`, [prevFileId]);
  const f = await q(`INSERT INTO transaction_files (transaction_id, file_name, mime_type, file_data, file_size, uploaded_by)
                     VALUES ($1,$2,'application/pdf',$3,$4,$5) RETURNING id`,
    [txnId, `Contrato_mutuo_${no}.pdf`, 'data:application/pdf;base64,' + pdf.toString('base64'), pdf.length, uid]);
  const fid = Number(f.rows[0].id);
  await q(`UPDATE loan_contracts SET file_id=$2, updated_at=now() WHERE id=$1`, [contractId, fid]);
  return fid;
}
const PLAN_INS = `INSERT INTO transactions
  (account_id, txn_date, direction, amount, currency, fx_rate, amount_mxn, category_code, status, kind, approved, owner_id, created_by,
   memo, plan_amount, plan_date, move_type, move_meta, report_excluded)
  VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'plan','general',true,$9,$9,$10,$4,$2,$11,$12,$13) RETURNING id`;

export default async function loanRoutes(app) {
  const guard = { preHandler: [authGuard, requireDirector] };
  const gate = async (reply) => { if (!(await loanReady())) { reply.code(503).send(MIG); return false; } return true; };

  // ---- 개요 ----
  app.get('/api/loans/overview', guard, async (req, reply) => {
    if (!(await gate(reply))) return;
    const today = todayMx();
    const contracts = (await query(
      `SELECT c.id, c.contract_no, c.lang, c.status, c.amount, c.currency, c.rate_pct, c.interest_schedule, c.repayment, c.txn_id, c.file_id,
              to_char(c.disburse_date,'YYYY-MM-DD') AS disburse_date, to_char(c.maturity_date,'YYYY-MM-DD') AS maturity_date,
              to_char(c.agreement_date,'YYYY-MM-DD') AS agreement_date, p.name AS lender, a.name AS account_name,
              (SELECT count(*) FROM loan_schedule s WHERE s.contract_id=c.id AND s.kind<>'disburse') AS n_pay,
              (SELECT count(*) FROM loan_schedule s JOIN transactions t ON t.id=s.txn_id WHERE s.contract_id=c.id AND s.kind<>'disburse' AND t.status='actual' AND t.deleted_at IS NULL) AS n_done,
              (SELECT t.status FROM transactions t WHERE t.id=c.txn_id AND t.deleted_at IS NULL) AS disb_status,
              (SELECT json_build_object('date', to_char(s.due_date,'YYYY-MM-DD'), 'kind', s.kind, 'amount', s.amount) FROM loan_schedule s
                 JOIN transactions t ON t.id=s.txn_id WHERE s.contract_id=c.id AND t.status='plan' AND t.deleted_at IS NULL ORDER BY s.due_date, s.seq LIMIT 1) AS next_due,
              (SELECT COALESCE(SUM(s.amount),0) FROM loan_schedule s WHERE s.contract_id=c.id AND s.kind='interest') AS interest_total
         FROM loan_contracts c LEFT JOIN loan_parties p ON p.id=c.party_id LEFT JOIN accounts a ON a.id=c.account_id
        ORDER BY (c.status='issued') DESC, c.disburse_date DESC, c.id DESC`)).rows.map((r) => ({
      id: Number(r.id), contract_no: r.contract_no, lang: r.lang, status: r.status, amount: Number(r.amount), currency: r.currency, rate_pct: Number(r.rate_pct),
      interest_schedule: r.interest_schedule, repayment: r.repayment, txn_id: r.txn_id == null ? null : Number(r.txn_id), has_pdf: r.file_id != null,
      disburse_date: r.disburse_date, maturity_date: r.maturity_date, agreement_date: r.agreement_date, lender: r.lender, account_name: r.account_name,
      n_pay: Number(r.n_pay), n_done: Number(r.n_done), disb_status: r.disb_status || null, next_due: r.next_due || null, interest_total: r2(r.interest_total),
      interest_to_date: r.status === 'issued' && r.disb_status === 'actual' ? simpleInterest(r.amount, r.rate_pct, r.disburse_date, today) : 0 }));
    const rows = (await query(
      `SELECT t.id, to_char(t.txn_date,'YYYY-MM-DD') AS txn_date, t.direction, t.amount, t.currency, t.amount_mxn, t.move_meta, t.account_id, a.name AS account_name,
              EXISTS (SELECT 1 FROM loan_contracts c WHERE c.txn_id=t.id AND c.status='issued') AS has_contract
         FROM transactions t LEFT JOIN accounts a ON a.id=t.account_id
        WHERE t.deleted_at IS NULL AND t.status='actual' AND t.move_type='loan'
        ORDER BY t.txn_date DESC, t.id DESC`)).rows;
    const loans = rows.map((r) => { const m = r.move_meta || {};
      return { id: Number(r.id), txn_date: r.txn_date, direction: r.direction, amount: r2(r.amount), currency: r.currency, account_id: Number(r.account_id),
        account_name: r.account_name, loan_kind: m.loan_kind || null, counterparty: m.counterparty || '', reclass: m.reclass === true, has_contract: r.has_contract === true }; });
    const bal = new Map();
    for (const l of loans) {
      const key = `${l.counterparty}|${l.currency}`;
      const o = bal.get(key) || { counterparty: l.counterparty, currency: l.currency, borrowed: 0, repaid: 0, lent: 0, collected: 0, capital: 0 };
      const f = { borrow: 'borrowed', repay: 'repaid', lend: 'lent', collect: 'collected', capital: 'capital' }[l.loan_kind];
      if (f) o[f] = r2(o[f] + l.amount);
      bal.set(key, o);
    }
    const balances = [...bal.values()].map((o) => ({ ...o, owed: r2(o.borrowed - o.repaid), receivable: r2(o.lent - o.collected) }))
      .sort((a, b) => a.counterparty.localeCompare(b.counterparty));
    const parties = (await query(`SELECT * FROM loan_parties ORDER BY lower(name)`)).rows.map(partyOut);
    const s = await loadSettings();
    return { today, contracts, borrows_without_contract: loans.filter((l) => l.loan_kind === 'borrow' && !l.has_contract), loans, balances, parties,
      borrower: await loadBorrower(),
      settings: { borrower_rep: s.borrower_rep || '', borrower_rep_title: s.borrower_rep_title, default_rate: Number(s.default_rate),
        default_years: Number(s.default_years), default_interest: s.default_interest, sign_place: s.sign_place } };
  });

  // ---- 미리보기 ----
  app.post('/api/loans/preview', guard, async (req, reply) => {
    if (!(await gate(reply))) return;
    const b = req.body || {};
    const acc = await loadAcc(query, b.account_id);
    const n = normalize(b, acc);
    if (n.error) return reply.code(400).send(n);
    const s = await loadSettings();
    const Bo = { ...(await loadBorrower()), rep: clean(b.borrower_rep) || s.borrower_rep, rep_title: clean(b.borrower_rep_title) || s.borrower_rep_title };
    const L = { ...(b.lender || {}), person_type: b.lender && b.lender.person_type ? b.lender.person_type : (PM_RE.test(b.lender.name) ? 'PM' : 'PF') };
    const schedule = buildSchedule(n.c);
    return { schedule, totals: scheduleTotals(schedule), currency: n.c.currency, missing: missingOf(n.c, L, Bo) };
  });

  // ---- 발행 ----
  app.post('/api/loans/issue', guard, async (req, reply) => {
    if (!(await gate(reply))) return;
    const b = req.body || {};
    const uid = req.ctx.perm.userId;
    const acc = await loadAcc(query, b.account_id);
    const n = normalize(b, acc);
    if (n.error) return reply.code(400).send(n);
    const c = n.c;
    const schedule = buildSchedule(c);
    if (schedule.length > 400) return reply.code(400).send({ error: 'schedule_too_long', rows: schedule.length });
    const fx = c.currency === 'USD' ? (Number(b.fx_rate) > 0 ? Number(b.fx_rate) : await getRateForDate(todayMx())) : 1;
    const fail = (code, body) => { throw Object.assign(new Error(body.error), { http: code, body }); };
    let res;
    try { res = await withTx(async (cx) => {
      const q = (sql, a) => cx.query(sql, a);
      if (clean(b.borrower_rep) || clean(b.borrower_rep_title)) {
        await q(`UPDATE loan_settings SET borrower_rep=COALESCE($1,borrower_rep), borrower_rep_title=COALESCE($2,borrower_rep_title), updated_by=$3, updated_at=now() WHERE id=1`,
          [clean(b.borrower_rep, 120), clean(b.borrower_rep_title, 80), uid]);
      }
      const party = await upsertParty(q, { ...(b.lender || {}), ...(c.lender_repay_account ? { repay_account: c.lender_repay_account } : {}) }, uid);
      const s = await loadSettings(q);
      const Bo = { ...(await loadBorrower(q)), rep: s.borrower_rep, rep_title: s.borrower_rep_title };
      const cp = party.name;
      // 번호
      await q(`SELECT pg_advisory_xact_lock(391001)`);
      const y = c.agreement_date.slice(0, 4);
      const no = `MUT-${y}-${String(Number((await q(`SELECT count(*) AS n FROM loan_contracts WHERE contract_no LIKE $1`, [`MUT-${y}-%`])).rows[0].n) + 1).padStart(3, '0')}`;
      // 입금 거래: 이미 받은 거래 연결 또는 예정 등록
      let disbTxn = null, linked = false;
      if (b.link_txn_id) {
        const t = (await q(`SELECT * FROM transactions WHERE id=$1 AND deleted_at IS NULL FOR UPDATE`, [Number(b.link_txn_id)])).rows[0];
        if (!t) fail(404, { error: 'link_not_found' });
        if (t.direction !== 'in' || Number(t.account_id) !== c.account_id) fail(409, { error: 'link_mismatch' });
        if ((await q(`SELECT 1 FROM loan_contracts WHERE txn_id=$1 AND status='issued'`, [t.id])).rows.length) fail(409, { error: 'link_has_contract' });
        const m = t.move_meta || {};
        if (t.move_type === 'loan' && m.loan_kind === 'borrow') {
          await q(`UPDATE transactions SET move_meta=$2, updated_by=$3, updated_at=now() WHERE id=$1`, [t.id, JSON.stringify({ ...m, counterparty: cp, contract_no: no }), uid]);
        } else if (t.move_type === 'general' && !t.move_group_id && !t.sales_invoice_id && t.kind === 'general' && !t.change_status) {
          if ((await q(`SELECT 1 FROM approval_payments WHERE txn_id=$1`, [t.id])).rows.length) fail(409, { error: 'approval_linked' });
          const meta = { loan_kind: 'borrow', counterparty: cp, reclass: true, contract_no: no, prev_category: t.category_code || null, prev_report_excluded: !!t.report_excluded };
          await q(`UPDATE transactions SET move_type='loan', category_code='2010', move_meta=$2, report_excluded=true, updated_by=$3, updated_at=now() WHERE id=$1`,
            [t.id, JSON.stringify(meta), uid]);
        } else fail(409, { error: 'link_not_linkable' });
        disbTxn = Number(t.id); linked = true;
      }
      const memoBase = `[${no}] ${cp}`;
      const ins = async (row) => {
        const isInt = row.kind === 'interest';
        const dir = row.kind === 'disburse' ? 'in' : 'out';
        const meta = isInt ? { contract_no: no } : { loan_kind: row.kind === 'disburse' ? 'borrow' : 'repay', counterparty: cp, contract_no: no };
        const label = row.kind === 'disburse' ? '차입금 입금' : (isInt ? '차입 이자' : '차입 원금 상환');
        const r = await q(PLAN_INS, [c.account_id, row.due_date, dir, row.amount, c.currency, fx, r2(row.amount * fx), isInt ? '7010' : '2010', uid,
          `${memoBase} · ${label}`, isInt ? 'general' : 'loan', JSON.stringify(meta), !isInt]);
        return Number(r.rows[0].id);
      };
      if (!disbTxn) disbTxn = await ins(schedule[0]);
      const ct = (await q(
        `INSERT INTO loan_contracts (contract_no, lang, party_id, txn_id, account_id, borrower_account_text, amount, currency, rate_pct, agreement_date, disburse_date,
            term_start, maturity_date, interest_schedule, repayment, default_rate_pct, governing_law_en, governing_law_ko, forum_en, forum_ko, sign_place,
            lender_repay_account, snapshot, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24) RETURNING *`,
        [no, c.lang, party.id, disbTxn, c.account_id, c.borrower_account_text, c.amount, c.currency, c.rate_pct, c.agreement_date, c.disburse_date,
          c.term_start, c.maturity_date, c.interest_schedule, c.repayment, c.default_rate_pct, c.governing_law_en, c.governing_law_ko, c.forum_en, c.forum_ko,
          c.sign_place, c.lender_repay_account, JSON.stringify({ lender: partyOut(party), borrower: Bo }), uid])).rows[0];
      for (const row of schedule) {
        const txnId = row.kind === 'disburse' ? disbTxn : await ins(row);
        await q(`INSERT INTO loan_schedule (contract_id, seq, kind, due_date, amount, txn_id) VALUES ($1,$2,$3,$4,$5,$6)`, [ct.id, row.seq, row.kind, row.due_date, row.amount, txnId]);
      }
      const nPay = schedule.filter((r) => r.kind === 'principal').length;
      const pdf = await buildContractPdf(pdfData({ ...ct, account_name: c.account_name }, party, Bo, nPay));
      await attachPdf(q, ct.id, disbTxn, pdf, no, uid, null);
      return { ok: true, id: Number(ct.id), contract_no: no, txn_id: disbTxn, linked, rows: schedule.length, missing: missingOf(c, partyOut(party), Bo), totals: scheduleTotals(schedule) };
    }); } catch (e) { if (e.http) return reply.code(e.http).send(e.body); throw e; }
    await logEvent({ userId: uid, action: 'create', target: `loan_contract:${res.contract_no}`, detail: { txn_id: res.txn_id, linked: res.linked, rows: res.rows } });
    return res;
  });

  app.get('/api/loans/contracts/:id', guard, async (req, reply) => {
    if (!(await gate(reply))) return;
    const id = Number(req.params.id);
    const c = Number.isInteger(id) ? (await query(`SELECT c.*, p.name AS lender, a.name AS account_name FROM loan_contracts c LEFT JOIN loan_parties p ON p.id=c.party_id LEFT JOIN accounts a ON a.id=c.account_id WHERE c.id=$1`, [id])).rows[0] : null;
    if (!c) return reply.code(404).send({ error: 'not_found' });
    const sch = (await query(
      `SELECT s.seq, s.kind, to_char(s.due_date,'YYYY-MM-DD') AS due_date, s.amount, s.txn_id, t.status, t.deleted_at IS NOT NULL AS deleted,
              to_char(t.txn_date,'YYYY-MM-DD') AS txn_date, t.amount AS txn_amount
         FROM loan_schedule s LEFT JOIN transactions t ON t.id=s.txn_id WHERE s.contract_id=$1 ORDER BY s.due_date, s.seq`, [id])).rows
      .map((r) => ({ seq: r.seq, kind: r.kind, due_date: r.due_date, amount: Number(r.amount), txn_id: r.txn_id == null ? null : Number(r.txn_id),
        state: r.deleted ? 'deleted' : (r.status || 'missing'), txn_date: r.txn_date, txn_amount: r.txn_amount == null ? null : Number(r.txn_amount) }));
    return { contract: { id: Number(c.id), contract_no: c.contract_no, status: c.status, lender: c.lender, account_name: c.account_name, amount: Number(c.amount), currency: c.currency }, schedule: sch };
  });

  app.get('/api/loans/contracts/:id/pdf', guard, async (req, reply) => {
    if (!(await gate(reply))) return;
    const id = Number(req.params.id);
    const r = Number.isInteger(id) ? (await query(`SELECT c.contract_no, f.file_data FROM loan_contracts c JOIN transaction_files f ON f.id=c.file_id WHERE c.id=$1`, [id])).rows[0] : null;
    if (!r) return reply.code(404).send({ error: 'no_contract' });
    reply.header('Content-Type', 'application/pdf');
    reply.header('Content-Disposition', `attachment; filename="Contrato_mutuo_${r.contract_no}.pdf"`);
    reply.header('Cache-Control', 'no-store');
    return reply.send(Buffer.from(String(r.file_data).replace(/^data:[^,]*,/, ''), 'base64'));
  });

  app.post('/api/loans/contracts/:id/regenerate', guard, async (req, reply) => {
    if (!(await gate(reply))) return;
    const id = Number(req.params.id); const uid = req.ctx.perm.userId;
    const c = Number.isInteger(id) ? (await query(`SELECT c.*, a.name AS account_name FROM loan_contracts c LEFT JOIN accounts a ON a.id=c.account_id WHERE c.id=$1`, [id])).rows[0] : null;
    if (!c) return reply.code(404).send({ error: 'not_found' });
    if (c.status !== 'issued' || !c.txn_id) return reply.code(409).send({ error: 'not_issued' });
    const party = (await query(`SELECT * FROM loan_parties WHERE id=$1`, [c.party_id])).rows[0];
    const s = await loadSettings();
    const Bo = { ...(await loadBorrower()), rep: s.borrower_rep, rep_title: s.borrower_rep_title };
    const nPay = Number((await query(`SELECT count(*) AS n FROM loan_schedule WHERE contract_id=$1 AND kind='principal'`, [id])).rows[0].n);
    const data = pdfData(c, party, Bo, nPay);
    const pdf = await buildContractPdf(data);
    await withTx(async (cx) => attachPdf((sql, a) => cx.query(sql, a), id, Number(c.txn_id), pdf, c.contract_no, uid, c.file_id));
    await query(`UPDATE loan_contracts SET snapshot=$2 WHERE id=$1`, [id, JSON.stringify({ lender: partyOut(party), borrower: Bo })]);
    await logEvent({ userId: uid, action: 'update', target: `loan_contract:${c.contract_no}`, detail: { regenerate: true } });
    return { ok: true, contract_no: c.contract_no, missing: missingOf(data, data.lender, Bo) };
  });

  app.post('/api/loans/contracts/:id/cancel', guard, async (req, reply) => {
    if (!(await gate(reply))) return;
    const id = Number(req.params.id); const uid = req.ctx.perm.userId;
    const res = await withTx(async (cx) => {
      const q = (sql, a) => cx.query(sql, a);
      const c = (await q(`SELECT * FROM loan_contracts WHERE id=$1 FOR UPDATE`, [id])).rows[0];
      if (!c) return { code: 404, error: 'not_found' };
      if (c.status !== 'issued') return { code: 409, error: 'not_issued' };
      const rows = (await q(`SELECT s.kind, s.txn_id, t.status, t.deleted_at FROM loan_schedule s LEFT JOIN transactions t ON t.id=s.txn_id WHERE s.contract_id=$1`, [id])).rows;
      const done = rows.filter((r) => r.kind !== 'disburse' && r.status === 'actual' && !r.deleted_at);
      if (done.length) return { code: 409, error: 'has_actual', n: done.length };
      const planIds = rows.filter((r) => r.status === 'plan' && !r.deleted_at).map((r) => Number(r.txn_id));
      if (planIds.length) await q(`UPDATE transactions SET deleted_at=now(), updated_by=$2 WHERE id = ANY($1::bigint[]) AND status='plan' AND deleted_at IS NULL`, [planIds, uid]);
      if (c.file_id) await q(`DELETE FROM transaction_files WHERE id=$1`, [c.file_id]);
      await q(`UPDATE loan_contracts SET status='cancelled', file_id=NULL, cancelled_at=now(), cancelled_by=$2, updated_at=now() WHERE id=$1`, [id, uid]);
      return { ok: true, contract_no: c.contract_no, deleted_plans: planIds.length };
    });
    if (res.error) return reply.code(res.code).send(res);
    await logEvent({ userId: uid, action: 'delete', target: `loan_contract:${res.contract_no}`, detail: { cancel: true, deleted_plans: res.deleted_plans } });
    return res;
  });

  app.get('/api/loans/link-candidates', guard, async (req, reply) => {
    if (!(await gate(reply))) return;
    const qs = req.query || {};
    const accId = Number(qs.account_id);
    if (!Number.isInteger(accId)) return { items: [] };
    const d = validDate(qs.date) ? qs.date : todayMx();
    const amt = Number(qs.amount) || 0;
    const r = (await query(
      `SELECT t.id, to_char(t.txn_date,'YYYY-MM-DD') AS txn_date, t.amount, t.currency, t.status, t.category_code, cat.name AS category_name, t.memo, t.move_type, t.move_meta
         FROM transactions t LEFT JOIN categories cat ON cat.code=t.category_code
        WHERE t.deleted_at IS NULL AND t.direction='in' AND t.account_id=$1 AND t.txn_date BETWEEN ($2::date - 60) AND ($2::date + 60)
          AND t.sales_invoice_id IS NULL AND t.move_group_id IS NULL
          AND ((t.move_type='general' AND t.kind='general') OR (t.move_type='loan' AND t.move_meta->>'loan_kind'='borrow'))
          AND NOT EXISTS (SELECT 1 FROM loan_contracts c WHERE c.txn_id=t.id AND c.status='issued')
        ORDER BY abs(t.amount - $3), abs(t.txn_date - $2::date) LIMIT 15`, [accId, d, amt])).rows;
    return { items: r.map((t) => ({ id: Number(t.id), txn_date: t.txn_date, amount: r2(t.amount), currency: t.currency, status: t.status,
      category: t.move_type === 'loan' ? '2010 차입금' : `${t.category_code || ''} ${t.category_name || '(계정 없음)'}`.trim(), memo: t.memo || '',
      exact: Math.abs(Number(t.amount) - amt) < 0.005 })) };
  });

  // ---- 설정 · 상대방 ----
  app.put('/api/loans/settings', guard, async (req, reply) => {
    if (!(await gate(reply))) return;
    const b = req.body || {};
    const rate = Number(b.default_rate), yrs = Number(b.default_years);
    if (b.default_rate != null && !(rate >= 0 && rate <= 100)) return reply.code(400).send({ error: 'bad_rate' });
    if (b.default_years != null && !(Number.isInteger(yrs) && yrs >= 1 && yrs <= 30)) return reply.code(400).send({ error: 'bad_years' });
    await query(
      `UPDATE loan_settings SET borrower_rep=COALESCE($1,borrower_rep), borrower_rep_title=COALESCE($2,borrower_rep_title), default_rate=COALESCE($3,default_rate),
              default_years=COALESCE($4,default_years), default_interest=COALESCE($5,default_interest), sign_place=COALESCE($6,sign_place), updated_by=$7, updated_at=now() WHERE id=1`,
      [clean(b.borrower_rep, 120), clean(b.borrower_rep_title, 80), b.default_rate == null ? null : rate, b.default_years == null ? null : yrs,
        INT_KINDS.includes(b.default_interest) ? b.default_interest : null, clean(b.sign_place, 120), req.ctx.perm.userId]);
    await logEvent({ userId: req.ctx.perm.userId, action: 'update', target: 'loan_settings', detail: {} });
    return { ok: true };
  });
  app.put('/api/loans/parties', guard, async (req, reply) => {
    if (!(await gate(reply))) return;
    const p = await upsertParty(query, req.body || {}, req.ctx.perm.userId);
    if (!p) return reply.code(400).send({ error: 'name_required' });
    return { ok: true, party: partyOut(p) };
  });

  // ---- 과거 거래 재분류 ----
  app.get('/api/loans/reclass-candidates', guard, async (req, reply) => {
    if (!(await gate(reply))) return;
    const from = validDate((req.query || {}).from) ? req.query.from : '2000-01-01';
    const r = (await query(
      `SELECT t.id, to_char(t.txn_date,'YYYY-MM-DD') AS txn_date, t.direction, t.amount, t.currency, t.amount_mxn, t.category_code, t.account_id,
              cat.name AS category_name, t.memo, a.name AS account_name, c.name AS customer_name
         FROM transactions t
         LEFT JOIN accounts a ON a.id=t.account_id
         LEFT JOIN categories cat ON cat.code=t.category_code
         LEFT JOIN customers c ON c.id=t.customer_id
        WHERE t.deleted_at IS NULL AND t.status='actual' AND t.kind='general' AND t.move_type='general' AND t.move_group_id IS NULL
          AND t.sales_invoice_id IS NULL AND t.txn_date >= $1
          AND NOT EXISTS (SELECT 1 FROM approval_payments p WHERE p.txn_id=t.id)
          AND ( (t.direction='in'  AND (t.category_code IN ('4020','2010','3010','1310') OR t.category_code IS NULL))
             OR (t.direction='out' AND t.category_code IN ('2010','1310','7010')) )
        ORDER BY t.txn_date DESC, t.id DESC LIMIT 400`, [from])).rows;
    const items = r.map((t) => {
      const hint = LOAN_HINT_RE.test(`${t.memo || ''} ${t.customer_name || ''}`);
      const c = String(t.category_code || '');
      const suggest = t.direction === 'in' ? (c === '3010' ? 'capital' : (c === '1310' ? 'collect' : 'borrow')) : (c === '1310' ? 'lend' : 'repay');
      const cp = (String(t.memo || '').match(/kukhan\s*jang|recimty[^·,;]*|mexcor[^·,;]*|leean[^·,;]*/i) || [])[0] || t.customer_name || '';
      return { id: Number(t.id), txn_date: t.txn_date, direction: t.direction, amount: r2(t.amount), currency: t.currency, amount_mxn: r2(t.amount_mxn),
        account_id: Number(t.account_id), category_code: t.category_code, category_name: t.category_name, memo: t.memo || '', account_name: t.account_name,
        suggest, counterparty_guess: cp.trim(), likely: hint || ['2010', '3010', '1310'].includes(c) };
    }).sort((a, b) => (b.likely - a.likely) || (a.txn_date < b.txn_date ? 1 : -1));
    return { from, items };
  });

  app.post('/api/loans/reclass', guard, async (req, reply) => {
    if (!(await gate(reply))) return;
    const b = req.body || {};
    const id = Number(b.txn_id); const k = LOAN_KINDS[b.loan_kind];
    if (!Number.isInteger(id)) return reply.code(400).send({ error: 'bad_id' });
    if (!k) return reply.code(400).send({ error: 'bad_loan_kind' });
    const cp = clean(b.counterparty, 80);
    if (!cp) return reply.code(400).send({ error: 'counterparty_required' });
    const res = await withTx(async (c) => {
      const t = (await c.query(`SELECT * FROM transactions WHERE id=$1 AND deleted_at IS NULL FOR UPDATE`, [id])).rows[0];
      if (!t) return { code: 404, error: 'not_found' };
      if (t.status !== 'actual' || t.kind !== 'general' || t.move_type !== 'general' || t.move_group_id || t.sales_invoice_id) return { code: 409, error: 'not_reclassable' };
      if (t.change_status) return { code: 409, error: 'change_in_progress' };
      if (t.direction !== k.dir) return { code: 409, error: 'direction_mismatch', need: k.dir };
      if ((await c.query(`SELECT 1 FROM approval_payments WHERE txn_id=$1`, [id])).rows.length) return { code: 409, error: 'approval_linked' };
      const meta = { ...(t.move_meta || {}), loan_kind: b.loan_kind, counterparty: cp, reclass: true,
        prev_category: t.category_code || null, prev_report_excluded: !!t.report_excluded };
      await c.query(`UPDATE transactions SET move_type='loan', category_code=$2, move_meta=$3, report_excluded=true, updated_by=$4, updated_at=now() WHERE id=$1`,
        [id, k.cat, JSON.stringify(meta), req.ctx.perm.userId]);
      return { ok: true, id, category_code: k.cat, prev_category: meta.prev_category };
    });
    if (res.error) return reply.code(res.code).send(res);
    await logEvent({ userId: req.ctx.perm.userId, action: 'update', target: `transaction:${id}`, detail: { loan_reclass: b.loan_kind, counterparty: cp, prev: res.prev_category } });
    return res;
  });

  app.post('/api/loans/unreclass', guard, async (req, reply) => {
    if (!(await gate(reply))) return;
    const id = Number((req.body || {}).txn_id);
    if (!Number.isInteger(id)) return reply.code(400).send({ error: 'bad_id' });
    const res = await withTx(async (c) => {
      const t = (await c.query(`SELECT * FROM transactions WHERE id=$1 AND deleted_at IS NULL FOR UPDATE`, [id])).rows[0];
      if (!t) return { code: 404, error: 'not_found' };
      const m = t.move_meta || {};
      if (t.move_type !== 'loan' || m.reclass !== true) return { code: 409, error: 'not_reclassed' };
      if ((await c.query(`SELECT 1 FROM loan_contracts WHERE txn_id=$1 AND status='issued'`, [id])).rows.length) return { code: 409, error: 'has_contract' };
      await c.query(`UPDATE transactions SET move_type='general', category_code=$2, move_meta=NULL, report_excluded=$3, updated_by=$4, updated_at=now() WHERE id=$1`,
        [id, m.prev_category || null, m.prev_report_excluded === true, req.ctx.perm.userId]);
      return { ok: true, id, category_code: m.prev_category || null };
    });
    if (res.error) return reply.code(res.code).send(res);
    await logEvent({ userId: req.ctx.perm.userId, action: 'update', target: `transaction:${id}`, detail: { loan_unreclass: true } });
    return res;
  });
}

