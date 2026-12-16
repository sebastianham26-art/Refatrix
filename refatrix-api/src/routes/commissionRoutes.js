import { query, withTx } from '../db.js';
import { authGuard, requirePage, requirePageEdit, requireDirector } from '../middleware/authGuard.js';
import { round2 } from '../permissions.js';
import { logEvent } from '../audit.js';
// 완납 판정 공통 허용치(잔액 0.5 페소 미만 = 완납) — 수금/정산·고객 화면과 같은 기준 (2026-10-05)
import { AR_PAID_EPS } from '../ar.js';
// 성과급(Bono) — 목표 달성률 기반. 커미션과 분리된 축(0190).
import { registerBonusRoutes, snapshotBonusForMonth, payableBonus, markBonusPaid } from './commissionBonus.js';
// 0287 커미션 지급승인 전자결재 문서 — 자동 기안 · 서명된 수령증으로 지급·문서 마감
import {
  COMMISSION_CATEGORY, buildSnapshot, compareSnapshot, docTitle, bodyNodes, docPhase, canCreateAgain,
  commissionApprovalReady, resolveCurrentDoc, linkForDoc, normLink, ymLabel,
} from '../commissionApproval.js';
import { createApprovalDraft, executeWithReceipt, Stop as ApprovalStop } from './approvalRoutes.js';
import { decodeApprovalFile } from '../approval.js';
import { syncApprovalDoc } from '../approvalFinance.js';   // 0287c 생성 즉시 미래자금계획 예정
// 0307 소개(Referencia) 커미션 — A 의 지급 전표·전자결재에 같이 들어간다(소개 계약이 없으면 모두 빈 값 → 종전과 동일).
import { payableReferralLines, pendingReferralAdjustments, confirmedReferralMonthLines, writeReferralPayment } from '../commissionReferralData.js';

// 반제(완납) 다음 달 15일
function nextMonth15(ym) {
  if (!ym) return null;
  const [y, m] = ym.split('-').map(Number);
  const ny = m === 12 ? y + 1 : y;
  const nm = m === 12 ? 1 : m + 1;
  return `${ny}-${String(nm).padStart(2, '0')}-15`;
}

// 열람 범위: 디렉터·재무담당·소시오 = 전체 영업사원 / 그 외(영업사원) = 본인만
export const SEE_ALL_ROLES = ['director', 'treasury', 'hr_admin', 'socio'];
// 지급(반제) 가능: 디렉터·재무담당
export const PAY_ROLES = ['director', 'treasury', 'hr_admin'];
export const canSeeAll = (perm) => SEE_ALL_ROLES.includes(perm.role);

// 커미션 판정 모드 (순수). per = 발행일이 속한 기간(basis·match_on).
//   'revenue' : 발행일 기간이 매출 기준 → 발행 즉시 확정
//   'invoice' : 발행일 기간이 수금 기준 + 발행일 판정(종전) → 완납 시 전액 확정
//   'payment' : 발행일 기간이 수금 기준 + 수금일 판정, 또는 발행일을 덮는 기간이 없음(기간 시작 전 발행)
//               → 수금일이 수금일-판정 기간에 속한 수금액만 적립(pp_w), 완납 시 적립분 확정 (0250)
export function commissionMode(r) {
  if (r.basis === 'revenue') return 'revenue';
  if (r.basis === 'collection' && r.match_on !== 'payment') return 'invoice';
  return 'payment';
}

// 인보이스별 커미션 계산 (순수).
//   row: subtotal_mxn,total_mxn(NC 차감 순액),rate(발행일 기간율),cust_rate,basis,match_on,
//        paid_amount(현금 수금 합계),last_pay_date,inv_ym,
//        pp_amt(수금일-판정 기간 안의 수금액, IVA 포함),pp_w(Σ 수금액×율),po_rate(지속(∞) 수금일-판정 기간의 율)
//   - revenue : 발행 즉시 전액 확정. 인식월 = 발행월.
//   - invoice : 반제완납 시 전액 확정. 인식월 = 완납월.
//   - payment : 적립 = Σ(기간 내 수금액 × 율) × (subtotal/total). 완납 시 적립분 확정. 인식월 = 완납월.
//               expected = 적립 + (미완납이면 남은 잔액이 지금 율로 수금될 때의 커미션).
//   반환 base 는 항상 인보이스 순매출(ex-IVA) — 지급 후 매출 조정(차액 정산)의 기준.
//   relevant=false 면 커미션과 무관한 줄(수금일 판정인데 적립 0 이고 더 받을 것도 없음) → 목록에서 뺀다.
export function computeLine(r) {
  const base = Number(r.subtotal_mxn) || 0;
  const total = Number(r.total_mxn) || 0;
  const paidAmt = Number(r.paid_amount || 0);
  const fullyPaid = total > 0 && (total - paidAmt) < AR_PAID_EPS;   // 수금 화면과 같은 완납 기준
  const mode = commissionMode(r);
  const custRate = r.cust_rate != null ? Number(r.cust_rate) : null;
  if (mode !== 'payment') {
    const rate = custRate != null ? custRate : (r.rate != null ? Number(r.rate) : 0);
    const expected = round2(base * rate / 100);
    if (mode === 'revenue') {
      const settleYm = r.inv_ym ? String(r.inv_ym).slice(0, 7) : null;
      return { rate, base, expected, basis: 'revenue', mode, fullyPaid, recognized: true, confirmed: expected, settleYm, accrued: expected, collected_base: base, potential: 0, relevant: true };
    }
    const settleYm = fullyPaid && r.last_pay_date ? String(r.last_pay_date).slice(0, 7) : null;
    return { rate, base, expected, basis: 'collection', mode, fullyPaid, recognized: fullyPaid, confirmed: fullyPaid ? expected : 0, settleYm, accrued: fullyPaid ? expected : 0, collected_base: fullyPaid ? base : 0, potential: fullyPaid ? 0 : expected, relevant: true };
  }
  // 수금일 판정
  const ratio = total > 0 ? base / total : 0;
  const accrued = round2((Number(r.pp_w) || 0) * ratio / 100);
  const collectedBase = round2((Number(r.pp_amt) || 0) * ratio);
  const openRate = custRate != null ? custRate : (r.po_rate != null ? Number(r.po_rate) : null);
  const remainingCash = Math.max(0, total - paidAmt);
  const potential = (!fullyPaid && openRate != null) ? round2(remainingCash * ratio * openRate / 100) : 0;
  const expected = round2(accrued + potential);
  const rate = openRate != null ? openRate : (collectedBase > 0 ? round2(accrued / collectedBase * 100) : (r.rate != null ? Number(r.rate) : 0));
  const recognized = fullyPaid && accrued > 0;
  const settleYm = recognized && r.last_pay_date ? String(r.last_pay_date).slice(0, 7) : null;
  return {
    rate, base, expected, basis: 'collection', mode, fullyPaid, recognized,
    confirmed: recognized ? accrued : 0, settleYm, accrued, collected_base: collectedBase, potential,
    relevant: accrued > 0 || potential > 0,
  };
}

// 'YYYY-MM-DD' 다음 날짜 (연속성 검증용, 벽시계 무관)
export function nextDay(ymd) {
  const [y, m, d] = String(ymd).split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCDate(dt.getUTCDate() + 1);
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
}

// 기간 집합 검증 (순수). 반환 {ok:true, periods:[정렬·정규화]} 또는 {ok:false, error}.
//   규칙: ① 각 기간 유효(시작일·기준·율) ② 시작일 오름차순 ③ 겹침·빈틈 없음(연속)
//         ④ 마지막 기간만 종료일 비움(∞), 나머지는 종료일 필수.
export function validatePeriods(input) {
  const list = Array.isArray(input) ? input : [];
  if (!list.length) return { ok: false, error: 'no_periods', note: '최소 한 개의 기간이 필요합니다.' };
  const norm = [];
  for (const p of list) {
    const start = String(p.start_date || '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(start)) return { ok: false, error: 'bad_start', note: '시작일 형식이 올바르지 않습니다.' };
    const end = p.end_date ? String(p.end_date).slice(0, 10) : null;
    if (end !== null && !/^\d{4}-\d{2}-\d{2}$/.test(end)) return { ok: false, error: 'bad_end', note: '종료일 형식이 올바르지 않습니다.' };
    if (end !== null && end < start) return { ok: false, error: 'end_before_start', note: `종료일(${end})이 시작일(${start})보다 빠릅니다.` };
    const basis = p.basis === 'revenue' ? 'revenue' : (p.basis === 'collection' ? 'collection' : null);
    if (!basis) return { ok: false, error: 'bad_basis', note: '기준은 매출(revenue) 또는 수금(collection)이어야 합니다.' };
    const rate = Number(p.rate);
    if (!(rate >= 0)) return { ok: false, error: 'bad_rate', note: '지급률(%)은 0 이상이어야 합니다.' };
    // 기간 판정(0250): 수금 기준만 'payment'(수금일) 가능. 매출 기준은 항상 발행일.
    const matchOn = basis === 'collection' && p.match_on === 'payment' ? 'payment' : 'invoice';
    norm.push({ start_date: start, end_date: end, basis, rate, match_on: matchOn });
  }
  norm.sort((a, b) => a.start_date.localeCompare(b.start_date));
  for (let i = 0; i < norm.length; i++) {
    const isLast = i === norm.length - 1;
    if (isLast) {
      if (norm[i].end_date !== null) return { ok: false, error: 'last_must_be_open', note: '가장 최근(마지막) 기간은 종료일을 비워 ∞(지속)로 두어야 앞으로의 매출이 계속 커미션 대상이 됩니다.' };
    } else {
      if (norm[i].end_date === null) return { ok: false, error: 'gap_open_middle', note: '중간 기간은 종료일이 있어야 합니다. ∞(지속)는 마지막 기간에만 허용됩니다.' };
      const next = norm[i + 1];
      if (norm[i].end_date >= next.start_date) return { ok: false, error: 'overlap', note: `기간이 겹칩니다: ${norm[i].start_date}~${norm[i].end_date} 와 ${next.start_date}~. 겹치지 않게 조정하세요.` };
      if (nextDay(norm[i].end_date) !== next.start_date) return { ok: false, error: 'gap', note: `기간 사이에 빈틈이 있습니다: ${norm[i].end_date} 다음은 ${nextDay(norm[i].end_date)} 부터여야 하는데 ${next.start_date} 로 비어 있습니다.` };
    }
  }
  return { ok: true, periods: norm };
}

// FIFO 충당 (순수·단위테스트용). lines: 확정·미지급 라인(오래된 순), 각 {invoice_id, expected, settle_ym}
// 인보이스 단위로만 충당(부분충당 없음). 남는 금액은 leftover 로 반환.
export function allocateFifo(lines, amount) {
  let remaining = round2(Number(amount) || 0);
  const allocs = [];
  for (const l of lines) {
    const exp = round2(Number(l.expected) || 0);
    if (exp <= 0) continue;
    if (exp <= remaining + 0.001) {
      allocs.push({ invoice_id: l.invoice_id, amount: exp, settle_ym: l.settle_ym || null });
      remaining = round2(remaining - exp);
    } else {
      break; // 다음 인보이스 커미션이 남은 금액보다 크면 멈춤(부분충당 안 함)
    }
  }
  const settled = round2(allocs.reduce((s, a) => s + a.amount, 0));
  return { allocs, settled, leftover: round2((Number(amount) || 0) - settled) };
}

// 커미션 수혜자 = 고객마스터 담당자(customers.owner_id). (2026-09-28)
//   예외: 고객의 팀에 "팀 커미션 수혜자"(sales_teams.commission_user_id, 0233)가 지정돼 있으면 그 사람.
//         예) 06_Tele 팀 고객 매출 → Maria. to_jsonb 로 읽어 0233 미적용 DB 에서도 오류 없이 담당자 기준으로 동작.
//   인보이스 owner_id 는 "매출을 등록한 사람"(대개 영업지원)이 들어가므로 커미션 귀속에 쓰지 않는다.
//   단, 이미 지급(반제)된 라인은 지급받은 사람(commission_payouts.agent_id)으로 동결 — 담당 이관 후에도 불변.
//   0235 (2026-09-29) · 디렉터 결정: **인보이스 날짜의 독점권자로 고정** → sales_invoices.commission_agent_id.
//         독점 대상 고객은 exclusivity.js 가 독점 기간으로 계산해 넣고, 기존 고객은 발행 시점 담당자를 박제한다.
//         담당을 이관해도 과거 인보이스의 커미션은 따라가지 않는다. 값이 없으면(0235 전 DB) 종전대로 고객 담당자.
//         순서: 지급 동결 → 팀 수혜자(06_Tele → Maria) → 인보이스 귀속 → 고객 담당자.
//   전제: 쿼리에 sales_invoices i, customers c, commission_payouts cp 가 먼저 조인돼 있어야 한다.
export const BENEFICIARY_LATERAL = `
    CROSS JOIN LATERAL (
      SELECT CASE WHEN cp.paid IS TRUE THEN cp.agent_id
                  ELSE COALESCE(
                    (SELECT (to_jsonb(st)->>'commission_user_id')::bigint FROM sales_teams st WHERE st.id = c.team_id),
                    (to_jsonb(i)->>'commission_agent_id')::bigint,
                    c.owner_id) END AS uid
    ) ben`;

// 적용된 크레딧 노트(Nota de crédito) 합계 — 커미션은 "인보이스 − 적용 NC" 순액 기준. (2026-09-28)
//   NC 는 인보이스 금액을 바꾸지 않고 비현금 반제로만 들어가므로(0085), 여기서 차감해야 할인·반품분에 커미션이 붙지 않는다.
//   수금액(pa)은 sales_payments 와 JOIN 하므로 현금 반제만 잡힌다(NC 배분은 payment_id NULL).
//   → 완납 판정 = 현금수금 ≥ (인보이스 합계 − NC 합계).
export const NC_LATERAL = `
    LEFT JOIN LATERAL (
      SELECT COALESCE(SUM(n.base_mxn),0) AS base, COALESCE(SUM(n.total_mxn),0) AS total
        FROM notas_credito n
       WHERE n.invoice_id = i.id AND n.status = 'applied'
    ) nc ON true`;

// 지급 후 매출 조정 → 다음 지급에서 차액 정산(차감/추가). 디렉터 결정 A (2026-09-28).
//   지급 시점의 순매출(commission_payouts.base_mxn)과 지금 순매출을 비교해, 지급 당시 실효율로 차액을 낸다.
//   요율·기간 변경은 차액을 만들지 않는다(지급 당시 율 고정). 매출 삭제 = 순매출 0 → 전액 환수.
//   base_mxn 이 없는(0232 이전 지급) 라인은 대상에서 제외.
export function computeAdjustment(r) {
  const paidAmt = Number(r.paid_amount) || 0;
  const paidBase = Number(r.paid_base) || 0;
  if (!(paidBase > 0)) return null;
  const curBase = r.deleted ? 0 : Math.max(0, Number(r.cur_base) || 0);
  const newAmt = round2(curBase * paidAmt / paidBase);
  const delta = round2(newAmt - paidAmt);
  if (Math.abs(delta) < 0.01) return null;
  const reason = r.deleted ? 'deleted' : (Number(r.nc_base) > 0 && curBase < paidBase ? 'nota_credito' : 'amount_change');
  return { amount: delta, new_amount: newAmt, new_base: round2(curBase), paid_amount: round2(paidAmt), paid_base: round2(paidBase), reason };
}

// 0232(commission_payouts.base_mxn) 적용 여부 — 마이그레이션 전 배포에도 500 없이 동작(차액 정산만 꺼짐). 60초 캐시.
let _baseReady = { v: null, at: 0 };
export async function payoutBaseReady() {
  if (_baseReady.v === true) return true;
  if (_baseReady.v === false && Date.now() - _baseReady.at < 60000) return false;
  const r = await query(`SELECT 1 FROM information_schema.columns WHERE table_name='commission_payouts' AND column_name='base_mxn'`);
  _baseReady = { v: r.rows.length > 0, at: Date.now() };
  return _baseReady.v;
}

// 0250(commission_agent_periods.match_on) 적용 여부 — 60초 캐시. 미적용이면 모두 발행일 판정(종전).
let _matchReady = { v: null, at: 0 };
export async function matchOnReady() {
  if (_matchReady.v === true) return true;
  if (_matchReady.v === false && Date.now() - _matchReady.at < 60000) return false;
  const r = await query(`SELECT 1 FROM information_schema.columns WHERE table_name='commission_agent_periods' AND column_name='match_on'`);
  _matchReady = { v: r.rows.length > 0, at: Date.now() };
  return _matchReady.v;
}

const ADJ_SQL = `
  SELECT cp.invoice_id, i.sat_no, to_char(i.inv_date,'YYYY-MM-DD') AS inv_date,
         c.name AS customer_name, c.code AS customer_code,
         cp.agent_id, cp.amount AS paid_amount, cp.base_mxn AS paid_base,
         (i.status = 'deleted' OR i.deleted_at IS NOT NULL) AS deleted,
         (i.subtotal_mxn - nc.base) AS cur_base, nc.base AS nc_base
    FROM commission_payouts cp
    JOIN sales_invoices i ON i.id = cp.invoice_id
    JOIN customers c ON c.id = i.customer_id${NC_LATERAL}
   WHERE cp.paid = true AND cp.base_mxn IS NOT NULL AND cp.agent_id = $1
   ORDER BY i.inv_date ASC, i.id ASC`;

// 한 영업사원의 미정산 차액(지급 후 매출 조정분). 0232 전이면 [].
export async function pendingAdjustments(agentId) {
  if (!(await payoutBaseReady())) return [];
  const rows = (await query(ADJ_SQL, [agentId])).rows;
  const out = [];
  for (const r of rows) {
    const a = computeAdjustment(r);
    if (!a) continue;
    out.push({ invoice_id: r.invoice_id, sat_no: r.sat_no, inv_date: r.inv_date, customer_name: r.customer_name, customer_code: r.customer_code, ...a });
  }
  return out;
}

// 인보이스 발행일이 속하는 기간(매출/수금 기준 + 율 + 판정기준)을 가져오는 LATERAL.
//   기간들은 겹치지 않으므로 최대 1건. 안 잡히면 per.basis IS NULL → 수금일 판정 기간이 있으면 그쪽으로(0250).
//   match_on 은 to_jsonb 로 읽어 0250 미적용 DB 에서도 오류 없이 'invoice'(종전)로 동작.
export const PERIOD_LATERAL = `
    LEFT JOIN LATERAL (
      SELECT cap.basis, cap.rate, COALESCE(to_jsonb(cap)->>'match_on','invoice') AS match_on
        FROM commission_agent_periods cap
       WHERE cap.user_id = ben.uid
         AND i.inv_date >= cap.start_date
         AND (cap.end_date IS NULL OR i.inv_date <= cap.end_date)
       ORDER BY cap.start_date DESC
       LIMIT 1
    ) per ON true`;

// 수금일 판정(0250): 수금일이 「수금 기준 + 수금일 판정」 기간에 속한 수금액과 Σ(수금액×율).
//   율은 고객별 예외율(ccr)이 있으면 그 율. 현금 반제만(sales_payments JOIN) — NC 배분은 제외.
//   전제: ben, ccr 가 먼저 조인돼 있어야 한다.
export const PAYMODE_LATERAL = `
    LEFT JOIN LATERAL (
      SELECT COALESCE(SUM(spa.amount),0) AS amt,
             COALESCE(SUM(spa.amount * COALESCE(ccr.rate, cap.rate)),0) AS w
        FROM sales_payment_allocations spa
        JOIN sales_payments sp ON sp.id = spa.payment_id
        JOIN commission_agent_periods cap
          ON cap.user_id = ben.uid AND cap.basis = 'collection'
         AND COALESCE(to_jsonb(cap)->>'match_on','invoice') = 'payment'
         AND sp.pay_date >= cap.start_date AND (cap.end_date IS NULL OR sp.pay_date <= cap.end_date)
       WHERE spa.invoice_id = i.id
    ) pp ON true
    LEFT JOIN LATERAL (
      SELECT cap.rate
        FROM commission_agent_periods cap
       WHERE cap.user_id = ben.uid AND cap.basis = 'collection' AND cap.end_date IS NULL
         AND COALESCE(to_jsonb(cap)->>'match_on','invoice') = 'payment'
       LIMIT 1
    ) po ON true`;

// 커미션 대상 인보이스 조건: 발행일 기간이 있거나, 수금일 판정으로 적립됐거나 앞으로 적립될 수 있음.
//   (적립 0·더 받을 것 없는 줄은 computeLine().relevant=false 로 JS 에서 뺀다)
export const COMMISSION_SCOPE = `(per.basis IS NOT NULL OR pp.amt > 0 OR po.rate IS NOT NULL)`;

const PAYABLE_SQL = `
  SELECT i.id AS invoice_id, i.sat_no,
         to_char(i.inv_date,'YYYY-MM-DD') AS inv_date, to_char(i.inv_date,'YYYY-MM') AS inv_ym,
         (i.subtotal_mxn - nc.base) AS subtotal_mxn, (i.total_mxn - nc.total) AS total_mxn,
         c.name AS customer_name, c.code AS customer_code,
         per.basis, per.rate, per.match_on, ccr.rate AS cust_rate, pp.amt AS pp_amt, pp.w AS pp_w, po.rate AS po_rate,
         COALESCE(pa.paid_amount,0) AS paid_amount, pa.last_pay_date
    FROM sales_invoices i
    JOIN customers c ON c.id=i.customer_id
    LEFT JOIN commission_payouts cp ON cp.invoice_id=i.id${BENEFICIARY_LATERAL}
    JOIN commission_agents ca ON ca.user_id=ben.uid AND ca.active=true
    LEFT JOIN commission_customer_rates ccr ON ccr.user_id=ben.uid AND ccr.customer_id=i.customer_id${PERIOD_LATERAL}${PAYMODE_LATERAL}${NC_LATERAL}
    LEFT JOIN (
      SELECT spa.invoice_id, SUM(spa.amount) AS paid_amount, to_char(MAX(sp.pay_date),'YYYY-MM-DD') AS last_pay_date
        FROM sales_payment_allocations spa JOIN sales_payments sp ON sp.id=spa.payment_id
       GROUP BY spa.invoice_id
    ) pa ON pa.invoice_id=i.id
   WHERE i.status <> 'deleted' AND ben.uid=$1
     AND ${COMMISSION_SCOPE}
     AND COALESCE(cp.paid,false)=false
   ORDER BY i.inv_date ASC, i.id ASC`;

// 한 영업사원의 확정(매출=발행즉시 / 수금=반제완납)·미지급 커미션 라인(FIFO 순). settleYm 지정 시 그 달만.
async function payableLines(agentId, settleYm) {
  const rows = (await query(PAYABLE_SQL, [agentId])).rows;
  const out = [];
  for (const r of rows) {
    const c = computeLine(r);
    if (!c.recognized || c.expected <= 0) continue; // 확정(인식됨)·금액>0 인 것만
    if (settleYm && c.settleYm !== settleYm) continue; // 월 스코프
    out.push({
      invoice_id: r.invoice_id, sat_no: r.sat_no, inv_date: String(r.inv_date).slice(0, 10),
      customer_name: r.customer_name, customer_code: r.customer_code, basis: c.basis, mode: c.mode,
      rate: c.rate, base: c.base, collected_base: c.collected_base, expected: c.expected, settle_ym: c.settleYm,
      due_date: c.settleYm ? nextMonth15(c.settleYm) : null,
      paid_amount: round2(Number(r.paid_amount) || 0), last_pay_date: r.last_pay_date ? String(r.last_pay_date).slice(0, 10) : null,
    });
  }
  return out;
}

function parseDataUrl(dataUrl) {
  if (!dataUrl || typeof dataUrl !== 'string') return null;
  const m = dataUrl.match(/^data:([^;]+);base64,(.+)$/);
  if (!m) return null;
  const mime = m[1];
  const ok = mime.startsWith('image/') || mime === 'application/pdf';
  if (!ok) return null;
  return { mime, b64: m[2] };
}

// 월별 배치 집계 (순수·테스트용). lines: 확정 라인 [{settle_ym, owner_id, expected, paid}]
// 월 × 사원 (순수·테스트용) — 월별 지급 배치를 사원별로 나눠 보여 준다 (2026-11-02d)
export function summarizeByMonthAgent(lines) {
  const by = {};
  for (const l of lines) {
    if (!l.settle_ym) continue;
    const k = l.settle_ym + '|' + l.owner_id;
    const g = (by[k] ||= { settle_ym: l.settle_ym, agent_id: Number(l.owner_id), confirmed: 0, paid: 0, count: 0 });
    g.confirmed = round2(g.confirmed + Number(l.expected || 0));
    if (l.paid) g.paid = round2(g.paid + Number(l.expected || 0));
    g.count += 1;
  }
  return Object.values(by).map((g) => ({ ...g, unpaid: round2(g.confirmed - g.paid) }));
}

export function summarizeByMonth(lines) {
  const by = {};
  for (const l of lines) {
    if (!l.settle_ym) continue;
    const g = (by[l.settle_ym] ||= { settle_ym: l.settle_ym, confirmed: 0, paid: 0, agents: new Set() });
    g.confirmed = round2(g.confirmed + Number(l.expected || 0));
    if (l.paid) g.paid = round2(g.paid + Number(l.expected || 0));
    g.agents.add(l.owner_id);
  }
  return Object.values(by)
    .map((g) => ({ settle_ym: g.settle_ym, confirmed: g.confirmed, paid: g.paid, unpaid: round2(g.confirmed - g.paid), agent_count: g.agents.size }))
    .sort((a, b) => b.settle_ym.localeCompare(a.settle_ym));
}

// 전체 영업사원의 확정 커미션 라인(settle_ym 포함) — 배치 집계/확정용
const CONFIRMED_LINES_SQL = `
  SELECT i.id AS invoice_id, ben.uid AS owner_id, (i.subtotal_mxn - nc.base) AS subtotal_mxn, (i.total_mxn - nc.total) AS total_mxn,
         to_char(i.inv_date,'YYYY-MM') AS inv_ym,
         per.basis, per.rate, per.match_on, ccr.rate AS cust_rate, pp.amt AS pp_amt, pp.w AS pp_w, po.rate AS po_rate,
         COALESCE(pa.paid_amount,0) AS paid_amount, pa.last_pay_date,
         cp.paid AS payout_paid, cp.amount AS payout_amount
    FROM sales_invoices i
    JOIN customers c ON c.id=i.customer_id
    LEFT JOIN commission_payouts cp ON cp.invoice_id=i.id${BENEFICIARY_LATERAL}
    JOIN commission_agents ca ON ca.user_id=ben.uid AND ca.active=true
    LEFT JOIN commission_customer_rates ccr ON ccr.user_id=ben.uid AND ccr.customer_id=i.customer_id${PERIOD_LATERAL}${PAYMODE_LATERAL}${NC_LATERAL}
    LEFT JOIN (
      SELECT spa.invoice_id, SUM(spa.amount) AS paid_amount, to_char(MAX(sp.pay_date),'YYYY-MM-DD') AS last_pay_date
        FROM sales_payment_allocations spa JOIN sales_payments sp ON sp.id=spa.payment_id
       GROUP BY spa.invoice_id
    ) pa ON pa.invoice_id=i.id
   WHERE i.status <> 'deleted'
     AND ${COMMISSION_SCOPE}`;

async function confirmedMonthLines() {
  const rows = (await query(CONFIRMED_LINES_SQL, [])).rows;
  const out = [];
  for (const r of rows) {
    const c = computeLine(r);
    if (!c.recognized || c.expected <= 0) continue;
    // 이미 지급된 라인은 지급 시점 금액(payout_amount)으로 동결.
    const paid = r.payout_paid === true;
    const amt = paid && r.payout_amount != null ? Number(r.payout_amount) : c.expected;
    out.push({ settle_ym: c.settleYm, owner_id: r.owner_id, expected: amt, paid });
  }
  // 0307 소개 커미션(소개자 A 몫) — 같은 월 배치로 확정·지급
  for (const l of await confirmedReferralMonthLines()) out.push(l);
  return out;
}


// ── 지급 전표 공통(0287 리팩터) ────────────────────────────────────────
//   preparePayment: 트랜잭션 밖 검증·계산(확정 월·지급 대상·FIFO 충당). 막히면 PayStop(status, body).
//   writePayment  : 트랜잭션 안 기록(전표·배분·payouts·차액 정산·성과급). cx = PoolClient.
//   일반 지급(송금증)과 전자결재 수령증 지급이 같은 규칙을 쓴다.
export class PayStop extends Error { constructor(status, body) { super(body && body.error); this.status = status; this.body = body; } }

// node-pg는 DATE를 JS Date 객체로 반환 → String().slice(0,10)="Mon Jul 13"(연도 잘림)이 되어 INSERT가 터짐. 안전 변환.
const _ymd = (v) => { if (v == null) return null; if (v instanceof Date) { if (isNaN(v.getTime())) return null; return `${v.getFullYear()}-${String(v.getMonth() + 1).padStart(2, '0')}-${String(v.getDate()).padStart(2, '0')}`; } const s = String(v).slice(0, 10); return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null; };

export async function preparePayment(agentId, amt, settleYm, paidDate) {
  // 그 달이 디렉터 확정(또는 인사전달) 상태여야 지급 가능
  let batch;
  try { batch = (await query(`SELECT settle_ym, status, pay_date FROM commission_batches WHERE settle_ym=$1`, [settleYm])).rows[0]; }
  catch (e) { if (e && e.code === '42P01') throw new PayStop(503, { error: 'commission_not_migrated', note: 'npm run migrate(0086~0088)을 실행하세요.' }); throw e; }
  if (!batch) throw new PayStop(409, { error: 'not_confirmed', note: '먼저 디렉터가 그 달을 확정해야 지급할 수 있습니다.' });
  const payDate = (paidDate && /^\d{4}-\d{2}-\d{2}$/.test(paidDate)) ? paidDate
    : (_ymd(batch.pay_date) || new Date().toISOString().slice(0, 10));

  let lines;
  try { lines = await payableLines(agentId, settleYm); }
  catch (e) { if (e && e.code === '42P01') throw new PayStop(503, { error: 'commission_not_migrated', note: 'npm run migrate(0086~0088)을 실행하세요.' }); throw e; }
  // 확정·미지급 성과급(월 1건). 커미션 라인이 없어도 성과급만으로 지급할 수 있다.
  const bonus = await payableBonus(agentId, settleYm);
  // 0307 소개 커미션(이 사람이 소개자 A 인 계약) — 확정·미지급 라인 + 지급 후 차감
  const refLines = await payableReferralLines(agentId, settleYm);
  const refAdjustments = await pendingReferralAdjustments(agentId);
  const refAdjTotal = round2(refAdjustments.reduce((s, a) => s + a.amount, 0));
  if (!lines.length && !bonus && !refLines.length) throw new PayStop(409, { error: 'nothing_payable', note: '그 달, 이 영업사원의 확정·미지급 커미션·성과급·소개 커미션이 없습니다.' });

  // 지급 후 매출 조정 차액은 이번 전표에서 전액 정산(차감=음수·추가=양수). 차감이 지급할 금액보다 크면 이월.
  const adjustments = await pendingAdjustments(agentId);
  const adjTotal = round2(adjustments.reduce((s, a) => s + a.amount, 0));
  const allAdj = round2(adjTotal + refAdjTotal);
  const refTotal = round2(refLines.reduce((s, l) => s + Number(l.amount || 0), 0));
  const grossDue = round2(lines.reduce((s, l) => s + Number(l.expected || 0), 0) + (bonus ? bonus.amount : 0) + refTotal);
  if (allAdj < 0 && grossDue + allAdj < -0.001) {
    throw new PayStop(409, { error: 'adjustment_exceeds', note: `지급 후 매출 조정으로 차감할 금액(${-allAdj})이 이번 달 지급 대상(${grossDue})보다 큽니다. 차감액은 다음 지급으로 이월됩니다.` });
  }
  // 입력액 + 차감액(또는 − 추가액)만큼 커미션 라인을 FIFO 충당.
  const { allocs, settled, leftover } = allocateFifo(lines, round2(amt - allAdj));
  // 성과급은 커미션 라인을 FIFO 로 충당하고 남은 금액으로 충당(부분충당 없음).
  const bonusPaid = (bonus && leftover + 0.001 >= bonus.amount) ? bonus : null;
  // 소개 커미션은 그다음 남은 금액으로 인보이스 단위 충당(부분충당 없음).
  let rem = round2(leftover - (bonusPaid ? bonusPaid.amount : 0));
  const refAllocs = [];
  for (const l of refLines) {
    if (!(l.amount > 0)) continue;
    if (l.amount <= rem + 0.001) { refAllocs.push(l); rem = round2(rem - l.amount); } else break;
  }
  const refSettled = round2(refAllocs.reduce((s, l) => s + l.amount, 0));
  // 차감은 이번 전표로 실제 충당되는 커미션·성과급·소개 커미션 범위 안에서만 반영(현금 지급 < 0 이 되는 정산 방지).
  if ((adjustments.length || refAdjustments.length) && round2(settled + (bonusPaid ? bonusPaid.amount : 0) + refSettled + allAdj) < -0.001) {
    throw new PayStop(409, { error: 'amount_too_small', note: `지급액이 작아 차감(${-allAdj})을 반영할 수 없습니다. 기본 지급액(커미션 + 성과급 + 소개 커미션 − 차감)으로 등록하세요.` });
  }
  if (!allocs.length && !bonusPaid && !refAllocs.length && !(adjustments.length && adjTotal > 0)) {
    const smallest = lines.length ? round2(lines[0].expected) : (bonus ? bonus.amount : (refLines.length ? round2(refLines[0].amount) : 0));
    throw new PayStop(409, { error: 'amount_too_small', note: `충당할 수 있는 가장 작은 단위(${smallest})보다 지급액이 적습니다. 커미션·소개 커미션은 인보이스 단위, 성과급은 월 단위로 충당됩니다.` });
  }
  const baseReady = await payoutBaseReady();
  return {
    agentId, amt, settleYm, payDate, lines, bonus, adjustments, adjTotal, allocs, settled, leftover, bonusPaid, baseReady,
    refLines, refAllocs, refSettled, refAdjustments, refAdjTotal, finalLeftover: rem,
  };
}

export async function writePayment(cx, prep, { uid, note, evi, eviName }) {
  const { agentId, amt, payDate, lines, adjustments, adjTotal, allocs, settled, bonusPaid, baseReady } = prep;
  const refAllocs = prep.refAllocs || [], refAdjustments = prep.refAdjustments || [];
  const refPart = round2((prep.refSettled || 0) + (prep.refAdjTotal || 0));
  const baseOf = Object.fromEntries(lines.map((l) => [String(l.invoice_id), l.base]));
  const pay = (await cx.query(
    `INSERT INTO commission_payments (agent_id, amount, settled, paid_date, note, evi_name, evi_mime, evi_data, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
    [agentId, amt, round2(settled + adjTotal + refPart), payDate, note || null, (eviName || null), evi.mime, evi.b64, uid])).rows[0];
  const paymentId = pay.id;
  for (const a of allocs) {
    await cx.query(
      `INSERT INTO commission_payment_allocations (payment_id, invoice_id, amount) VALUES ($1,$2,$3)`,
      [paymentId, a.invoice_id, a.amount]);
    await cx.query(
      `INSERT INTO commission_payouts (invoice_id, agent_id, amount, settle_ym, due_date, paid, paid_date, payment_id, created_by, updated_by)
       VALUES ($1,$2,$3,$4,$5,true,$6,$7,$8,$8)
       ON CONFLICT (invoice_id) DO UPDATE SET amount=$3, settle_ym=$4, due_date=$5, paid=true, paid_date=$6, payment_id=$7, updated_by=$8, updated_at=now()`,
      [a.invoice_id, agentId, a.amount, a.settle_ym, a.settle_ym ? nextMonth15(a.settle_ym) : null, payDate, paymentId, uid]);
    // 지급 시점 순매출 스냅샷 — 이후 매출 조정 차액 계산의 기준(0232)
    if (baseReady) await cx.query(`UPDATE commission_payouts SET base_mxn=$2 WHERE invoice_id=$1`, [a.invoice_id, baseOf[String(a.invoice_id)] ?? null]);
  }
  // 차액 정산: 전표 배분(음수 가능) + 지급액·기준 순매출을 조정 후 값으로 갱신 → 같은 차액이 다시 잡히지 않음
  for (const adj of adjustments) {
    await cx.query(
      `INSERT INTO commission_payment_allocations (payment_id, invoice_id, amount) VALUES ($1,$2,$3)`,
      [paymentId, adj.invoice_id, adj.amount]);
    await cx.query(
      `UPDATE commission_payouts SET amount=$2, base_mxn=$3, payment_id=$4, updated_by=$5, updated_at=now() WHERE invoice_id=$1 AND paid=true`,
      [adj.invoice_id, adj.new_amount, adj.new_base, paymentId, uid]);
  }
  if (bonusPaid) await markBonusPaid(cx, bonusPaid.id, payDate, paymentId, uid);
  // 0307 소개 커미션 지급(인보이스별 금액·순매출 동결) + 지급 후 차감 기록
  await writeReferralPayment(cx, { referrerId: agentId, allocs: refAllocs, adjustments: refAdjustments, payDate, paymentId, uid });
  return { paymentId };
}

async function paymentResponse(prep, result, uid, extra = {}) {
  const { agentId, amt, allocs, settled, bonusPaid, adjustments, adjTotal } = prep;
  const bonusAmt = bonusPaid ? bonusPaid.amount : 0;
  const refSettled = prep.refSettled || 0, refAdjTotal = prep.refAdjTotal || 0, refCount = (prep.refAllocs || []).length;
  const settledAll = round2(settled + bonusAmt + adjTotal + refSettled + refAdjTotal);
  await logEvent({ userId: uid, action: 'create', target: `commission_payment:${result.paymentId}`, detail: { agent_id: agentId, amount: amt, settled: settledAll, count: allocs.length, bonus: bonusAmt, adjustments: adjustments.length, adjustment_total: adjTotal, referral_count: refCount, referral_total: refSettled, referral_adjustment_total: refAdjTotal, ...extra } });
  return {
    ok: true, payment_id: Number(result.paymentId), settled_count: allocs.length,
    settled: settledAll, commission_settled: settled, bonus_settled: bonusAmt,
    adjustment_count: adjustments.length + (prep.refAdjustments || []).length, adjustment_settled: round2(adjTotal + refAdjTotal),
    referral_count: refCount, referral_settled: refSettled,
    leftover: round2(prep.finalLeftover != null ? prep.finalLeftover : 0), total_paid_amount: amt, ...extra,
  };
}


// ── 0287 커미션 지급승인 전자결재 문서 ─────────────────────────────────
// 사원·월의 최신 연결 문서(재기안 최신 버전) + 단계. 테이블 없으면 null.
export async function activeApprovalDoc(agentId, settleYm) {
  if (!(await commissionApprovalReady(query))) return null;
  const l = (await query(`SELECT * FROM commission_approval_docs WHERE agent_id=$1 AND settle_ym=$2 ORDER BY id DESC LIMIT 1`, [agentId, settleYm])).rows[0];
  if (!l) return null;
  const link = normLink(l);
  const curId = await resolveCurrentDoc(query, link.document_id);
  const doc = (await query(
    `SELECT id, doc_no, version, title, status, exec_status, post_status, planned_total, deleted_at, submitted_at, approved_at,
            to_char(exec_date,'YYYY-MM-DD') AS exec_date
       FROM approval_documents WHERE id=$1`, [curId])).rows[0] || null;
  if (doc) { doc.id = Number(doc.id); doc.planned_total = Number(doc.planned_total); doc.version = Number(doc.version); }
  return { link, doc, phase: docPhase(doc, link) };
}

// 지금 지급 대상 → 스냅샷
async function currentSnapshot(agentId, settleYm) {
  const lines = await payableLines(agentId, settleYm);
  const bonus = await payableBonus(agentId, settleYm);
  const adjustments = await pendingAdjustments(agentId);
  const referrals = await payableReferralLines(agentId, settleYm);
  const referralAdjustments = await pendingReferralAdjustments(agentId);
  const u = (await query(`SELECT name FROM users WHERE id=$1`, [agentId])).rows[0];
  const b = (await query(`SELECT to_char(pay_date,'YYYY-MM-DD') AS pay_date FROM commission_batches WHERE settle_ym=$1`, [settleYm])).rows[0];
  return buildSnapshot({ agentId, agentName: u ? u.name : '', settleYm, payDate: b ? b.pay_date : nextMonth15(settleYm), lines, bonus, adjustments, referrals, referralAdjustments });
}

// ── 2026-11-02 · 월별 인보이스·커미션 조회 공통 ────────────────────────
//   커미션 귀속(ben)·기간·NC·수금 판정은 overview 와 같은 규칙. 월 = 인보이스 발행월.
//   withQty: 인보이스 라인 합계(총 수량 · SKU 수)까지 붙인다(상세 조회에서만).
//   owners: null=전체 · [uid…]=그 사람들만.  ym: 'YYYY-MM' 또는 null(전체 월).
export function monthlySql({ owners, ym, withQty }) {
  const args = [];
  let cond = '';
  if (owners) { args.push(owners); cond += ` AND ben.uid = ANY($${args.length}::bigint[])`; }
  if (ym) { args.push(ym); cond += ` AND to_char(i.inv_date,'YYYY-MM') = $${args.length}`; }
  const qtySel = withQty ? `, q.qty, q.sku, pl.pays` : `, NULL::numeric AS qty, NULL::bigint AS sku, NULL::json AS pays`;
  const qtyJoin = withQty ? `
    LEFT JOIN LATERAL (
      SELECT COALESCE(SUM(sil.qty),0) AS qty, COUNT(DISTINCT sil.product_id) AS sku
        FROM sales_invoice_lines sil WHERE sil.invoice_id = i.id
    ) q ON true
    LEFT JOIN LATERAL (
      SELECT json_agg(json_build_object('d', to_char(sp.pay_date,'YYYY-MM-DD'), 'a', spa.amount) ORDER BY sp.pay_date, sp.id) AS pays
        FROM sales_payment_allocations spa JOIN sales_payments sp ON sp.id = spa.payment_id
       WHERE spa.invoice_id = i.id
    ) pl ON true` : '';
  const sql = `
  SELECT i.id AS invoice_id, i.sat_no,
         to_char(i.inv_date,'YYYY-MM-DD') AS inv_date, to_char(i.inv_date,'YYYY-MM') AS inv_ym,
         i.subtotal_mxn AS inv_subtotal, i.iva_mxn AS inv_iva, i.total_mxn AS inv_total,
         to_char(i.due_date,'YYYY-MM-DD') AS due_date, i.credit_days,
         (i.subtotal_mxn - nc.base) AS subtotal_mxn, (i.total_mxn - nc.total) AS total_mxn, nc.base AS nc_base,
         ben.uid AS owner_id, ag.name AS agent_name,
         c.id AS customer_id, c.name AS customer_name, c.code AS customer_code,
         per.basis, per.rate, per.match_on, ccr.rate AS cust_rate, pp.amt AS pp_amt, pp.w AS pp_w, po.rate AS po_rate,
         COALESCE(pa.paid_amount,0) AS paid_amount, pa.last_pay_date,
         cp.paid AS payout_paid, to_char(cp.paid_date,'YYYY-MM-DD') AS payout_paid_date, cp.amount AS payout_amount${qtySel}
    FROM sales_invoices i
    JOIN customers c ON c.id=i.customer_id
    LEFT JOIN commission_payouts cp ON cp.invoice_id=i.id${BENEFICIARY_LATERAL}
    JOIN commission_agents ca ON ca.user_id=ben.uid AND ca.active=true
    JOIN users ag ON ag.id=ben.uid
    LEFT JOIN commission_customer_rates ccr ON ccr.user_id=ben.uid AND ccr.customer_id=i.customer_id${PERIOD_LATERAL}${PAYMODE_LATERAL}${NC_LATERAL}
    LEFT JOIN (
      SELECT spa.invoice_id, SUM(spa.amount) AS paid_amount, to_char(MAX(sp.pay_date),'YYYY-MM-DD') AS last_pay_date
        FROM sales_payment_allocations spa JOIN sales_payments sp ON sp.id=spa.payment_id
       GROUP BY spa.invoice_id
    ) pa ON pa.invoice_id=i.id${qtyJoin}
   WHERE i.status <> 'deleted'
     AND ${COMMISSION_SCOPE}${cond}
   ORDER BY ag.name ASC, i.inv_date ASC, i.id ASC`;
  return { sql, args };
}

async function monthlyRows(opt) {
  const { sql, args } = monthlySql(opt);
  return (await query(sql, args)).rows;
}

// 확정 월 → 지급(예정)일. 배치가 없으면 nextMonth15 로 대신한다.
async function batchPayDates() {
  const m = {};
  try {
    for (const b of (await query(`SELECT settle_ym, to_char(pay_date,'YYYY-MM-DD') AS pay_date FROM commission_batches`)).rows) m[b.settle_ym] = b.pay_date || null;
  } catch (e) { if (!(e && e.code === '42P01')) throw e; }
  return m;
}

// 인보이스 한 줄 (순수). 상태:
//   paid      = 지급 완료 → 지급 당시 금액 · 실제 지급일
//   confirmed = 확정·미지급 → 확정 금액 · 지급 예정일(배치 지급일 또는 확정월 다음 달 15일)
//   expected  = 아직 확정 전(수금 기준 미완납) → 기대 금액 · 지급일 없음(완납 후 확정)
//   커미션과 무관한 줄(수금일 판정·적립 0·더 받을 것 없음, 미지급)은 null.
export function monthlyLine(r, bmap = {}, opts = {}) {
  const c = computeLine(r);
  const paid = r.payout_paid === true;
  if (!paid && !c.relevant) return null;
  let status, commission, payDate = null, payPlanned = false;
  if (paid) {
    status = 'paid';
    commission = r.payout_amount != null ? round2(Number(r.payout_amount)) : c.confirmed;
    payDate = r.payout_paid_date ? String(r.payout_paid_date).slice(0, 10) : null;
  } else if (c.recognized) {
    status = 'confirmed';
    commission = c.confirmed;
    payDate = (c.settleYm && bmap[c.settleYm]) || (c.settleYm ? nextMonth15(c.settleYm) : null);
    payPlanned = true;
  } else {
    status = 'expected';
    commission = c.expected;
  }
  const sub = Number(r.inv_subtotal) || 0, tot = Number(r.inv_total) || 0;
  const iva = r.inv_iva != null ? Number(r.inv_iva) : round2(tot - sub);
  // 수금·만기·지연 — 커미션 판정 근거를 표에서 바로 보이게 (2026-11-02b)
  const netTotal = Number(r.total_mxn) || 0;                       // NC 차감 후 받을 금액
  const paidAmt = round2(Number(r.paid_amount) || 0);
  const balance = round2(Math.max(0, netTotal - paidAmt));
  const lastPay = r.last_pay_date ? String(r.last_pay_date).slice(0, 10) : null;
  const dueDate = r.due_date ? String(r.due_date).slice(0, 10) : null;
  const today = opts.today || mxToday();
  let delayDays = null, delayOpen = false;
  if (dueDate) {
    if (c.fullyPaid && lastPay) delayDays = daysBetween(dueDate, lastPay);          // 완납: 마지막 수금일 − 만기일
    else { delayDays = daysBetween(dueDate, today); delayOpen = true; }            // 미수: 오늘 − 만기일 (음수 = 남은 일수)
  }
  // 현재 기준 = 지급·확정분 전액, 미확정이면 지금까지 수금으로 적립된 몫(수금일 판정). 발행일 판정 수금 기준은 완납 전 0.
  const nowAmt = status === 'expected' ? round2(c.accrued || 0) : round2(commission || 0);
  const pendAmt = status === 'expected' ? round2(Math.max(0, (commission || 0) - nowAmt)) : 0;
  let pays = r.pays;
  if (typeof pays === 'string') { try { pays = JSON.parse(pays); } catch { pays = null; } }
  return {
    invoice_id: Number(r.invoice_id), sat_no: r.sat_no || null, inv_date: String(r.inv_date).slice(0, 10), inv_ym: String(r.inv_date).slice(0, 7),
    agent_id: Number(r.owner_id), agent_name: r.agent_name,
    customer_id: Number(r.customer_id), customer_name: r.customer_name, customer_code: r.customer_code || null,
    qty: r.qty != null ? round2(Number(r.qty)) : null, sku: r.sku != null ? Number(r.sku) : null,
    subtotal: round2(sub), iva: round2(iva), total: round2(tot), nc_base: round2(Number(r.nc_base) || 0),
    basis: c.basis, mode: c.mode, rate: c.rate, commission_base: c.base,
    commission: round2(commission || 0), status, settle_ym: c.settleYm, pay_date: payDate, pay_planned: payPlanned,
    // 2026-11-02d 현재 기준(지금까지 수금으로 생긴 커미션) / 펜딩(아직 수금 안 된 잔액에 대한 커미션)
    commission_now: nowAmt, commission_pending: pendAmt,
    due_date: dueDate, credit_days: r.credit_days != null ? Number(r.credit_days) : null,
    last_pay_date: lastPay, paid_amount: paidAmt, balance, fully_paid: c.fullyPaid,
    delay_days: delayDays, delay_open: delayOpen,
    payments: Array.isArray(pays) ? pays.map((p) => ({ date: p.d, amount: round2(Number(p.a) || 0) })) : null,
    // 판정 근거: 발행일이 커미션 기간 안인가 · 수금일 판정이면 기간 안 수금액(IVA 포함)
    in_period: r.basis != null, period_basis: r.basis || null, match_on: r.match_on || null,
    period_collected: r.pp_amt != null ? round2(Number(r.pp_amt) || 0) : 0,
  };
}

// 멕시코 중부(UTC−6) 오늘 'YYYY-MM-DD'
function mxToday() { return new Date(Date.now() - 6 * 3600 * 1000).toISOString().slice(0, 10); }
// b − a (일). 'YYYY-MM-DD' 두 개.
export function daysBetween(a, b) {
  const t = (s) => { const [y, m, d] = String(s).split('-').map(Number); return Date.UTC(y, m - 1, d); };
  return Math.round((t(b) - t(a)) / 86400000);
}

// 대상×월 집계 (순수). 월 = 인보이스 발행월.
export function summarizeAgentMonths(lines) {
  const by = {};
  for (const l of lines) {
    const k = l.agent_id + '|' + l.inv_ym;
    const g = (by[k] ||= { agent_id: l.agent_id, ym: l.inv_ym, invoice_count: 0, subtotal: 0, commission: 0, now: 0, pending: 0, paid: 0 });
    g.invoice_count += 1;
    g.subtotal = round2(g.subtotal + l.subtotal);
    g.commission = round2(g.commission + l.commission);
    g.now = round2(g.now + (l.commission_now || 0));
    g.pending = round2(g.pending + (l.commission_pending || 0));
    if (l.status === 'paid') g.paid = round2(g.paid + l.commission);
  }
  return Object.values(by).sort((a, b) => b.ym.localeCompare(a.ym) || a.agent_id - b.agent_id);
}

// ── 0287 지급승인 문서 생성 (사원 1명 × 확정월 1개) — 단건 버튼 · 월 확정 자동 생성 · 일괄 생성이 같이 쓴다 ──
//   막히면 PayStop(status, body). 성공 시 { ok, document_id, link_id, total, invoice_count, url }.
export async function createCommissionApprovalDoc(uid, agentId, settleYm) {
  if (!agentId || !settleYm) throw new PayStop(400, { error: 'agent_month_required', note: '영업사원과 지급 월을 선택하세요.' });
  if (!(await commissionApprovalReady(query))) throw new PayStop(503, { error: 'migration_required', migration: '0287', note: 'npm run migrate(0287)을 실행하세요.' });
  // 2026-12-15 디렉터 결정: 디렉터 월 확정 단계 없음 — 반제 완료월이 지나면 바로 문서를 만들 수 있다.
  //   첫 문서가 만들어질 때 그 달을 자동 확정(배치 행 + 성과급 동결)해 지급예정일·지급 전표 규칙은 종전대로 쓴다.
  const batch = (await query(`SELECT settle_ym FROM commission_batches WHERE settle_ym=$1`, [settleYm])).rows[0];
  if (!batch) {
    if (!monthClosed(settleYm)) throw new PayStop(409, { error: 'month_not_closed', note: `${ymLabel(settleYm)}이 아직 끝나지 않았습니다. 반제 완료월이 지난 뒤(다음 달 1일부터) 작성할 수 있습니다.` });
    // 지급할 커미션·소개 커미션이 없는 달은 확정 기록도 남기지 않는다(성과급만 있는 달은 디렉터 확정으로)
    const pre = await currentSnapshot(agentId, settleYm);
    if (!pre.lines.length && !(pre.referrals || []).length) throw new PayStop(409, { error: 'nothing_payable', note: '그 달, 이 영업사원의 확정·미지급 커미션·소개 커미션이 없습니다.' });
    await ensureMonthBatch(settleYm, uid);
  }
  const a = await activeApprovalDoc(agentId, settleYm);
  if (a && !canCreateAgain(a.phase)) {
    throw new PayStop(409, { error: 'approval_doc_active', document_id: a.doc ? a.doc.id : a.link.document_id, doc_no: a.doc ? a.doc.doc_no : null,
      note: `이미 이 사원·이 달의 지급승인 문서(${(a.doc && a.doc.doc_no) || '임시저장'})가 있습니다. 그 문서로 진행하세요.` });
  }
  const snap = await currentSnapshot(agentId, settleYm);
  if (!snap.lines.length && !snap.bonus && !(snap.referrals || []).length) throw new PayStop(409, { error: 'nothing_payable', note: '그 달, 이 영업사원의 확정·미지급 커미션·성과급·소개 커미션이 없습니다.' });
  if (!(snap.total > 0)) throw new PayStop(409, { error: 'nothing_payable', note: `지급 합계가 0 이하입니다(${snap.total}). 차감액은 다음 지급으로 이월됩니다.` });
  const cat = (await query(`SELECT id FROM approval_categories WHERE name=$1 ORDER BY active DESC, id LIMIT 1`, [COMMISSION_CATEGORY])).rows[0];
  let created;
  try {
    created = await withTx(async (cx) => {
      const q = cx.query.bind(cx);
      const d = await createApprovalDraft(q, uid, {
        title: docTitle(snap), vendor: snap.agent_name, category_id: cat ? Number(cat.id) : null,
        body_rich: bodyNodes(snap), pay_due: snap.pay_date, pay_method: '현금', iva_applied: false,
        currency: 'MXN', payment_type: 'once', orig_sub: snap.total,
        auto_note: `재무 › 커미션에서 자동 생성 · ${snap.agent_name} · ${ymLabel(settleYm)} · 인보이스 ${snap.invoice_count}건${(snap.referrals || []).length ? ` · 소개 커미션 ${snap.referrals.length}건` : ''} · MXN ${snap.total.toFixed(2)}`,
      });
      const l = (await q(
        `INSERT INTO commission_approval_docs (document_id, agent_id, settle_ym, total, snapshot, created_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
        [d.id, agentId, settleYm, snap.total, JSON.stringify(snap), uid])).rows[0];
      await syncApprovalDoc(q, d.id, uid);   // 0287c 임시저장부터 미래자금계획에 지출 예정(지급예정일 · 실적은 거래등록에서 수동)
      return { document_id: d.id, link_id: Number(l.id) };
    });
  } catch (e) {
    if (e instanceof ApprovalStop) throw new PayStop(400, { error: e.code, ...(e.extra || {}) });
    throw e;
  }
  await logEvent({ userId: uid, action: 'create', target: `commission_approval_doc:${created.link_id}`, detail: { document_id: created.document_id, agent_id: agentId, settle_ym: settleYm, total: snap.total, invoices: snap.invoice_count } });
  return { ok: true, ...created, total: snap.total, invoice_count: snap.invoice_count, url: `refatrix-approval.html#doc=${created.document_id}` };
}

// ── 2026-12-15 · 커미션 지급 요청 셀프 상신 ──────────────────────────────
//   직원 영업사원 = 본인이 작성·상신 · 외부 커미셔너(안내서 guiacom 권한) = 검토자(Mauricio · hr_admin)가 작성
//   → 결재선: (기안자) → 검토·승인(Mauricio) → 디렉터 결재 (전자결재 공통 규칙 0344)
export const monthClosed = (ym, today = mxToday()) => /^\d{4}-\d{2}$/.test(String(ym || '')) && String(ym) < String(today).slice(0, 7);

// 작성 권한(순수). 반환 'director' | 'self' | 'reviewer' | null
export function requestDrafterRole({ role, uid, agentId, agentIsCom, reviewerId }) {
  if (role === 'director') return 'director';
  if (!agentId) return null;
  if (agentIsCom) return (role === 'hr_admin' || (reviewerId != null && Number(uid) === Number(reviewerId))) ? 'reviewer' : null;
  return Number(uid) === Number(agentId) ? 'self' : null;
}

async function approvalReviewerId() {
  try {
    const r = (await query(`SELECT reviewer_user_id FROM approval_settings WHERE id=1`)).rows[0];
    return r && r.reviewer_user_id != null ? Number(r.reviewer_user_id) : null;
  } catch (e) { if (e && ['42P01', '42703'].includes(e.code)) return null; throw e; }
}

// 커미션 대상(활성) + 외부 커미셔너 여부
async function requestAgents() {
  try {
    return (await query(
      `SELECT u.id, u.name,
              EXISTS (SELECT 1 FROM user_page_access a WHERE a.user_id=u.id AND a.page_key='guiacom') AS is_com
         FROM commission_agents ca JOIN users u ON u.id=ca.user_id
        WHERE ca.active=true AND u.deleted_at IS NULL
        ORDER BY u.name`)).rows.map((r) => ({ id: Number(r.id), name: r.name, is_com: r.is_com === true }));
  } catch (e) { if (e && ['42P01', '42703'].includes(e.code)) return []; throw e; }
}

// 그 달을 확정 처리(없을 때만) — 배치 행 + 성과급 동결. 디렉터 「확정」과 같은 기록, 문서는 만들지 않는다.
export async function ensureMonthBatch(ym, uid) {
  if ((await query(`SELECT 1 FROM commission_batches WHERE settle_ym=$1`, [ym])).rows.length) return false;
  const m = summarizeByMonth(await confirmedMonthLines()).find((x) => x.settle_ym === ym) || { confirmed: 0, agent_count: 0 };
  const r = await query(
    `INSERT INTO commission_batches (settle_ym, status, pay_date, total_amount, agent_count, confirmed_by, confirmed_at)
     VALUES ($1,'confirmed',$2,$3,$4,$5,now()) ON CONFLICT (settle_ym) DO NOTHING RETURNING settle_ym`,
    [ym, nextMonth15(ym), m.confirmed, m.agent_count, uid]);
  if (!r.rows.length) return false;
  let bonus = 0;
  try { bonus = (await snapshotBonusForMonth(ym, uid)).count || 0; } catch { /* 성과급 모듈 없음 · 다음 조회에서 무시 */ }
  await logEvent({ userId: uid, action: 'auto_confirm', target: `commission_batch:${ym}`, detail: { total: m.confirmed, agents: m.agent_count, bonus_snapshots: bonus, by: 'self_request' } });
  return true;
}

// 그 달 지급 대상이 있는 사원 모두에게 문서를 만든다. 이미 진행 중인 문서·지급 대상 없음은 건너뛴다.
export async function createDocsForMonth(uid, ym) {
  const created = [], skipped = [], failed = [];
  // 후보: 그 달 확정·미지급 커미션/소개 커미션이 있는 사람 + 활성 커미션 대상(성과급만 있는 경우)
  const ids = new Set();
  for (const l of await confirmedMonthLines()) if (l.settle_ym === ym && !l.paid) ids.add(Number(l.owner_id));
  try { for (const r of (await query(`SELECT user_id FROM commission_agents WHERE active=true`)).rows) ids.add(Number(r.user_id)); } catch (e) { if (!(e && e.code === '42P01')) throw e; }
  const names = {};
  if (ids.size) for (const u of (await query(`SELECT id, name FROM users WHERE id = ANY($1::bigint[])`, [[...ids]])).rows) names[String(u.id)] = u.name;
  for (const aid of [...ids].sort((x, y) => String(names[x] || '').localeCompare(String(names[y] || '')))) {
    try {
      const r = await createCommissionApprovalDoc(uid, aid, ym);
      created.push({ agent_id: aid, agent_name: names[aid] || null, document_id: Number(r.document_id), total: r.total });
    } catch (e) {
      if (e instanceof PayStop) {
        const err = e.body && e.body.error;
        if (err === 'nothing_payable') continue;                       // 이 달 지급할 것 없음 → 조용히 건너뜀
        if (err === 'approval_doc_active') { skipped.push({ agent_id: aid, agent_name: names[aid] || null, document_id: e.body.document_id || null, doc_no: e.body.doc_no || null }); continue; }
        failed.push({ agent_id: aid, agent_name: names[aid] || null, error: err, note: e.body && e.body.note });
        continue;
      }
      failed.push({ agent_id: aid, agent_name: names[aid] || null, error: 'server_error', note: String(e && e.message || e) });
    }
  }
  return { created, skipped, failed };
}

const EXT_OF = { 'application/pdf': 'pdf', 'image/jpeg': 'jpg', 'image/jpg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'image/heic': 'heic' };

export default async function commissionRoutes(app) {
  // 성과급(Bono) 라우트 등록 — /api/commission/bonus/*, /progress, /performance, /my-bonus
  registerBonusRoutes(app);

  // ── 커미션 대상 영업사원 + 기본률 목록 (디렉터·재무·소시오 열람 / sales 차단) ──
  app.get('/api/commission/agents', { preHandler: [authGuard, requirePage('commission')] }, async (req, reply) => {
    if (!canSeeAll(req.ctx.perm)) return reply.code(403).send({ error: 'forbidden' });
    let rows, prows;
    try {
      rows = (await query(
        `SELECT u.id AS user_id, u.name, u.role, t.name AS team_name,
                ca.default_rate, ca.active, ca.note, ca.effective_from
           FROM users u
           LEFT JOIN sales_teams t ON t.id=u.team_id
           LEFT JOIN commission_agents ca ON ca.user_id=u.id
          WHERE u.deleted_at IS NULL AND u.role IN ('sales','sales_support')
          ORDER BY t.sort_order NULLS LAST, u.name`)).rows;
      prows = (await query(
        `SELECT user_id, id, to_char(start_date,'YYYY-MM-DD') AS start_date,
                to_char(end_date,'YYYY-MM-DD') AS end_date, basis, rate,
                COALESCE(to_jsonb(cap)->>'match_on','invoice') AS match_on
           FROM commission_agent_periods cap
          ORDER BY user_id, start_date`)).rows;
    } catch (e) {
      if (e && e.code === '42P01') return reply.code(503).send({ error: 'commission_not_migrated', note: '커미션 테이블이 없습니다. 서버에서 마이그레이션(npm run migrate · 0055/0143)을 실행하세요.' });
      throw e;
    }
    const periodsBy = {};
    for (const p of prows) {
      (periodsBy[p.user_id] ||= []).push({ id: p.id, start_date: p.start_date, end_date: p.end_date || null, basis: p.basis, rate: Number(p.rate), match_on: p.match_on });
    }
    return {
      match_on_ready: await matchOnReady(),
      items: rows.map((r) => {
        const periods = periodsBy[r.user_id] || [];
        return {
          user_id: r.user_id, name: r.name, role: r.role, team_name: r.team_name,
          default_rate: r.default_rate != null ? Number(r.default_rate) : null,
          active: r.active === true, is_agent: periods.length > 0 || r.default_rate != null,
          note: r.note || null,
          effective_from: r.effective_from ? String(r.effective_from).slice(0, 10) : null,
          periods,
        };
      }),
    };
  });

  // ── 커미션 대상 지정/수정 (디렉터) ──
  app.post('/api/commission/agents', { preHandler: [authGuard, requireDirector] }, async (req, reply) => {
    const { user_id, default_rate, active = true, note, effective_from } = req.body || {};
    if (!user_id || default_rate == null) return reply.code(400).send({ error: 'user_id_rate_required' });
    const effFrom = (effective_from && /^\d{4}-\d{2}-\d{2}$/.test(effective_from)) ? effective_from : null;
    const uid = req.ctx.perm.userId;
    await query(
      `INSERT INTO commission_agents (user_id, default_rate, active, note, effective_from, created_by, updated_by)
       VALUES ($1,$2,$3,$4,$5,$6,$6)
       ON CONFLICT (user_id) DO UPDATE SET default_rate=$2, active=$3, note=$4, effective_from=$5, updated_by=$6, updated_at=now()`,
      [user_id, default_rate, active === true, note || null, effFrom, uid]);
    await logEvent({ userId: uid, action: 'update', target: `commission_agent:${user_id}`, detail: { default_rate, active, effective_from: effFrom } });
    return { ok: true };
  });

  // ── 기간별 조건(매출/수금 기준 + 율) 저장 (디렉터) — 그 사원의 기간 집합을 통째 교체 ──
  app.post('/api/commission/agents/:uid/periods', { preHandler: [authGuard, requireDirector] }, async (req, reply) => {
    const uid = Number(req.params.uid);
    if (!uid) return reply.code(400).send({ error: 'user_required' });
    const active = req.body && req.body.active === false ? false : true;
    const note = (req.body && req.body.note != null) ? String(req.body.note).slice(0, 500) : null;
    const dir = req.ctx.perm.userId;

    // 비활성(대상 해제): 기간 비우고 commission_agents.active=false.
    if (!active) {
      try {
        await withTx(async (cx) => {
          await cx.query(`DELETE FROM commission_agent_periods WHERE user_id=$1`, [uid]);
          await cx.query(
            `INSERT INTO commission_agents (user_id, default_rate, active, note, created_by, updated_by)
             VALUES ($1,0,false,$2,$3,$3)
             ON CONFLICT (user_id) DO UPDATE SET active=false, note=$2, updated_by=$3, updated_at=now()`,
            [uid, note, dir]);
        });
      } catch (e) { if (e && e.code === '42P01') return reply.code(503).send({ error: 'commission_not_migrated', note: 'npm run migrate(0143)을 실행하세요.' }); throw e; }
      await logEvent({ userId: dir, action: 'update', target: `commission_agent:${uid}`, detail: { active: false } });
      return { ok: true, active: false, periods: [] };
    }

    // 활성: 기간 집합 검증 후 통째 교체.
    const v = validatePeriods((req.body && req.body.periods) || []);
    if (!v.ok) return reply.code(400).send({ error: v.error, note: v.note });
    const mReady = await matchOnReady();
    if (!mReady && v.periods.some((p) => p.match_on === 'payment')) {
      return reply.code(503).send({ error: 'migration_required', note: '수금일 판정을 저장하려면 서버에서 npm run migrate(0250)를 먼저 실행하세요.' });
    }
    try {
      await withTx(async (cx) => {
        await cx.query(
          `INSERT INTO commission_agents (user_id, default_rate, active, note, created_by, updated_by)
           VALUES ($1,$2,true,$3,$4,$4)
           ON CONFLICT (user_id) DO UPDATE SET default_rate=$2, active=true, note=$3, updated_by=$4, updated_at=now()`,
          [uid, v.periods[v.periods.length - 1].rate, note, dir]);
        await cx.query(`DELETE FROM commission_agent_periods WHERE user_id=$1`, [uid]);
        for (const p of v.periods) {
          if (mReady) {
            await cx.query(
              `INSERT INTO commission_agent_periods (user_id, start_date, end_date, basis, rate, match_on, created_by, updated_by)
               VALUES ($1,$2,$3,$4,$5,$6,$7,$7)`,
              [uid, p.start_date, p.end_date, p.basis, p.rate, p.match_on, dir]);
          } else {
            await cx.query(
              `INSERT INTO commission_agent_periods (user_id, start_date, end_date, basis, rate, created_by, updated_by)
               VALUES ($1,$2,$3,$4,$5,$6,$6)`,
              [uid, p.start_date, p.end_date, p.basis, p.rate, dir]);
          }
        }
      });
    } catch (e) { if (e && e.code === '42P01') return reply.code(503).send({ error: 'commission_not_migrated', note: 'npm run migrate(0143)을 실행하세요.' }); throw e; }
    await logEvent({ userId: dir, action: 'update', target: `commission_agent:${uid}`, detail: { active: true, periods: v.periods.length } });
    return { ok: true, active: true, periods: v.periods };
  });

  // ── 팀 커미션 수혜자 (0233) — 그 팀 고객의 매출 커미션을 고객 담당자 대신 이 사람에게 귀속 ──
  //   예) 06_Tele → Maria. 열람: 디렉터·재무·소시오 / 지정: 디렉터.
  app.get('/api/commission/teams', { preHandler: [authGuard, requirePage('commission')] }, async (req, reply) => {
    if (!canSeeAll(req.ctx.perm)) return reply.code(403).send({ error: 'forbidden' });
    const rows = (await query(
      `SELECT t.id, t.name, (to_jsonb(t)->>'commission_user_id')::bigint AS commission_user_id,
              (SELECT COUNT(*) FROM customers c WHERE c.team_id=t.id) AS customer_count
         FROM sales_teams t WHERE t.deleted_at IS NULL ORDER BY t.sort_order, t.name`)).rows;
    const ready = (await query(`SELECT 1 FROM information_schema.columns WHERE table_name='sales_teams' AND column_name='commission_user_id'`)).rows.length > 0;
    const names = {};
    const ids = rows.map((r) => r.commission_user_id).filter(Boolean);
    if (ids.length) for (const u of (await query(`SELECT id, name FROM users WHERE id = ANY($1)`, [ids])).rows) names[String(u.id)] = u.name;
    return {
      migrated: ready,
      items: rows.map((r) => ({
        id: Number(r.id), name: r.name, customer_count: Number(r.customer_count),
        commission_user_id: r.commission_user_id != null ? Number(r.commission_user_id) : null,
        commission_user_name: r.commission_user_id != null ? (names[String(r.commission_user_id)] || null) : null,
      })),
    };
  });

  app.post('/api/commission/teams/:id/beneficiary', { preHandler: [authGuard, requireDirector] }, async (req, reply) => {
    const teamId = Number(req.params.id);
    const raw = req.body ? req.body.user_id : null;
    const userId = raw === null || raw === '' || raw === undefined ? null : Number(raw);
    if (!teamId || (userId !== null && !(userId > 0))) return reply.code(400).send({ error: 'bad_request' });
    if (userId !== null) {
      const u = (await query(`SELECT id FROM users WHERE id=$1 AND deleted_at IS NULL`, [userId])).rows[0];
      if (!u) return reply.code(400).send({ error: 'user_not_found' });
    }
    try {
      const r = await query(`UPDATE sales_teams SET commission_user_id=$2 WHERE id=$1 RETURNING id`, [teamId, userId]);
      if (!r.rows.length) return reply.code(404).send({ error: 'team_not_found' });
    } catch (e) {
      if (e && e.code === '42703') return reply.code(503).send({ error: 'migration_required', note: 'npm run migrate(0233)을 실행하세요.' });
      throw e;
    }
    await logEvent({ userId: req.ctx.perm.userId, action: 'update', target: `sales_team:${teamId}`, detail: { commission_user_id: userId } });
    return { ok: true, team_id: teamId, commission_user_id: userId };
  });

  // ── 내 커미션 조건(기간별 기준·율) — 로그인한 본인만(영업사원 포함) ──
  app.get('/api/commission/my-periods', { preHandler: [authGuard, requirePage('commission')] }, async (req, reply) => {
    const uid = Number(req.ctx.perm.userId);
    let rows;
    try {
      rows = (await query(
        `SELECT id, to_char(start_date,'YYYY-MM-DD') AS start_date, to_char(end_date,'YYYY-MM-DD') AS end_date, basis, rate,
                COALESCE(to_jsonb(cap)->>'match_on','invoice') AS match_on
           FROM commission_agent_periods cap WHERE user_id=$1 ORDER BY start_date`, [uid])).rows;
    } catch (e) { if (e && e.code === '42P01') return { periods: [], not_migrated: true }; throw e; }
    return { periods: rows.map((r) => ({ id: r.id, start_date: r.start_date, end_date: r.end_date || null, basis: r.basis, rate: Number(r.rate), match_on: r.match_on })) };
  });

  // ── 고객별 예외율 지정/삭제 (디렉터) ──
  app.post('/api/commission/customer-rate', { preHandler: [authGuard, requireDirector] }, async (req, reply) => {
    const { user_id, customer_id, rate } = req.body || {};
    if (!user_id || !customer_id) return reply.code(400).send({ error: 'user_customer_required' });
    const uid = req.ctx.perm.userId;
    if (rate == null || rate === '') {
      await query(`DELETE FROM commission_customer_rates WHERE user_id=$1 AND customer_id=$2`, [user_id, customer_id]);
      return { ok: true, removed: true };
    }
    await query(
      `INSERT INTO commission_customer_rates (user_id, customer_id, rate, created_by)
       VALUES ($1,$2,$3,$4)
       ON CONFLICT (user_id, customer_id) DO UPDATE SET rate=$3`,
      [user_id, customer_id, rate, uid]);
    return { ok: true };
  });

  app.get('/api/commission/customer-rates', { preHandler: [authGuard, requireDirector] }, async (req) => {
    const args = []; let cond = '';
    if (req.query.user_id) { args.push(Number(req.query.user_id)); cond = ` WHERE ccr.user_id=$1`; }
    const rows = (await query(
      `SELECT ccr.user_id, ccr.customer_id, ccr.rate, c.name AS customer_name, c.code AS customer_code
         FROM commission_customer_rates ccr JOIN customers c ON c.id=ccr.customer_id${cond}
        ORDER BY c.name`, args)).rows;
    return { items: rows.map((r) => ({ ...r, rate: Number(r.rate) })) };
  });

  // ── 커미션 내역 (영업사원 본인 / 디렉터·재무·소시오 전체·영업사원별) ──
  app.get('/api/commission/overview', { preHandler: [authGuard, requirePage('commission')] }, async (req) => {
    const perm = req.ctx.perm;
    const seeAll = canSeeAll(perm);
    const canPay = PAY_ROLES.includes(perm.role);
    const view = ['customer', 'month', 'all'].includes(req.query.view) ? req.query.view : 'customer';

    const args = [];
    let ownerCond = '';
    if (!seeAll) { args.push(Number(perm.userId)); ownerCond = ` AND ben.uid=$${args.length}`; }
    else if (req.query.agent_id) { args.push(Number(req.query.agent_id)); ownerCond = ` AND ben.uid=$${args.length}`; }

    let rows;
    try {
      rows = (await query(
        `SELECT i.id AS invoice_id, i.sat_no,
              to_char(i.inv_date,'YYYY-MM-DD') AS inv_date, to_char(i.inv_date,'YYYY-MM') AS inv_ym,
              (i.subtotal_mxn - nc.base) AS subtotal_mxn, (i.total_mxn - nc.total) AS total_mxn, nc.base AS nc_base,
              ben.uid AS owner_id, ag.name AS agent_name,
              c.id AS customer_id, c.name AS customer_name, c.code AS customer_code,
              per.basis, per.rate, per.match_on, ccr.rate AS cust_rate, pp.amt AS pp_amt, pp.w AS pp_w, po.rate AS po_rate,
              COALESCE(pa.paid_amount,0) AS paid_amount, pa.last_pay_date,
              cp.paid AS payout_paid, to_char(cp.paid_date,'YYYY-MM-DD') AS payout_paid_date, cp.amount AS payout_amount
         FROM sales_invoices i
         JOIN customers c ON c.id=i.customer_id
         LEFT JOIN commission_payouts cp ON cp.invoice_id=i.id${BENEFICIARY_LATERAL}
         JOIN commission_agents ca ON ca.user_id=ben.uid AND ca.active=true
         JOIN users ag ON ag.id=ben.uid
         LEFT JOIN commission_customer_rates ccr ON ccr.user_id=ben.uid AND ccr.customer_id=i.customer_id${PERIOD_LATERAL}${PAYMODE_LATERAL}${NC_LATERAL}
         LEFT JOIN (
           SELECT spa.invoice_id, SUM(spa.amount) AS paid_amount, to_char(MAX(sp.pay_date),'YYYY-MM-DD') AS last_pay_date
             FROM sales_payment_allocations spa JOIN sales_payments sp ON sp.id=spa.payment_id
            GROUP BY spa.invoice_id
         ) pa ON pa.invoice_id=i.id
        WHERE i.status <> 'deleted'
          AND ${COMMISSION_SCOPE}${ownerCond}
        ORDER BY i.inv_date DESC, i.id DESC`, args)).rows;
    } catch (e) {
      if (e && e.code === '42P01') return { view, is_director: perm.role === 'director', can_pay: canPay, see_all: seeAll, agent_id: null, not_migrated: true, summary: { invoice_count: 0, total_base: 0, total_expected: 0, total_confirmed: 0, total_paid: 0, total_unpaid: 0 }, groups: [], by_agent: null };
      throw e;
    }

    let bmap = {};
    try {
      const brows = (await query(`SELECT settle_ym, status FROM commission_batches`)).rows;
      for (const b of brows) bmap[b.settle_ym] = b.status;
    } catch (e) { if (!(e && e.code === '42P01')) throw e; }

    const lines = rows.map((r) => {
      const c = computeLine(r);
      const paid = r.payout_paid === true;
      if (!paid && !c.relevant) return null; // 수금일 판정인데 적립 0·더 받을 것 없음(기간 전 완납 등)
      // 지급된 라인은 지급 시점 금액(payout_amount)으로 동결(기간 조건 변경에도 불변).
      const confirmedShown = paid && r.payout_amount != null ? Number(r.payout_amount) : c.confirmed;
      const bstatus = c.settleYm ? (bmap[c.settleYm] || 'open') : null;
      return {
        invoice_id: r.invoice_id, sat_no: r.sat_no, inv_date: String(r.inv_date).slice(0, 10),
        agent_id: r.owner_id, agent_name: r.agent_name,
        customer_id: r.customer_id, customer_name: r.customer_name, customer_code: r.customer_code,
        rate: c.rate, base: c.base, nc_base: Number(r.nc_base) || 0, expected: c.expected, confirmed: confirmedShown,
        basis: c.basis, mode: c.mode, recognized: c.recognized, fully_paid: c.fullyPaid,
        accrued: c.accrued, collected_base: c.collected_base, potential: c.potential,
        settle_ym: c.settleYm, batch_status: bstatus,
        due_date: c.settleYm ? nextMonth15(c.settleYm) : null,
        paid, paid_date: r.payout_paid_date ? String(r.payout_paid_date).slice(0, 10) : null,
      };
    }).filter(Boolean);

    const sum = (arr, k) => round2(arr.reduce((s, x) => s + Number(x[k] || 0), 0));
    const summary = {
      invoice_count: lines.length,
      total_base: sum(lines, 'base'),
      total_expected: sum(lines, 'expected'),
      total_confirmed: sum(lines, 'confirmed'),
      total_paid: sum(lines.filter((l) => l.paid), 'confirmed'),
      total_unpaid: round2(sum(lines.filter((l) => l.recognized && !l.paid), 'confirmed')),
    };

    let groups = [];
    if (view === 'customer') {
      const by = {};
      for (const l of lines) {
        const g = (by[l.customer_id] ||= { key: l.customer_id, label: `${l.customer_code || ''} ${l.customer_name}`.trim(), lines: [] });
        g.lines.push(l);
      }
      groups = Object.values(by);
    } else if (view === 'month') {
      const by = {};
      for (const l of lines) {
        const ym = l.inv_date.slice(0, 7);
        const g = (by[ym] ||= { key: ym, label: ym, lines: [] });
        g.lines.push(l);
      }
      groups = Object.values(by).sort((a, b) => b.key.localeCompare(a.key));
    } else {
      groups = [{ key: 'all', label: '전체', lines }];
    }
    groups = groups.map((g) => ({
      key: g.key, label: g.label,
      invoice_count: g.lines.length,
      base: sum(g.lines, 'base'),
      expected: sum(g.lines, 'expected'),
      confirmed: sum(g.lines, 'confirmed'),
      lines: g.lines,
    }));

    let byAgent = null;
    if (seeAll && !req.query.agent_id) {
      const by = {};
      for (const l of lines) {
        const a = (by[l.agent_id] ||= { agent_id: l.agent_id, agent_name: l.agent_name, lines: [] });
        a.lines.push(l);
      }
      byAgent = Object.values(by).map((a) => ({
        agent_id: a.agent_id, agent_name: a.agent_name,
        invoice_count: a.lines.length,
        expected: sum(a.lines, 'expected'),
        confirmed: sum(a.lines, 'confirmed'),
        paid: round2(sum(a.lines.filter((l) => l.paid), 'confirmed')),
        unpaid: round2(sum(a.lines.filter((l) => l.recognized && !l.paid), 'confirmed')),
      }));
    }

    // 지급 후 매출 조정으로 생긴 미정산 차액(한 영업사원 선택 시 / 영업사원 본인)
    const adjAgent = !seeAll ? Number(perm.userId) : (req.query.agent_id ? Number(req.query.agent_id) : 0);
    const adjustments = adjAgent ? await pendingAdjustments(adjAgent) : [];
    summary.adjustment_total = round2(adjustments.reduce((s, a) => s + a.amount, 0));
    return { view, is_director: perm.role === 'director', can_pay: canPay, see_all: seeAll, agent_id: req.query.agent_id ? Number(req.query.agent_id) : null, summary, groups, by_agent: byAgent, adjustments };
  });

  // ── 지급 대상(확정·미지급) 라인 + 합계 (전체열람자 or 본인) ──
  app.get('/api/commission/payable', { preHandler: [authGuard, requirePage('commission')] }, async (req, reply) => {
    const perm = req.ctx.perm;
    const seeAll = canSeeAll(perm);
    const agentId = seeAll ? Number(req.query.agent_id || 0) : Number(perm.userId);
    if (!agentId) return reply.code(400).send({ error: 'agent_required', note: '영업사원을 선택하세요.' });
    if (!seeAll && Number(req.query.agent_id) && Number(req.query.agent_id) !== Number(perm.userId)) {
      return reply.code(403).send({ error: 'forbidden' });
    }
    let lines;
    const settleYm = (/^\d{4}-\d{2}$/.test(req.query.settle_ym || '')) ? req.query.settle_ym : null;
    try { lines = await payableLines(agentId, settleYm); }
    catch (e) { if (e && e.code === '42P01') return { agent_id: agentId, not_migrated: true, lines: [], total: 0 }; throw e; }
    const commissionTotal = round2(lines.reduce((s, l) => s + Number(l.expected || 0), 0));
    // 확정·미지급 성과급(월 1건)도 같은 전표로 지급된다. 커미션 라인 충당 후 남는 금액으로 충당.
    const bonus = settleYm ? await payableBonus(agentId, settleYm) : null;
    // 지급 후 매출 조정 차액(차감은 음수) — 이번 지급에 함께 정산된다.
    const adjustments = await pendingAdjustments(agentId);
    const adjustmentTotal = round2(adjustments.reduce((s, a) => s + a.amount, 0));
    // 0307 소개 커미션(이 사람이 소개자 A) — 같은 전표로 지급
    const referrals = await payableReferralLines(agentId, settleYm);
    const referralTotal = round2(referrals.reduce((s, l) => s + Number(l.amount || 0), 0));
    const referralAdjustments = await pendingReferralAdjustments(agentId);
    const referralAdjustmentTotal = round2(referralAdjustments.reduce((s, a) => s + a.amount, 0));
    const total = round2(commissionTotal + (bonus ? bonus.amount : 0) + adjustmentTotal + referralTotal + referralAdjustmentTotal);
    return {
      agent_id: agentId, settle_ym: settleYm, can_pay: PAY_ROLES.includes(perm.role),
      lines, commission_total: commissionTotal, bonus, adjustments, adjustment_total: adjustmentTotal,
      referrals, referral_total: referralTotal, referral_adjustments: referralAdjustments, referral_adjustment_total: referralAdjustmentTotal,
      total,
    };
  });

  // ── 지급 전표 등록 + 반제(FIFO) + 증빙 (디렉터·재무) ──
  //   0287: 그 사원·그 달에 진행 중인 커미션 지급승인 전자결재 문서가 있으면 여기서는 막는다(문서 기준 현금 지급 → 수령증 업로드로 등록).
  app.post('/api/commission/payments', { preHandler: [authGuard, requirePageEdit('commission')] }, async (req, reply) => {
    const perm = req.ctx.perm; const uid = perm.userId;
    const { agent_id, amount, paid_date, note, evidence } = req.body || {};
    const agentId = Number(agent_id);
    const amt = round2(Number(amount));
    if (!agentId || !(amt > 0)) return reply.code(400).send({ error: 'agent_amount_required' });
    const settleYm = (req.body && /^\d{4}-\d{2}$/.test(req.body.settle_ym || '')) ? req.body.settle_ym : null;
    if (!settleYm) return reply.code(400).send({ error: 'settle_ym_required', note: '지급할 확정 월(반제 완료월)을 지정해야 합니다.' });
    const evi = parseDataUrl(evidence);
    if (!evi) return reply.code(400).send({ error: 'evidence_required', note: '인사 송금 내역(은행 송금증·화면 캡처, 이미지/PDF)을 증빙으로 첨부해야 지급으로 인정됩니다.' });
    const active = await activeApprovalDoc(agentId, settleYm);
    // 2026-11-02h 월 확정 때 지급승인 문서(임시저장)가 자동으로 생기므로, 아직 상신 전(임시저장)이면 송금 지급을 막지 않는다.
    //   송금으로 지급하면 그 임시저장 문서는 같은 트랜잭션에서 삭제(숨김)된다 → 미래자금계획 예정도 빠진다.
    const replaceDraft = active && active.phase === 'draft' && active.doc ? Number(active.doc.id) : null;
    if (active && ['progress', 'approved'].includes(active.phase)) {
      return reply.code(409).send({ error: 'approval_doc_active', doc_no: active.doc.doc_no || null, document_id: active.doc.id,
        note: `이 사원·이 달은 커미션 지급승인 전자결재 문서(${active.doc.doc_no || '임시저장'})로 진행 중입니다. 결재 승인 후 서명된 수령증을 올려 지급하세요.` });
    }
    let prep;
    try { prep = await preparePayment(agentId, amt, settleYm, paid_date); }
    catch (e) { if (e instanceof PayStop) return reply.code(e.status).send(e.body); throw e; }
    const result = await withTx(async (cx) => {
      const r = await writePayment(cx, prep, { uid, note, evi, eviName: req.body?.evi_name });
      if (replaceDraft) {
        const q = cx.query.bind(cx);
        await q(`UPDATE approval_documents SET deleted_at=now(), updated_at=now() WHERE id=$1 AND status='draft' AND deleted_at IS NULL`, [replaceDraft]);
        await q(`DELETE FROM approval_notifications WHERE document_id=$1 AND read_at IS NULL`, [replaceDraft]);
        await q(`INSERT INTO approval_events(document_id, actor_id, action, step_type, detail) VALUES ($1,$2,'delete',NULL,$3)`,
          [replaceDraft, uid, `임시저장 삭제 — 커미션 송금 지급(전표 #${r.paymentId})으로 대체`]);
        await syncApprovalDoc(q, replaceDraft, uid);   // 예정 숨김
      }
      return r;
    });
    return paymentResponse(prep, result, uid, replaceDraft ? { replaced_draft_document_id: replaceDraft } : {});
  });


  // ── 0287 · 커미션 지급승인 전자결재 문서 상태 (디렉터·재무) ──
  //   phase: none · draft · progress · rejected · approved(현금 지급·수령증 대기) · settled · deleted
  app.get('/api/commission/approval-docs', { preHandler: [authGuard, requirePage('commission')] }, async (req, reply) => {
    const perm = req.ctx.perm;
    const agentId = Number(req.query.agent_id || 0);
    // 2026-12-15 영업사원은 본인 문서 상태를 본다(수령증 인쇄·지급 마감은 여전히 재무·디렉터)
    if (!PAY_ROLES.includes(perm.role) && !(agentId && agentId === Number(perm.userId))) return reply.code(403).send({ error: 'forbidden' });
    const settleYm = /^\d{4}-\d{2}$/.test(req.query.settle_ym || '') ? req.query.settle_ym : null;
    if (!agentId || !settleYm) return reply.code(400).send({ error: 'agent_month_required' });
    if (!(await commissionApprovalReady(query))) return { ready: false, phase: 'none', can_create: false, note: 'npm run migrate(0287)을 실행하세요.' };
    const a = await activeApprovalDoc(agentId, settleYm);
    const isDir = perm.role === 'director';
    const out = { ready: true, is_director: isDir, phase: a ? a.phase : 'none', can_create: isDir && canCreateAgain(a ? a.phase : 'none'), doc: null, link: null, lines: [] };
    if (!a) return out;
    out.doc = a.doc ? {
      id: a.doc.id, doc_no: a.doc.doc_no, version: a.doc.version, title: a.doc.title, status: a.doc.status, exec_status: a.doc.exec_status,
      post_status: a.doc.post_status, planned_total: a.doc.planned_total, deleted: !!a.doc.deleted_at, approved_at: a.doc.approved_at, exec_date: a.doc.exec_date,
    } : null;
    out.link = { id: a.link.id, document_id: a.link.document_id, total: a.link.total, snapshot: a.link.snapshot,
      commission_payment_id: a.link.commission_payment_id, settled_at: a.link.settled_at, created_at: a.link.created_at };
    if (a.doc) {
      // 0287c 현금흐름: 회차의 미래자금계획 예정 / 거래등록 실적(수동) 연결 상태
      try {
        const pr = (await query(
          `SELECT p.id, p.status, t.status AS fin, to_char(t.txn_date,'YYYY-MM-DD') AS txn_date, t.amount_mxn
             FROM approval_payments p LEFT JOIN transactions t ON t.id=p.txn_id AND t.deleted_at IS NULL
            WHERE p.document_id=$1 ORDER BY p.seq LIMIT 1`, [a.doc.id])).rows[0];
        out.payment = pr ? { id: Number(pr.id), status: pr.status, fin: pr.fin || null, txn_date: pr.txn_date || null, amount: pr.amount_mxn == null ? null : Number(pr.amount_mxn) } : null;
      } catch (e) { if (!e || !['42P01', '42703'].includes(e.code)) throw e; out.payment = null; }
      // 결재선(수령증의 승인 표시 · 현재 처리자)
      out.lines = (await query(
        `SELECT l.step_order, l.step_type, l.status, l.acted_at, l.pending_at, u.name
           FROM approval_lines l JOIN users u ON u.id=l.user_id WHERE l.document_id=$1 ORDER BY l.step_order, l.id`, [a.doc.id])).rows
        .map((r) => ({ step_order: Number(r.step_order), step_type: r.step_type, status: r.status, acted_at: r.acted_at, pending_at: r.pending_at, name: r.name }));
    }
    return out;
  });

  // ── 2026-12-15 · 커미션 지급 요청 (영업사원 본인 · 외부 커미셔너는 Mauricio) ──
  //   GET  ?agent_id= → 작성할 수 있는 대상 목록 + 그 사람의 반제 완료월별 지급 대상·문서 상태
  //   POST {agent_id, settle_ym} → 기안자 = 요청한 사람으로 임시저장 문서 생성 → 전자결재 화면에서 상신
  //   내역·금액은 시스템 계산값(스냅샷) 고정 — 전자결재에서 고칠 수 없다(approvalRoutes 잠금).
  app.get('/api/commission/requests', { preHandler: [authGuard, requirePage('commission')] }, async (req, reply) => {
    const perm = req.ctx.perm, uid = Number(perm.userId);
    if (!(await commissionApprovalReady(query))) return { ready: false, agents: [], months: [], note: 'npm run migrate(0287)을 실행하세요.' };
    const rev = await approvalReviewerId();
    const isRev = perm.role === 'hr_admin' || (rev != null && rev === uid);
    const all = await requestAgents();
    let agents;
    if (perm.role === 'director') agents = all;
    else {
      agents = isRev ? all.filter((a) => a.is_com) : [];
      const me = all.find((a) => a.id === uid);
      if (me && !me.is_com) agents.unshift(me);
    }
    const qid = Number(req.query.agent_id || 0);
    const agentId = qid || (agents[0] ? agents[0].id : 0);
    const base = { ready: true, is_reviewer: isRev, agents: agents.map((a) => ({ id: a.id, name: a.name, is_com: a.is_com })), agent_id: agentId || null, months: [] };
    if (!agentId) return base;
    const ag = all.find((a) => a.id === agentId);
    const role = requestDrafterRole({ role: perm.role, uid, agentId, agentIsCom: !!(ag && ag.is_com), reviewerId: rev });
    if (!role && !canSeeAll(perm)) return reply.code(403).send({ error: 'forbidden' });
    // 후보 월 = 확정·미지급 줄이 있는 반제 완료월 + 최근 이 사람의 지급승인 문서가 있는 달
    const months = new Set();
    for (const l of await confirmedMonthLines()) if (Number(l.owner_id) === agentId && !l.paid && l.settle_ym) months.add(l.settle_ym);
    for (const r of (await query(`SELECT DISTINCT settle_ym FROM commission_approval_docs WHERE agent_id=$1 AND created_at > now() - interval '200 days'`, [agentId])).rows) months.add(r.settle_ym);
    const today = mxToday();
    for (const ym of [...months].sort().reverse()) {
      const a = await activeApprovalDoc(agentId, ym);
      const phase = a ? a.phase : 'none';
      const snap = canCreateAgain(phase) ? await currentSnapshot(agentId, ym) : null;
      const payable = !!(snap && (snap.lines.length || snap.bonus || (snap.referrals || []).length) && snap.total > 0);
      if (!a && !payable) continue;
      const closed = monthClosed(ym, today);
      const shown = payable ? snap : (a && a.link ? a.link.snapshot : null);
      base.months.push({
        settle_ym: ym, closed, phase, pay_date: nextMonth15(ym),
        total: shown ? Number(shown.total) : 0, invoice_count: shown ? Number(shown.invoice_count || 0) : 0,
        new_payable: payable,                            // 지금 새로 요청할 수 있는 금액이 있음(마감 뒤 추가분 포함)
        doc: a && a.doc ? { id: a.doc.id, doc_no: a.doc.doc_no, status: a.doc.status, deleted: !!a.doc.deleted_at } : null,
        can_create: !!role && closed && canCreateAgain(phase) && payable,
        block: !role ? 'not_drafter' : (!closed ? 'month_open' : (!canCreateAgain(phase) ? 'doc_active' : (!payable ? 'nothing' : null))),
      });
    }
    base.drafter_role = role;
    return base;
  });

  app.post('/api/commission/requests', { preHandler: [authGuard, requirePage('commission')] }, async (req, reply) => {
    const perm = req.ctx.perm, uid = Number(perm.userId);
    const agentId = Number(req.body?.agent_id || 0);
    const settleYm = /^\d{4}-\d{2}$/.test(req.body?.settle_ym || '') ? req.body.settle_ym : null;
    if (!agentId || !settleYm) return reply.code(400).send({ error: 'agent_month_required', note: '대상과 반제 완료월을 선택하세요.' });
    const ag = (await requestAgents()).find((a) => a.id === agentId);
    if (!ag) return reply.code(404).send({ error: 'not_agent', note: '활성 커미션 대상이 아닙니다.' });
    const role = requestDrafterRole({ role: perm.role, uid, agentId, agentIsCom: ag.is_com, reviewerId: await approvalReviewerId() });
    if (!role) {
      return reply.code(403).send({ error: 'not_drafter',
        note: ag.is_com ? '외부 커미셔너의 지급 요청은 검토 담당(Mauricio)이 작성합니다.' : '본인 커미션만 지급 요청을 작성할 수 있습니다.' });
    }
    if (!monthClosed(settleYm)) return reply.code(409).send({ error: 'month_not_closed', note: `${ymLabel(settleYm)}이 아직 끝나지 않았습니다. 다음 달 1일부터 작성할 수 있습니다.` });
    try {
      const r = await createCommissionApprovalDoc(uid, agentId, settleYm);
      return { ...r, drafter_role: role };
    } catch (e) { if (e instanceof PayStop) return reply.code(e.status).send(e.body); throw e; }
  });

  // ── 0287 · 커미션 지급승인 전자문서 생성 (디렉터) ──
  //   확정된 달의 확정·미지급 내역(인보이스 + 성과급 + 지급 후 조정)으로 전자결재 임시저장 문서를 만든다.
  //   내용(대상·기간·고객·인보이스·매출/수금·율·커미션)만 채우고 결재선·참조·나머지는 디렉터가 작성 화면에서 지정해 상신한다.
  app.post('/api/commission/approval-docs', { preHandler: [authGuard, requireDirector] }, async (req, reply) => {
    const uid = Number(req.ctx.perm.userId);
    const agentId = Number(req.body?.agent_id || 0);
    const settleYm = /^\d{4}-\d{2}$/.test(req.body?.settle_ym || '') ? req.body.settle_ym : null;
    try { return await createCommissionApprovalDoc(uid, agentId, settleYm); }
    catch (e) { if (e instanceof PayStop) return reply.code(e.status).send(e.body); throw e; }
  });

  // ── 2026-11-02h · 확정된 달의 지급승인 문서 일괄 생성 (디렉터) — 월 확정 때 자동으로도 실행된다 ──
  app.post('/api/commission/batches/:ym/approval-docs', { preHandler: [authGuard, requireDirector] }, async (req, reply) => {
    const ym = String(req.params.ym || '');
    if (!/^\d{4}-\d{2}$/.test(ym)) return reply.code(400).send({ error: 'bad_ym' });
    if (!(await commissionApprovalReady(query))) return reply.code(503).send({ error: 'migration_required', migration: '0287', note: 'npm run migrate(0287)을 실행하세요.' });
    const b = (await query(`SELECT settle_ym FROM commission_batches WHERE settle_ym=$1`, [ym])).rows[0];
    if (!b) return reply.code(409).send({ error: 'not_confirmed', note: '먼저 그 달을 확정하세요.' });
    const r = await createDocsForMonth(Number(req.ctx.perm.userId), ym);
    return { ok: true, settle_ym: ym, ...r };
  });

  // ── 0287 · 서명된 수령증 업로드 → 커미션 지급 전표(반제) + 전자결재 집행 마감 (디렉터·재무) ──
  //   한 트랜잭션: 지급 전표 등록(FIFO 반제 · 증빙 = 수령증 스캔) + 결재 문서 회차 집행(현금 · 증빙 '수령증') → 사후승인 대기.
  //   결재받은 내역과 지금 지급 대상이 다르면 막는다(승인 후 반제·NC·매출수정으로 바뀐 경우) — 새 문서로 다시 결재.
  app.post('/api/commission/approval-docs/:docId/settle', { preHandler: [authGuard, requirePageEdit('commission')] }, async (req, reply) => {
    const perm = req.ctx.perm; const uid = Number(perm.userId);
    if (!PAY_ROLES.includes(perm.role)) return reply.code(403).send({ error: 'forbidden', note: '디렉터·재무만 지급을 등록할 수 있습니다.' });
    if (!(await commissionApprovalReady(query))) return reply.code(503).send({ error: 'migration_required', migration: '0287' });
    const docId = Number(req.params.docId);
    const link = await linkForDoc(query, docId);
    if (!link) return reply.code(404).send({ error: 'not_found', note: '커미션 지급승인 문서가 아닙니다.' });
    if (link.commission_payment_id) return reply.code(409).send({ error: 'already_settled', payment_id: link.commission_payment_id, note: '이미 수령증으로 지급·마감된 문서입니다.' });
    const curId = await resolveCurrentDoc(query, link.document_id);
    if (curId !== docId) return reply.code(409).send({ error: 'not_current', document_id: curId, note: '재기안된 최신 문서로 처리하세요.' });
    const doc = (await query(`SELECT id, doc_no, status, exec_status, planned_total, deleted_at FROM approval_documents WHERE id=$1`, [docId])).rows[0];
    if (!doc || doc.deleted_at) return reply.code(404).send({ error: 'not_found', note: '삭제된 문서입니다.' });
    if (doc.status !== 'approved') return reply.code(409).send({ error: 'not_approved', note: '결재가 끝난(승인완료) 문서만 지급할 수 있습니다.' });
    if (Math.abs(Number(doc.planned_total) - Number(link.total)) > 0.009) {
      return reply.code(409).send({ error: 'amount_mismatch', note: `결재 금액(${Number(doc.planned_total).toFixed(2)})이 커미션 지급 내역 합계(${Number(link.total).toFixed(2)})와 다릅니다. 문서 금액을 내역 합계로 맞추거나 새 문서를 만드세요.` });
    }
    const pays = (await query(`SELECT status FROM approval_payments WHERE document_id=$1`, [docId])).rows;
    if (doc.exec_status === 'pending' && pays.filter((p) => p.status === 'planned').length !== 1) {
      return reply.code(409).send({ error: 'schedule_not_once', note: '지급 일정이 일시불(1회)이 아닙니다. 커미션 현금 지급은 1회로 처리합니다.' });
    }
    const paidDate = /^\d{4}-\d{2}-\d{2}$/.test(req.body?.paid_date || '') ? req.body.paid_date : null;
    if (!paidDate) return reply.code(400).send({ error: 'paid_date_required', note: '현금 지급일(수령증 서명일)을 입력하세요.' });
    const evi = parseDataUrl(req.body?.evidence);
    if (!evi) return reply.code(400).send({ error: 'evidence_required', note: '서명된 수령증 스캔(이미지/PDF)을 첨부하세요.' });
    const ext = EXT_OF[evi.mime] || 'jpg';
    const fname = `수령증_${doc.doc_no || ('doc' + docId)}_${paidDate}.${ext}`;           // 전자결재 증빙 파일명
    const eviName = `recibo_${doc.doc_no || ('doc' + docId)}_${paidDate}.${ext}`;            // 지급 전표 증빙 파일명(ASCII)
    const dec = decodeApprovalFile(req.body.evidence.replace(/^data:image\/jpg;/, 'data:image/jpeg;'), fname);
    if (!dec.ok) return reply.code(400).send({ error: 'bad_evidence', detail: dec.error, note: '수령증 파일을 읽을 수 없습니다(이미지/PDF · 20MB 이하).' });

    // 결재받은 내역 = 지금 지급 대상?
    const cur = await currentSnapshot(link.agent_id, link.settle_ym);
    const cmp = compareSnapshot(link.snapshot, cur);
    if (!cmp.ok) return reply.code(409).send({ error: 'payable_changed', diffs: cmp.diffs, note: '결재받은 지급 내역과 지금 지급 대상이 다릅니다. 이 문서는 그대로 두고(필요 시 삭제) 커미션 화면에서 새 지급승인 문서를 만드세요.' });
    let prep;
    try { prep = await preparePayment(link.agent_id, round2(link.total), link.settle_ym, paidDate); }
    catch (e) { if (e instanceof PayStop) return reply.code(e.status).send(e.body); throw e; }
    if (prep.allocs.length !== cur.lines.length || (cur.bonus && !prep.bonusPaid) || (prep.refAllocs || []).length !== (cur.referrals || []).length || Math.abs(round2(prep.finalLeftover)) > 0.009) {
      return reply.code(409).send({ error: 'allocation_mismatch', note: '지급 합계로 결재 내역 전부를 충당하지 못했습니다. 커미션 화면을 새로고침한 뒤 다시 시도하세요.' });
    }
    let result;
    try {
      result = await withTx(async (cx) => {
        const q = cx.query.bind(cx);
        const lk = (await q(`SELECT commission_payment_id FROM commission_approval_docs WHERE id=$1 FOR UPDATE`, [link.id])).rows[0];
        if (!lk || lk.commission_payment_id) throw new ApprovalStop('already_settled');
        const w = await writePayment(cx, prep, { uid, note: `전자결재 ${doc.doc_no || ''} · 현금 지급 · 서명 수령증`.trim(), evi, eviName });
        const ex = await executeWithReceipt(q, { docId, uid, amount: round2(link.total), date: prep.payDate,
          memo: `커미션 지급 전표 #${w.paymentId} · ${ymLabel(link.settle_ym)} 반제분`, file: dec });
        await q(`UPDATE commission_approval_docs SET commission_payment_id=$2, settled_document_id=$3, settled_at=now(), settled_by=$4 WHERE id=$1`,
          [link.id, w.paymentId, docId, uid]);
        return { ...w, executed: ex.executed, finished: ex.finished, file_id: ex.file_id };
      });
    } catch (e) {
      if (e instanceof ApprovalStop) {
        const why = { already_settled: '이미 지급·마감된 문서입니다.', bad_state: '문서 상태가 바뀌었습니다(승인완료·집행대기 아님). 새로고침하세요.', not_found: '문서를 찾을 수 없습니다.' };
        return reply.code(409).send({ error: e.code, ...(e.extra || {}), note: why[e.code] || '문서를 마감할 수 없습니다.' });
      }
      throw e;
    }
    return paymentResponse(prep, { paymentId: result.paymentId }, uid, {
      document_id: docId, doc_no: doc.doc_no, approval_executed: result.executed, approval_finished: result.finished, receipt_file_id: result.file_id,
    });
  });

  // ── 지급 전표 목록 (전체열람자 or 본인) — 증빙 데이터 제외 ──
  app.get('/api/commission/payments', { preHandler: [authGuard, requirePage('commission')] }, async (req, reply) => {
    const perm = req.ctx.perm; const seeAll = canSeeAll(perm);
    const args = []; let cond = '';
    if (!seeAll) { args.push(Number(perm.userId)); cond = ` AND p.agent_id=$${args.length}`; }
    else if (req.query.agent_id) { args.push(Number(req.query.agent_id)); cond = ` AND p.agent_id=$${args.length}`; }
    let rows;
    try {
      rows = (await query(
        `SELECT p.id, p.agent_id, ag.name AS agent_name, p.amount, p.settled,
                to_char(p.paid_date,'YYYY-MM-DD') AS paid_date, p.note,
                p.evi_name, p.evi_mime, p.created_at,
                (SELECT COUNT(*) FROM commission_payment_allocations a WHERE a.payment_id=p.id) AS alloc_count
           FROM commission_payments p JOIN users ag ON ag.id=p.agent_id
          WHERE 1=1${cond}
          ORDER BY p.paid_date DESC, p.id DESC`, args)).rows;
    } catch (e) {
      if (e && e.code === '42P01') return { items: [], not_migrated: true };
      throw e;
    }
    return {
      items: rows.map((r) => ({
        id: r.id, agent_id: r.agent_id, agent_name: r.agent_name,
        amount: Number(r.amount), settled: Number(r.settled),
        paid_date: String(r.paid_date).slice(0, 10), note: r.note || null,
        evi_name: r.evi_name || null, has_evidence: !!r.evi_mime, evi_mime: r.evi_mime || null,
        alloc_count: Number(r.alloc_count), created_at: r.created_at,
      })),
    };
  });

  // ── 증빙 파일 열람 (전체열람자 or 본인 전표) — 인증헤더 fetch ──
  app.get('/api/commission/payments/:id/evidence', { preHandler: [authGuard, requirePage('commission')] }, async (req, reply) => {
    const perm = req.ctx.perm; const id = Number(req.params.id);
    const r = (await query(`SELECT agent_id, evi_mime, evi_data, evi_name FROM commission_payments WHERE id=$1`, [id])).rows[0];
    if (!r) return reply.code(404).send({ error: 'not_found' });
    if (!canSeeAll(perm) && Number(r.agent_id) !== Number(perm.userId)) return reply.code(403).send({ error: 'forbidden' });
    const buf = Buffer.from(r.evi_data, 'base64');
    reply.header('Content-Type', r.evi_mime || 'application/octet-stream');
    // 0287: 파일명에 한글 등 비 ASCII 가 있으면 헤더 오류(500) → ASCII 대체명 + RFC 5987 원래 이름
    const fn = String(r.evi_name || ('evidence-' + id)).replace(/["\r\n]/g, '');
    const ascii = fn.replace(/[^\x20-\x7E]/g, '_');
    reply.header('Content-Disposition', `inline; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(fn)}`);
    return reply.send(buf);
  });

  // ── 월별 지급 배치 목록 (반제 완료월 단위) — canSeeAll ──
  app.get('/api/commission/batches', { preHandler: [authGuard, requirePage('commission')] }, async (req, reply) => {
    if (!canSeeAll(req.ctx.perm)) return reply.code(403).send({ error: 'forbidden' });
    let months, batches, agentRows = [], names = {};
    try {
      const allLines = await confirmedMonthLines();
      months = summarizeByMonth(allLines);
      agentRows = summarizeByMonthAgent(allLines);
      const ids = [...new Set(agentRows.map((a) => a.agent_id))];
      if (ids.length) for (const u of (await query(`SELECT id, name FROM users WHERE id = ANY($1::bigint[])`, [ids])).rows) names[String(u.id)] = u.name;
      // pay_date 는 DATE — node-pg 가 Date 객체로 주면 화면에서 "Sat Aug 15" 로 깨지므로 문자열로 고정.
      batches = (await query(`SELECT settle_ym, status, to_char(pay_date,'YYYY-MM-DD') AS pay_date, total_amount, agent_count, confirmed_at, handed_at, handed_note FROM commission_batches`)).rows;
    } catch (e) {
      if (e && e.code === '42P01') return { items: [], not_migrated: true };
      throw e;
    }
    const bmap = {};
    for (const b of batches) bmap[b.settle_ym] = b;
    const items = months.map((m) => {
      const b = bmap[m.settle_ym];
      const allPaid = m.confirmed > 0 && m.unpaid <= 0.001;
      const status = !b ? 'open' : (allPaid ? 'paid' : b.status); // open=집계중(미확정)
      return {
        settle_ym: m.settle_ym, confirmed: m.confirmed, paid: m.paid, unpaid: m.unpaid, agent_count: m.agent_count,
        status, pay_date: b ? (b.pay_date ? String(b.pay_date).slice(0, 10) : null) : nextMonth15(m.settle_ym),
        confirmed_at: b && b.confirmed_at ? b.confirmed_at : null,
        handed_at: b && b.handed_at ? b.handed_at : null,
        handed_note: b ? (b.handed_note || null) : null,
        by_agent: agentRows.filter((a) => a.settle_ym === m.settle_ym)
          .map((a) => ({ agent_id: a.agent_id, agent_name: names[String(a.agent_id)] || ('#' + a.agent_id), count: a.count, confirmed: a.confirmed, paid: a.paid, unpaid: a.unpaid }))
          .sort((x, y) => String(x.agent_name).localeCompare(String(y.agent_name))),
      };
    });
    // 사원별 지급승인 전자결재 문서 상태 (2026-11-02h)
    const docReady = await commissionApprovalReady(query);
    if (docReady) {
      for (const m of items) {
        if (!['confirmed', 'handed', 'paid'].includes(m.status)) continue;
        for (const a of m.by_agent) {
          const d = await activeApprovalDoc(a.agent_id, m.settle_ym);
          a.approval = d ? { phase: d.phase, document_id: d.doc ? d.doc.id : Number(d.link.document_id), doc_no: d.doc ? d.doc.doc_no : null, status: d.doc ? d.doc.status : null } : { phase: 'none' };
        }
      }
    }
    return { items, approval_ready: docReady, can_confirm: req.ctx.perm.role === 'director', can_hand: PAY_ROLES.includes(req.ctx.perm.role) };
  });

  // ── 월 확정 (디렉터) — 제외/조정 없음. 그 달 확정 커미션을 스냅샷으로 잠금 ──
  app.post('/api/commission/batches/:ym/confirm', { preHandler: [authGuard, requireDirector] }, async (req, reply) => {
    const ym = String(req.params.ym || '');
    if (!/^\d{4}-\d{2}$/.test(ym)) return reply.code(400).send({ error: 'bad_ym' });
    const uid = req.ctx.perm.userId;
    let months;
    try { months = summarizeByMonth(await confirmedMonthLines()); }
    catch (e) { if (e && e.code === '42P01') return reply.code(503).send({ error: 'commission_not_migrated' }); throw e; }
    const m = months.find((x) => x.settle_ym === ym);
    if (!m || m.confirmed <= 0) return reply.code(409).send({ error: 'nothing_to_confirm', note: '확정할 커미션(반제 완료분)이 없는 달입니다.' });
    const exists = (await query(`SELECT settle_ym FROM commission_batches WHERE settle_ym=$1`, [ym])).rows[0];
    if (exists) return reply.code(409).send({ error: 'already_confirmed', note: '이미 확정된 달입니다. (확정 취소는 없습니다)' });
    await query(
      `INSERT INTO commission_batches (settle_ym, status, pay_date, total_amount, agent_count, confirmed_by, confirmed_at)
       VALUES ($1,'confirmed',$2,$3,$4,$5,now())`,
      [ym, nextMonth15(ym), m.confirmed, m.agent_count, uid]);
    // 같은 시점에 그 달의 성과급도 스냅샷으로 동결(목표·실적·달성률·금액). 테이블 없으면 건너뜀.
    let bonusSnap = { skipped: true, count: 0 };
    try { bonusSnap = await snapshotBonusForMonth(ym, uid); } catch (e) { if (app.log && app.log.warn) app.log.warn({ err: e }, 'bonus snapshot failed'); }
    await logEvent({ userId: uid, action: 'confirm', target: `commission_batch:${ym}`, detail: { total: m.confirmed, agents: m.agent_count, bonus_snapshots: bonusSnap.count } });
    // 2026-11-02h 디렉터 결정: 확정(승인)하면 사원별 지급승인 전자결재 문서(임시저장)가 자동으로 만들어진다.
    //   문서 생성이 실패해도 확정은 유지(결과에 failed 로 알림 · 월별 지급 배치의 「결재문서 생성」으로 재시도).
    // 2026-12-15: 지급승인 문서는 영업사원 본인(외부 커미셔너는 Mauricio)이 작성·상신한다 → 확정 때 자동 생성하지 않음.
    const docs = { created: [], skipped: [], failed: [], self_request: true };
    return { ok: true, settle_ym: ym, total_amount: m.confirmed, agent_count: m.agent_count, pay_date: nextMonth15(ym), bonus_snapshots: bonusSnap.count, approval_docs: docs };
  });

  // ── 인사 전달 기록 (재무·디렉터) — 넘긴 시점 + 로그 ──
  app.post('/api/commission/batches/:ym/hand-off', { preHandler: [authGuard, requirePageEdit('commission')] }, async (req, reply) => {
    const ym = String(req.params.ym || '');
    if (!/^\d{4}-\d{2}$/.test(ym)) return reply.code(400).send({ error: 'bad_ym' });
    const uid = req.ctx.perm.userId;
    const note = (req.body && req.body.note) ? String(req.body.note).slice(0, 500) : null;
    let b;
    try { b = (await query(`SELECT settle_ym, status FROM commission_batches WHERE settle_ym=$1`, [ym])).rows[0]; }
    catch (e) { if (e && e.code === '42P01') return reply.code(503).send({ error: 'commission_not_migrated' }); throw e; }
    if (!b) return reply.code(409).send({ error: 'not_confirmed', note: '먼저 디렉터가 그 달을 확정해야 합니다.' });
    if (b.status === 'handed') return reply.code(409).send({ error: 'already_handed', note: '이미 인사 전달이 기록된 달입니다.' });
    await query(`UPDATE commission_batches SET status='handed', handed_by=$2, handed_at=now(), handed_note=$3 WHERE settle_ym=$1`, [ym, uid, note]);
    await logEvent({ userId: uid, action: 'hand_off', target: `commission_batch:${ym}`, detail: { note } });
    return { ok: true, settle_ym: ym, handed_at: new Date().toISOString() };
  });

  // ── 2026-11-02 · 월별 인보이스·커미션 조회 ─────────────────────────────
  //   ① 대상 → 월  ② 월 → 대상(중복 선택).  월 = 인보이스 발행월(매출월).
  //   열람: 디렉터·재무·소시오 = 전체 / 그 외(영업사원) = 본인만(agent_ids 무시).
  app.get('/api/commission/monthly-index', { preHandler: [authGuard, requirePage('commission')] }, async (req) => {
    const perm = req.ctx.perm;
    const seeAll = canSeeAll(perm);
    const owners = seeAll ? null : [Number(perm.userId)];
    let rows, bmap, agents;
    try {
      rows = await monthlyRows({ owners, ym: null, withQty: false });
      bmap = await batchPayDates();
      agents = (await query(
        `SELECT ca.user_id, u.name, t.name AS team_name
           FROM commission_agents ca
           JOIN users u ON u.id=ca.user_id
           LEFT JOIN sales_teams t ON t.id=u.team_id
          WHERE ca.active=true AND u.deleted_at IS NULL
          ORDER BY t.sort_order NULLS LAST, u.name`)).rows;
    } catch (e) {
      if (e && e.code === '42P01') return { see_all: seeAll, not_migrated: true, agents: [], cells: [] };
      throw e;
    }
    const lines = rows.map((r) => monthlyLine(r, bmap)).filter(Boolean);
    const cells = summarizeAgentMonths(lines);
    // 대상 목록: 활성 커미션 대상 + (지급 동결 등으로) 실적이 있는 사람. 영업사원은 본인만.
    const names = {};
    for (const l of lines) names[String(l.agent_id)] = l.agent_name;
    let list = agents.map((a) => ({ agent_id: Number(a.user_id), agent_name: a.name, team_name: a.team_name || null }));
    for (const id of Object.keys(names)) if (!list.some((a) => String(a.agent_id) === id)) list.push({ agent_id: Number(id), agent_name: names[id], team_name: null });
    if (!seeAll) list = list.filter((a) => a.agent_id === Number(perm.userId));
    return { see_all: seeAll, me: Number(perm.userId), agents: list, cells };
  });

  app.get('/api/commission/monthly-invoices', { preHandler: [authGuard, requirePage('commission')] }, async (req, reply) => {
    const perm = req.ctx.perm;
    const seeAll = canSeeAll(perm);
    const ym = /^\d{4}-\d{2}$/.test(req.query.ym || '') ? req.query.ym : null;
    if (!ym) return reply.code(400).send({ error: 'ym_required', note: '월을 선택하세요.' });
    let owners;
    if (seeAll) {
      owners = String(req.query.agent_ids || '').split(',').map(Number).filter((n) => n > 0);
      if (!owners.length) return reply.code(400).send({ error: 'agents_required', note: '대상을 한 명 이상 선택하세요.' });
    } else owners = [Number(perm.userId)];
    let rows, bmap;
    try {
      rows = await monthlyRows({ owners, ym, withQty: true });
      bmap = await batchPayDates();
    } catch (e) {
      if (e && e.code === '42P01') return { ym, not_migrated: true, lines: [], totals: null };
      throw e;
    }
    const lines = rows.map((r) => monthlyLine(r, bmap)).filter(Boolean);
    const sum = (k) => round2(lines.reduce((s, l) => s + Number(l[k] || 0), 0));
    const totals = {
      invoice_count: lines.length,
      qty: round2(lines.reduce((s, l) => s + Number(l.qty || 0), 0)),
      subtotal: sum('subtotal'), iva: sum('iva'), total: sum('total'), nc_base: sum('nc_base'),
      commission: sum('commission'),
      commission_paid: round2(lines.filter((l) => l.status === 'paid').reduce((s, l) => s + l.commission, 0)),
      commission_confirmed: round2(lines.filter((l) => l.status === 'confirmed').reduce((s, l) => s + l.commission, 0)),
      commission_expected: round2(lines.filter((l) => l.status === 'expected').reduce((s, l) => s + l.commission, 0)),
      commission_now: sum('commission_now'), commission_pending: sum('commission_pending'),
      commission_accrued_waiting: round2(lines.filter((l) => l.status === 'expected').reduce((s, l) => s + l.commission_now, 0)),
      pending_count: lines.filter((l) => l.commission_pending > 0).length,
      pending_balance: round2(lines.filter((l) => l.commission_pending > 0).reduce((s, l) => s + l.balance, 0)),
    };
    return { ym, agent_ids: owners, see_all: seeAll, lines, totals };
  });

  // ── (레거시) 인보이스별 단건 지급 처리 (디렉터) — 증빙 없는 빠른 마킹. 신규는 전표(payments) 사용 ──
  app.post('/api/commission/payout/:invoiceId/pay', { preHandler: [authGuard, requireDirector] }, async (req, reply) => {
    const invoiceId = Number(req.params.invoiceId);
    const uid = req.ctx.perm.userId;
    const paidDate = req.body?.paid_date || new Date().toISOString().slice(0, 10);
    const r = (await query(
      `SELECT i.id, ben.uid AS owner_id, (i.subtotal_mxn - nc.base) AS subtotal_mxn, (i.total_mxn - nc.total) AS total_mxn,
              to_char(i.inv_date,'YYYY-MM') AS inv_ym,
              per.basis, per.rate, per.match_on, ccr.rate AS cust_rate, pp.amt AS pp_amt, pp.w AS pp_w, po.rate AS po_rate,
              COALESCE(pa.paid_amount,0) AS paid_amount, pa.last_pay_date
         FROM sales_invoices i
         JOIN customers c ON c.id=i.customer_id
         LEFT JOIN commission_payouts cp ON cp.invoice_id=i.id${BENEFICIARY_LATERAL}
         JOIN commission_agents ca ON ca.user_id=ben.uid AND ca.active=true
         LEFT JOIN commission_customer_rates ccr ON ccr.user_id=ben.uid AND ccr.customer_id=i.customer_id${PERIOD_LATERAL}${PAYMODE_LATERAL}${NC_LATERAL}
         LEFT JOIN (
           SELECT spa.invoice_id, SUM(spa.amount) AS paid_amount, to_char(MAX(sp.pay_date),'YYYY-MM-DD') AS last_pay_date
             FROM sales_payment_allocations spa JOIN sales_payments sp ON sp.id=spa.payment_id
            GROUP BY spa.invoice_id
         ) pa ON pa.invoice_id=i.id
        WHERE i.id=$1
          AND ${COMMISSION_SCOPE}`, [invoiceId])).rows[0];
    if (!r) return reply.code(404).send({ error: 'not_found', note: '커미션 대상이 아니거나(해당 발행일을 덮는 기간 없음) 인보이스를 찾을 수 없습니다.' });
    const c = computeLine(r);
    if (!c.relevant) return reply.code(404).send({ error: 'not_found', note: '커미션 대상이 아닙니다(수금일 판정 기간 안에 수금된 금액이 없음).' });
    if (!c.recognized) return reply.code(409).send({ error: 'not_settled', note: c.basis === 'collection' ? '반제(완납) 완료 후에 확정 커미션을 지급 처리할 수 있습니다.' : '커미션 확정 대상이 아닙니다.' });
    const amount = c.confirmed;
    const settleYm = c.settleYm;
    await query(
      `INSERT INTO commission_payouts (invoice_id, agent_id, amount, settle_ym, due_date, paid, paid_date, created_by, updated_by)
       VALUES ($1,$2,$3,$4,$5,true,$6,$7,$7)
       ON CONFLICT (invoice_id) DO UPDATE SET amount=$3, settle_ym=$4, due_date=$5, paid=true, paid_date=$6, updated_by=$7, updated_at=now()`,
      [invoiceId, r.owner_id, amount, settleYm, nextMonth15(settleYm), paidDate, uid]);
    if (await payoutBaseReady()) await query(`UPDATE commission_payouts SET base_mxn=$2 WHERE invoice_id=$1`, [invoiceId, c.base]);
    await logEvent({ userId: uid, action: 'update', target: `commission_payout:${invoiceId}`, detail: { paid: true, amount } });
    return { ok: true, amount };
  });
}
