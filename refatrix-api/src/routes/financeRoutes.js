import { accAmtSql, signedAccAmtSql } from '../accAmount.js';
import { query, withTx } from '../db.js';
import { authGuard, requirePage, requireDirector } from '../middleware/authGuard.js';
import { pageAllowed } from '../permissions.js';
import { allowedAccountIds, allowedDetailAccountIds, canViewAccount, canViewDetail, canOperateAccount, blockedDetailAccountIds } from '../accountScope.js';
import { visibleTeamIds, canViewTeam } from '../teams.js';
import { logEvent } from '../audit.js';
import { getUsdMxnRate, getUsdKrwRate, getFxHistory, getRateForDate, getFxRange, ensureFxHistory, fxMinDate, getUsdRatesOn, banxicoEnabled, syncBanxico } from '../fx.js';
import { allocateOldestFirst, validateAllocations } from '../settlement.js';
import { nextReceiptNo } from '../receiptNo.js';   // 영수증 번호 다음번호 제안(순수 함수)
import { attachBalanceAfter } from '../txnBalance.js';   // 거래목록 「거래 후 잔고」(2026-09-30)
import { validateTxnFileDataUrl, cleanFileName, txnVisibleTo, canAttachTxnFile, canDeleteTxnFile, TXN_FILE_MAX_PER_TXN } from '../txnFiles.js';   // 거래 영수증 파일(0230)
import { moveReady } from './txnMoveRoutes.js';   // 0383 거래 구분
import { RESERVED_CATS, sanitizeGeneralMeta, planSat } from '../txnMove.js';
import { syncApprovalByTxn, syncApprovalDoc, approvalCloseLock, approvalPlanLock, approvalLinksForTxns, approvalOptions, lockPaymentForLink, approvalFinReady, APPROVAL_MEMO_PREFIX } from '../approvalFinance.js';   // 0258 전자결재 연동

// ===== 거래 영수증 파일 테이블(0230) 준비 여부 — 반쪽 배포 안전장치 =====
//   백엔드를 올리고 `npm run migrate` 를 아직 안 돌렸어도 거래목록이 500 으로 깨지면 안 된다.
//   테이블이 없으면 목록은 file_count 없이(0) 돌고, 파일 API 는 503 migration_required 로 답한다.
//   30초마다 다시 확인하므로 마이그레이션 직후 재시작 없이 켜진다.
let _txnFilesReady = { at: 0, ok: false };
export async function txnFilesReady(q = query) {
  const now = Date.now();
  if (_txnFilesReady.ok) return true;                                    // 한 번 생기면 계속 있다
  if (_txnFilesReady.at && now - _txnFilesReady.at < 30000) return false; // 없다고 본 지 30초 안
  try {
    const r = await q(`SELECT to_regclass('public.transaction_files') IS NOT NULL AS ok`);
    _txnFilesReady = { at: now, ok: !!(r.rows[0] && r.rows[0].ok) };
  } catch (_) { _txnFilesReady = { at: now, ok: false }; }
  return _txnFilesReady.ok;
}
export function _resetTxnFilesReady() { _txnFilesReady = { at: 0, ok: false }; }   // 테스트용

// 0258 거래가 바뀐 뒤 연결된 전자결재 문서를 맞춘다(실패해도 거래 처리는 유지 — 로그만).
async function afterTxnChange(txnId, userId) {
  try { await withTx((c) => syncApprovalByTxn(c.query.bind(c), Number(txnId), userId)); }
  catch (e) { console.error('[approval-sync]', txnId, e && e.message); }
}
// 0258 전자결재 연결 거래인가(예정 행) — 금액·날짜는 전자결재가 정한다
async function approvalLinkedPlan(txnId) {
  if (!(await approvalFinReady(query))) return false;
  return (await query(`SELECT 1 FROM approval_payments WHERE txn_id=$1`, [txnId])).rows.length > 0;
}

// 운반비 인보이스 균등 분할(순수) — n등분하되 마지막 항이 반올림 잔액을 흡수해 합계 = total 보장.
//   예: splitEqual(100, 3) → [33.33, 33.33, 33.34]
export function splitEqual(total, n) {
  const t = Math.round((Number(total) + Number.EPSILON) * 100) / 100;
  if (!(n >= 1)) return [];
  const per = Math.round(t / n * 100) / 100;
  const parts = Array.from({ length: n }, () => per);
  parts[n - 1] = Math.round((t - per * (n - 1)) * 100) / 100;
  return parts;
}

// ===== 운반비(6160) 고객·인보이스 태그 — 등록 이후 경로(수정·수정요청 승인·예정 지급확인) 공용 (fin-1013fr) =====
//   거래등록(POST)만 태그를 받던 탓에, 계정을 운반비로 「수정」하거나 전자결재 예정을 「지급 확인」할 때는
//   인보이스를 고를 수 없었다. 같은 규칙을 이 두 함수로 공유한다.
export const FREIGHT_OUT_CODE = '6160';
// body 에 customer_id / freight_invoice_ids 키가 있으면 검증해 { set:true, customerId, invRows },
// 키가 없으면 { set:false }(기존 태그 유지), 잘못된 값이면 { error }.
//   인보이스를 고르면 고객은 자동 확정(한 고객이면 그 고객, 여러 고객 혼적이면 NULL — 배분행이 고객별로 든다).
export async function parseFreightTag(q, b) {
  b = b || {};
  if (!('customer_id' in b) && !('freight_invoice_ids' in b)) return { set: false };
  let customerId = null;
  if (b.customer_id != null && b.customer_id !== '') {
    customerId = Number(b.customer_id);
    if (!Number.isInteger(customerId) || customerId <= 0) return { error: 'bad_customer' };
    const cu = await q(`SELECT id FROM customers WHERE id=$1 AND deleted_at IS NULL`, [customerId]);
    if (!cu.rows.length) return { error: 'bad_customer' };
  }
  let invRows = [];
  if (Array.isArray(b.freight_invoice_ids) && b.freight_invoice_ids.length) {
    const ids = [...new Set(b.freight_invoice_ids.map(Number))];
    if (ids.length > 50 || ids.some((x) => !Number.isInteger(x) || x <= 0)) return { error: 'bad_invoice' };
    invRows = (await q(
      `SELECT id, customer_id FROM sales_invoices WHERE id = ANY($1) AND status='posted' AND deleted_at IS NULL`,
      [ids])).rows.map((i) => ({ id: Number(i.id), customer_id: Number(i.customer_id) }));
    if (invRows.length !== ids.length) return { error: 'bad_invoice' };
    invRows.sort((a, c) => ids.indexOf(a.id) - ids.indexOf(c.id));   // 고른 순서 유지(마지막 건이 반올림 흡수)
    const custSet = new Set(invRows.map((i) => i.customer_id));
    customerId = custSet.size === 1 ? [...custSet][0] : null;
  }
  return { set: true, customerId, invRows };
}
// 거래 1건의 운반비 태그를 최종 상태로 맞춘다(같은 트랜잭션의 q 로 호출).
//   · 최종 계정이 6160 이 아니고 (이번에 태그를 보냈거나 원래 6160 이었으면) → 고객 태그·배분행 제거
//   · 6160 + 태그를 보냄 → 배분행 교체(금액 균등 분할) + 고객 태그 갱신
//   · 6160 + 태그 없음 → 기존 배분행을 새 금액으로 균등 재분할(합계 = 거래금액 유지)
export async function syncFreightTag(q, txnId, { categoryCode, prevCategoryCode, amountMxn, tag }) {
  const isFreight = categoryCode === FREIGHT_OUT_CODE;
  if (!isFreight) {
    if ((tag && tag.set) || prevCategoryCode === FREIGHT_OUT_CODE) {
      await q(`DELETE FROM transaction_freight_allocations WHERE transaction_id=$1`, [txnId]);
      await q(`UPDATE transactions SET customer_id=NULL WHERE id=$1 AND customer_id IS NOT NULL`, [txnId]);
    }
    return { allocations: 0 };
  }
  if (tag && tag.set) {
    await q(`DELETE FROM transaction_freight_allocations WHERE transaction_id=$1`, [txnId]);
    await q(`UPDATE transactions SET customer_id=$1 WHERE id=$2`, [tag.customerId, txnId]);
    const parts = splitEqual(amountMxn, tag.invRows.length);
    for (let i = 0; i < tag.invRows.length; i++) {
      await q(
        `INSERT INTO transaction_freight_allocations (transaction_id, sales_invoice_id, customer_id, amount_mxn)
         VALUES ($1,$2,$3,$4)`,
        [txnId, tag.invRows[i].id, tag.invRows[i].customer_id, parts[i]]);
    }
    return { allocations: tag.invRows.length };
  }
  const allocIds = (await q(
    `SELECT id FROM transaction_freight_allocations WHERE transaction_id=$1 ORDER BY id`, [txnId])).rows;
  if (allocIds.length) {
    const parts = splitEqual(amountMxn, allocIds.length);
    for (let i = 0; i < allocIds.length; i++) {
      await q(`UPDATE transaction_freight_allocations SET amount_mxn=$1 WHERE id=$2`, [parts[i], allocIds[i].id]);
    }
  }
  return { allocations: allocIds.length };
}
import { validateReceiptDataUrl, AR_PAID_EPS, arIsPaid, arIsOpen, AR_SETTLED_SQL } from '../ar.js';
import { expandRule, expandBetween, occurrenceExists, occurrenceDuplicated, sigKey, runningRuleIds, isSupersededRecurringPlan } from '../recurring.js';
import { aggregateCashflow, planVsActual, planVsActualByCategory, computeOverdue, latePaymentHistory, monthBreakdown, calendarArApByDay, bucketKey, planNetBefore, monthForecastByCategory, accountFundingPlan } from '../cashflow.js';
import { repGuardForPayment, repGuardForAllocation } from '../cfdiService.js';   // 0371 · REP 가 나간 입금·반제는 REP 취소 전 삭제 불가

const RECUR_HORIZON_MONTHS = 12;     // 최초 생성 기본 개월수
const RECUR_MAX_MONTHS = 24;         // 오늘 기준 생성 가능한 최대 미래(상한)

// 인보이스 「완납일」 조인(AR_SETTLED_SQL)은 2026-09-04 부터 src/ar.js 로 옮겨 공용한다.
//   고객 화면의 월별 거래 요약도 같은 정의를 쓰기 위함 — 정의는 ar.js 주석 참조.

// 미배분 입금(통지) 잔여 허용치 — 이 금액 미만이 남으면 "잔여 없음"으로 보고 통지를 닫는다.
// 화면 금액이 정수 페소로 반올림 표시되므로 0.5 미만(=화면상 0)은 잔여로 남기지 않는다.
// (인보이스 완납 판정의 AR_PAID_EPS 와 같은 취지·같은 값)
export const BD_REMAIN_EPS = AR_PAID_EPS;

// 인보이스 「매출 입금예정」(AR plan 거래) 을 현재 미수 잔액에 맞춘다.
//   인보이스 발행 시 총액으로 만들어지는 plan 거래(kind='invoice', status='plan', 계좌 미지정)는
//   지금까지 반제해도 줄지 않아, **완납된 인보이스의 수금예정이 거래목록에 그대로 남아 있었다**
//   (예: RECAR folio 31 완납인데 24,004.53 예정이 계속 표시 — 디렉터 보고 2026-09-01).
//   /api/cashflow 는 조회 시점에 보정했지만(2026-08-06) 거래목록·예정 내역은 원본을 보여주므로
//   "완납인데 돈이 떠 있는" 것처럼 읽혔다. 이제 반제/취소 때마다 원본을 맞춘다.
//
//   · 잔액 < AR_PLAN_EPS  → 예정을 **소프트 삭제**(deleted_at). 반제를 되돌리면 다시 살아난다.
//   · 잔액이 남으면       → 예정 금액을 **잔액으로** 갱신(삭제됐던 건 되살림).
//   ※ 소프트 삭제라 sales_invoices.txn_id FK 는 그대로. plan_amount 는 건드리지 않는다
//     (AR 예정은 애초에 plan_amount 가 NULL 이라 계획대비실적 계획선에 잡히지 않는다 — 영향 없음).
const AR_PLAN_EPS = AR_PAID_EPS;   // 완납 판정과 **같은 상수**(화면 표시 반올림 기준)
export async function syncArPlanTxn(c, invoiceId) {
  const invId = Number(invoiceId);
  if (!Number.isInteger(invId) || invId <= 0) return null;
  const inv = (await c.query(
    `SELECT si.id, si.total_mxn, si.status, si.deleted_at, COALESCE(pa.paid,0) AS paid
       FROM sales_invoices si
       LEFT JOIN (SELECT invoice_id, SUM(amount) AS paid FROM sales_payment_allocations WHERE invoice_id=$1 GROUP BY invoice_id) pa
              ON pa.invoice_id=si.id
      WHERE si.id=$1`, [invId])).rows[0];
  if (!inv) return null;
  const live = inv.status === 'posted' && inv.deleted_at == null;
  const outstanding = live ? r2(Number(inv.total_mxn) - Number(inv.paid)) : 0;
  const plan = (await c.query(
    `SELECT id, deleted_at FROM transactions
      WHERE sales_invoice_id=$1 AND status='plan' AND kind='invoice'
      ORDER BY id LIMIT 1`, [invId])).rows[0];
  if (!plan) return null;
  if (outstanding < AR_PLAN_EPS) {
    if (plan.deleted_at == null) {
      await c.query(`UPDATE transactions SET deleted_at=now() WHERE id=$1 AND deleted_at IS NULL`, [plan.id]);
      return { invoice_id: invId, plan_id: Number(plan.id), action: 'closed', outstanding };
    }
    return { invoice_id: invId, plan_id: Number(plan.id), action: 'already_closed', outstanding };
  }
  await c.query(
    `UPDATE transactions SET amount=$1, amount_mxn=$1, deleted_at=NULL WHERE id=$2`, [outstanding, plan.id]);
  return { invoice_id: invId, plan_id: Number(plan.id), action: plan.deleted_at ? 'reopened' : 'reduced', outstanding };
}

// 통지 소진액 재계산 — **원천은 링크행(bank_deposit_payments) 합계 하나뿐**이다.
//   allocated_amount 는 파생값이므로 증감으로 관리하지 않고 매번 원천에서 다시 계산한다.
//   (2026-09-02: 증감 방식이 한 번 어긋나자 배분이 0건인데 소진액만 남는 «유령 부분배분»이
//    영구 고착되어 통지를 지울 수도, 이어서 반제할 수도 없게 됐다 — LUEMI 통지 #12·#13.)
//   sales_payments 를 JOIN 하므로 반제가 사라진 링크는 자동으로 빠진다 = 스스로 치유된다.
async function bdRecalcDeposit(c, depositId) {
  if (!depositId) return false;
  const r = await c.query(
    `UPDATE bank_deposits_pending d
        SET allocated_amount = u.used,
            status = CASE WHEN u.used > 0.001 AND (d.amount - u.used) < $2::numeric
                          THEN 'allocated' ELSE 'pending' END,
            payment_id   = CASE WHEN u.used > 0.001 THEN d.payment_id ELSE NULL END,
            allocated_by = CASE WHEN u.used > 0.001 AND (d.amount - u.used) < $2::numeric
                                THEN d.allocated_by ELSE NULL END,
            allocated_at = CASE WHEN u.used > 0.001 AND (d.amount - u.used) < $2::numeric
                                THEN d.allocated_at ELSE NULL END
       FROM (SELECT COALESCE(SUM(l.amount),0) AS used
               FROM bank_deposit_payments l
               JOIN sales_payments p ON p.id = l.payment_id
              WHERE l.deposit_id = $1) u
      WHERE d.id = $1 AND d.status IN ('pending','allocated')
      RETURNING d.id`, [depositId, BD_REMAIN_EPS]);
  return r.rows.length > 0;
}

// 통지 소진액 되돌리기 — 반제(또는 배분 1건)를 삭제할 때 통지를 그만큼 열어준다.
//   removeLink=true 면 링크행 삭제(반제 헤더 자체가 사라질 때), false 면 링크 금액만 차감.
//   그 뒤 소진액은 bdRecalcDeposit 이 링크 합계에서 **다시 계산**한다.
//   링크행이 없는 레거시 반제(0191 이전)는 payment_id 포인터로 통지를 찾는다.
async function bdReleaseAmount(c, paymentId, amount, removeLink) {
  const link = (await c.query(
    `SELECT deposit_id, amount FROM bank_deposit_payments WHERE payment_id=$1`, [paymentId])).rows[0];
  // 레거시(링크 없음)는 포인터로 찾는다. status 조건을 두지 않는다 — 부분배분(pending) 통지도
  // 되돌릴 수 있어야 한다(예전 `AND status='allocated'` 가 유령 소진액의 원인이었다).
  const legacy = link ? null : (await c.query(
    `SELECT id FROM bank_deposits_pending WHERE payment_id=$1`, [paymentId])).rows[0];
  const depId = link ? Number(link.deposit_id) : (legacy ? Number(legacy.id) : null);
  if (!depId) return false;
  // sales_payments FK 포인터를 먼저 끊는다(반제 헤더 DELETE 가 FK 위반으로 터지지 않도록).
  await c.query(`UPDATE bank_deposits_pending SET payment_id=NULL WHERE payment_id=$1`, [paymentId]);
  if (link) {
    if (removeLink) {
      await c.query(`DELETE FROM bank_deposit_payments WHERE payment_id=$1`, [paymentId]);
    } else {
      const dec = Math.round((Number(amount) + Number.EPSILON) * 100) / 100;
      await c.query(
        `UPDATE bank_deposit_payments SET amount = GREATEST(0, amount - $2::numeric) WHERE payment_id=$1`,
        [paymentId, dec]);
    }
  }
  await bdRecalcDeposit(c, depId);
  return true;
}

function addMonthsUTC(dateStr, months) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1 + months, d));
  return dt.toISOString().slice(0, 10);
}

// DB DATE 컬럼 안전 변환: node-pg는 DATE를 JS Date 객체(로컬 자정)로 반환하므로
// String(date).slice(0,10) → "Wed Jul 01" 같은 깨진 값이 됨(고정비 월간 생성 무한루프의 원인).
// Date 객체·'YYYY-MM-DD...' 문자열 모두 'YYYY-MM-DD'로 정규화, 실패 시 null.
function toYMD(v) {
  if (v == null) return null;
  if (v instanceof Date) {
    if (isNaN(v.getTime())) return null;
    const y = v.getFullYear(), m = String(v.getMonth() + 1).padStart(2, '0'), d = String(v.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
  const s = String(v).slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null;
}

function r2(n) { return Math.round((Number(n) + Number.EPSILON) * 100) / 100; }

export default async function financeRoutes(app) {
  // ===== 환율 =====
  app.get('/api/fx/usd-mxn', { preHandler: [authGuard] }, async () => {
    return { ...(await getUsdMxnRate()), banxico_enabled: banxicoEnabled() };
  });
  // fxbmx: Banxico 공식 환율로 과거 구간 다시 받기(디렉터). 기존 시장·ECB 값은 덮어쓴다.
  //   body { from, to } — 최대 5년 전 ~ 오늘. 이미 등록된 거래의 환율·MXN 금액은 바뀌지 않는다.
  app.post('/api/fx/banxico/sync', { preHandler: [authGuard] }, async (req, reply) => {
    if (req.ctx.perm.role !== 'director') return reply.code(403).send({ error: 'director_only' });
    if (!banxicoEnabled()) return reply.code(400).send({ error: 'no_token', note: '관리 › 외부 서비스 키 에서 Banxico 조회 토큰을 먼저 넣으세요.' });
    const b = req.body || {};
    const today = new Date().toISOString().slice(0, 10);
    let from = /^\d{4}-\d{2}-\d{2}$/.test(b.from || '') ? b.from : fxMinDate();
    let to = /^\d{4}-\d{2}-\d{2}$/.test(b.to || '') ? b.to : today;
    if (from < fxMinDate()) from = fxMinDate();
    if (to > today) to = today;
    if (from > to) return reply.code(400).send({ error: 'bad_range' });
    const r = await syncBanxico(from, to, { force: true });
    if (!r.ok) return reply.code(502).send({ error: r.reason || 'fetch_failed', n: r.n || 0 });
    return { ok: true, from, to, n: r.n };
  });
  app.get('/api/fx/history', { preHandler: [authGuard] }, async (req) => {
    const limit = Math.min(Number(req.query.limit) || 60, 365);
    return { items: await getFxHistory(limit) };
  });
  // 오늘자 USD→KRW (MXN→KRW는 프런트에서 usdKrw ÷ usdMxn 으로 산출)
  app.get('/api/fx/krw', { preHandler: [authGuard] }, async () => {
    return await getUsdKrwRate();
  });

  // ===== 계좌 =====
  // 목록 + 잔액(계좌 통화 기준: 기초잔액 + 승인된 실제거래 합)
  app.get('/api/accounts', { preHandler: [authGuard, requirePage('transactions')] }, async (req) => {
    const allow = allowedAccountIds(req.ctx.perm);   // null = 전체(디렉터)
    const usd = (await getUsdMxnRate()).rate;        // 오늘 환율 — USD '기초잔액' 환산용(현금흐름과 동일 기준)
    const args = [];
    let acccond = '';
    if (allow !== null) {
      if (allow.length === 0) return { items: [], fx_rate: usd };   // 권한 계좌 없음
      args.push(allow);
      acccond = ` AND a.id = ANY($${args.length})`;
    }
    const rows = (await query(
      `SELECT a.id, a.name, a.type, a.currency, a.open_balance, a.open_date, a.non_deductible, a.disabled, a.ar_default,
              a.open_balance + COALESCE((
                SELECT SUM(${signedAccAmtSql('t', 'a')})
                  FROM transactions t
                 WHERE t.account_id=a.id AND t.status='actual' AND t.approved=true AND t.deleted_at IS NULL
              ),0) AS balance,
              COALESCE((
                SELECT SUM(CASE WHEN t.direction='in' THEN t.amount_mxn ELSE -t.amount_mxn END)
                  FROM transactions t
                 WHERE t.account_id=a.id AND t.status='actual' AND t.approved=true AND t.deleted_at IS NULL
              ),0) AS mxn_txn_sum
         FROM accounts a WHERE a.deleted_at IS NULL${acccond} ORDER BY a.id`, args)).rows;
    return { items: rows.map((a) => ({
      ...a, non_deductible: a.non_deductible === true, disabled: a.disabled === true, ar_default: a.ar_default === true, can_detail: canViewDetail(req.ctx.perm, a.id),
      open_balance: Number(a.open_balance), balance: Number(a.balance),
      // MXN 환산 잔액: 거래는 거래당시 환율로 확정 저장된 amount_mxn, 기초잔액(USD)은 오늘 환율. → 현금흐름·장부와 동일 기준.
      balance_mxn: r2(Number(a.open_balance) * (a.currency === 'USD' ? usd : 1) + Number(a.mxn_txn_sum)),
    })), fx_rate: usd };
  });

  // 계좌 생성(디렉터)
  app.post('/api/accounts', { preHandler: [authGuard, requireDirector] }, async (req, reply) => {
    const { name, type, currency = 'MXN', open_balance = 0, open_date, non_deductible } = req.body || {};
    if (!name || !['MXN', 'USD'].includes(currency)) return reply.code(400).send({ error: 'name_currency_required' });
    const r = await query(
      `INSERT INTO accounts (name, type, currency, open_balance, open_date, non_deductible, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
      [name, type || null, currency, r2(open_balance), open_date || null, non_deductible === true, req.ctx.perm.userId]);
    await logEvent({ userId: req.ctx.perm.userId, action: 'create', target: `account:${r.rows[0].id}` });
    return { id: r.rows[0].id };
  });

  // 계좌 수정(디렉터)
  app.patch('/api/accounts/:id', { preHandler: [authGuard, requireDirector] }, async (req, reply) => {
    const id = Number(req.params.id);
    const { name, type, open_balance, open_date, non_deductible, disabled, ar_default } = req.body || {};
    // 수금 기본계좌 지정: 항상 최대 1개 — true로 지정 시 기존 지정 해제(부분 유니크 인덱스와 함께 이중 보장)
    if (ar_default === true) { await query(`UPDATE accounts SET ar_default=false WHERE ar_default=true AND id<>$1`, [id]); await query(`UPDATE accounts SET ar_default=true WHERE id=$1 AND deleted_at IS NULL`, [id]); }
    else if (ar_default === false) { await query(`UPDATE accounts SET ar_default=false WHERE id=$1`, [id]); }
    const r = await query(
      `UPDATE accounts SET name=COALESCE($1,name), type=COALESCE($2,type),
         open_balance=COALESCE($3,open_balance), open_date=COALESCE($4,open_date),
         non_deductible=COALESCE($5,non_deductible), disabled=COALESCE($6,disabled), updated_by=$7
       WHERE id=$8 AND deleted_at IS NULL RETURNING id`,
      [name ?? null, type ?? null, (open_balance == null ? null : r2(open_balance)), open_date ?? null,
       (typeof non_deductible === 'boolean' ? non_deductible : null),
       (typeof disabled === 'boolean' ? disabled : null), req.ctx.perm.userId, id]);
    if (typeof disabled === 'boolean') await logEvent({ userId: req.ctx.perm.userId, action: 'update', target: `account:${id}`, detail: { disabled } });
    if (!r.rows[0]) return reply.code(404).send({ error: 'not_found' });
    return { ok: true };
  });

  // ===== 계좌 원장(엑셀용) =====
  // 기초잔액(open_balance) + 실적(status='actual' AND approved=true)만 행별로, 각 행 누적잔액 포함.
  // 잔액 공식은 /api/accounts 의 balance 와 100% 동일: open_balance + Σ(in:+amount / out:-amount)
  //   WHERE status='actual' AND approved=true AND deleted_at IS NULL.
  // 권한: 해당 계좌의 '세부내역 열람'(can_detail)이 가능한 사용자만(canViewDetail). 현금·불공제 세부차단 계좌는 여기서 막힌다.
  // from 지정 시 그 이전 실적을 기초잔액으로 이월(자체정합: opening + 표시행 = closing).
  app.get('/api/accounts/:id/ledger', { preHandler: [authGuard, requirePage('transactions')] }, async (req, reply) => {
    const perm = req.ctx.perm;
    const id = Number(req.params.id);
    if (!Number.isFinite(id)) return reply.code(400).send({ error: 'bad_id' });
    if (!canViewDetail(perm, id)) return reply.code(403).send({ error: 'account_detail_forbidden' });
    const acc = (await query(
      `SELECT id, name, type, currency, open_balance, open_date
         FROM accounts WHERE id=$1 AND deleted_at IS NULL`, [id])).rows[0];
    if (!acc) return reply.code(404).send({ error: 'not_found' });

    const q = req.query || {};
    const from = (q.from && String(q.from).slice(0, 10)) || null;
    const to = (q.to && String(q.to).slice(0, 10)) || null;
    // 비디렉터에게는 비공개 거래를 숨긴다(거래목록 정책과 동일). 디렉터는 전부.
    const priv = perm.role === 'director' ? '' : ' AND t.is_private=false';

    // 기초잔액: from 이 있으면 그 이전 실적을 개시잔고에 이월.
    let opening = Number(acc.open_balance);
    if (from) {
      const pr = (await query(
        `SELECT COALESCE(SUM(${signedAccAmtSql('t', 'a')}),0) AS s
           FROM transactions t JOIN accounts a ON a.id=t.account_id
          WHERE t.account_id=$1 AND t.status='actual' AND t.approved=true AND t.deleted_at IS NULL${priv}
            AND t.txn_date < $2`, [id, from])).rows[0];
      opening = r2(opening + Number(pr.s));
    }

    const args = [id];
    let dcond = '';
    if (from) { args.push(from); dcond += ` AND t.txn_date >= $${args.length}`; }
    if (to) { args.push(to); dcond += ` AND t.txn_date <= $${args.length}`; }
    const rows = (await query(
      `SELECT t.id, t.txn_date, t.direction, t.amount, t.currency, t.amount_mxn, t.fx_rate,
              ${accAmtSql('t', 'a')} AS acc_amount,
              t.category_code, cat.name AS category_name, t.kind, t.memo, t.receipt_no,
              si.sat_no AS sat_no, c.name AS customer_name
         FROM transactions t
         JOIN accounts a ON a.id=t.account_id
         LEFT JOIN categories cat ON cat.code=t.category_code
         LEFT JOIN sales_invoices si ON si.id=t.sales_invoice_id
         LEFT JOIN customers c ON c.id=si.customer_id
        WHERE t.account_id=$1 AND t.status='actual' AND t.approved=true AND t.deleted_at IS NULL${priv}${dcond}
        ORDER BY t.txn_date ASC, t.id ASC`, args)).rows;

    let bal = opening;
    const items = rows.map((t) => {
      // 계좌 통화 기준 금액(거래 통화가 다르면 환산 — accAmount.js). 원통화 금액은 orig_* 로 따로 준다.
      const amt = r2(Number(t.acc_amount));
      const isIn = t.direction === 'in';
      bal = r2(bal + (isIn ? amt : -amt));
      return {
        id: Number(t.id),
        date: String(t.txn_date).slice(0, 10),
        direction: t.direction,
        category_code: t.category_code || null,
        category_name: t.category_name || null,
        kind: t.kind || 'general',
        memo: t.memo || '',
        receipt_no: t.receipt_no || '',
        sat_no: t.sat_no || '',
        customer_name: t.customer_name || '',
        in_amt: isIn ? amt : 0,
        out_amt: isIn ? 0 : amt,
        amount_mxn: Number(t.amount_mxn),
        orig_currency: t.currency || acc.currency,
        orig_amount: Number(t.amount),
        fx_rate: t.fx_rate == null ? null : Number(t.fx_rate),
        converted: (t.currency || acc.currency) !== acc.currency,
        balance: bal,
      };
    });

    return {
      account: {
        id: Number(acc.id), name: acc.name, type: acc.type || '', currency: acc.currency,
        open_balance: Number(acc.open_balance), open_date: acc.open_date ? String(acc.open_date).slice(0, 10) : null,
      },
      from, to, opening, closing: bal, count: items.length, items,
    };
  });

  // ===== 거래 =====
  // 수동 거래 등록(수입/지출). 규칙: 지출(out)을 담당자(비디렉터)가 등록하면 승인 대기, 디렉터면 바로 반영.
  // body: { account_id, txn_date, direction, amount, currency, fx_rate, category_code, status, memo }
  app.post('/api/transactions', { preHandler: [authGuard, requirePage('transactions')] }, async (req, reply) => {
    const b = req.body || {};
    const direction = b.direction === 'in' ? 'in' : 'out';
    const currency = ['MXN', 'USD'].includes(b.currency) ? b.currency : 'MXN';
    const amount = Number(b.amount);
    if (!(amount > 0) || !b.txn_date) return reply.code(400).send({ error: 'amount_date_required' });
    const status = b.status === 'plan' ? 'plan' : 'actual';
    if (status === 'actual' && !b.account_id) return reply.code(400).send({ error: 'account_required_for_actual' });
    const isDirector = req.ctx.perm.role === 'director';
    // 계좌 운영권한: 실제/예정 모두 지정 계좌에 운영 권한이 있어야 등록 가능(디렉터는 통과).
    if (b.account_id != null && !canOperateAccount(req.ctx.perm, b.account_id)) {
      return reply.code(403).send({ error: 'account_not_operable' });
    }
    if (b.account_id == null && !isDirector) {
      // 계좌 미지정 거래는 디렉터만(비디렉터는 운영 계좌를 명시해야 함).
      return reply.code(403).send({ error: 'account_required' });
    }
    // 환율: MXN=1. USD는 입력값 우선 → (실제)거래일 캐시 → 오늘. 예정은 항상 오늘.
    let fx = 1;
    if (currency === 'USD') {
      if (Number(b.fx_rate) > 0) fx = Number(b.fx_rate);
      else if (status === 'actual') fx = await getRateForDate(b.txn_date);
      else fx = (await getUsdMxnRate()).rate;
    }
    const amountMxn = r2(amount * fx);
    // 고객·인보이스 태그(선택) — 매출출고 운반비(6160) 등 지출을 고객별 P&L에 직접 귀속시키기 위함.
    //   · customer_id: 고객만 태그(공통 배송 등)
    //   · freight_invoice_ids: 인보이스 1~N건 태그 → 거래금액을 건수로 균등 분할해
    //     transaction_freight_allocations 에 저장(여러 고객 혼적 허용).
    //   미지정(null)은 손익 화면에서 매출 비중으로 자동 배분.
    //   ※ sales_invoice_id(AR 수금 연계, 수정잠금) 재사용 금지 — 전용 테이블로 격리.
    let customerId = null;
    if (b.customer_id != null && b.customer_id !== '') {
      customerId = Number(b.customer_id);
      if (!Number.isInteger(customerId) || customerId <= 0) return reply.code(400).send({ error: 'bad_customer' });
      const cu = await query(`SELECT id FROM customers WHERE id=$1 AND deleted_at IS NULL`, [customerId]);
      if (!cu.rows.length) return reply.code(400).send({ error: 'bad_customer' });
    }
    let invRows = [];   // [{id, customer_id}] — 검증된 태그 인보이스
    if (Array.isArray(b.freight_invoice_ids) && b.freight_invoice_ids.length) {
      const ids = [...new Set(b.freight_invoice_ids.map(Number))];
      if (ids.length > 50 || ids.some((x) => !Number.isInteger(x) || x <= 0)) return reply.code(400).send({ error: 'bad_invoice' });
      invRows = (await query(
        `SELECT id, customer_id FROM sales_invoices WHERE id = ANY($1) AND status='posted' AND deleted_at IS NULL`,
        [ids])).rows.map((i) => ({ id: Number(i.id), customer_id: Number(i.customer_id) }));
      if (invRows.length !== ids.length) return reply.code(400).send({ error: 'bad_invoice' });
      // 고객 자동 확정: 전 인보이스가 한 고객이면 그 고객, 여러 고객 혼적이면 NULL(배분행이 고객별로 든다).
      const custSet = new Set(invRows.map((i) => i.customer_id));
      customerId = custSet.size === 1 ? [...custSet][0] : null;
    }
    // 0383: 이체(9010)·SAT 세금(2050)은 전용 버튼으로만 — 일반 등록에서 막는다
    if (b.category_code && RESERVED_CATS.has(String(b.category_code))) return reply.code(400).send({ error: 'use_move_form' });
    // 0383: 급여(주차)·IMSS(분리)·은행수수료(IVA) 추가 정보
    const mv = sanitizeGeneralMeta(b.category_code ? String(b.category_code) : '', b.move_meta, amount);
    if (mv.error) return reply.code(400).send({ error: mv.error, sum: mv.sum });
    // 승인 규칙: 지출 + 담당자 → 미승인(approved=false). 그 외 → 승인.
    const approved = !(direction === 'out' && !isDirector);
    // 0258 전자결재 문서(회차)를 증빙으로 골라 실제 자금집행 등록 — 그 회차의 예정 행을 실적으로 바꾼다(없으면 새로 만들어 연결).
    const apPayId = b.approval_payment_id != null && b.approval_payment_id !== '' ? Number(b.approval_payment_id) : null;
    if (apPayId != null && (status !== 'actual' || direction !== 'out' || !Number.isInteger(apPayId) || apPayId <= 0)) {
      return reply.code(400).send({ error: 'approval_needs_actual_out' });
    }
    let apDocId = null;
    const r = await withTx(async (client) => {
      const cq = client.query.bind(client);
      const vals = [b.account_id || null, b.txn_date, direction, r2(amount), currency, fx, amountMxn, b.category_code || null, status, approved, req.ctx.perm.userId, b.memo || null,
         status === 'plan' ? r2(amount) : null, status === 'plan' ? b.txn_date : null,
         (b.receipt_no && String(b.receipt_no).trim()) ? String(b.receipt_no).trim().slice(0, 60) : null,
         direction === 'out' && b.cash_due === true, customerId];
      let ins;
      if (apPayId != null) {
        const lk = await lockPaymentForLink(cq, apPayId);
        if (lk.error) return { error: lk.error };
        apDocId = lk.docId;
        if (lk.planTxnId) {
          // 예정 행 → 실적(계획 금액·일자는 plan_amount/plan_date 로 남아 계획대비실적에 잡힌다)
          ins = await client.query(
            `UPDATE transactions SET account_id=$1, txn_date=$2, direction='out', amount=$3, currency=$4, fx_rate=$5, amount_mxn=$6,
               category_code=COALESCE($7, category_code), status='actual', approved=$8, memo=COALESCE($9, memo), receipt_no=$10, cash_due=$11, customer_id=$12,
               change_count = change_count + CASE WHEN abs(COALESCE(plan_amount, amount) - $3) > 0.001 OR COALESCE(plan_date, txn_date) <> $2::date THEN 1 ELSE 0 END,
               updated_by=$13
             WHERE id=$14 AND status='plan' AND deleted_at IS NULL RETURNING id`,
            [vals[0], vals[1], vals[3], vals[4], vals[5], vals[6], vals[7], vals[9], vals[11], vals[14], vals[15], vals[16], vals[10], lk.planTxnId]);
          if (!ins.rows.length) return { error: 'approval_payment_already_linked' };
        } else {
          ins = await client.query(
            `INSERT INTO transactions
               (account_id, txn_date, direction, amount, currency, fx_rate, amount_mxn, category_code, status, kind, approved, owner_id, memo, created_by, plan_amount, plan_date, receipt_no, cash_due, customer_id)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'general',$10,$11,$12,$11,$13,$14,$15,$16,$17) RETURNING id`, vals);
          await client.query(`UPDATE approval_payments SET txn_id=$2 WHERE id=$1`, [apPayId, ins.rows[0].id]);
        }
      } else {
        ins = await client.query(
          `INSERT INTO transactions
             (account_id, txn_date, direction, amount, currency, fx_rate, amount_mxn, category_code, status, kind, approved, owner_id, memo, created_by, plan_amount, plan_date, receipt_no, cash_due, customer_id)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'general',$10,$11,$12,$11,$13,$14,$15,$16,$17) RETURNING id`, vals);
      }
      if (invRows.length) {
        const parts = splitEqual(amountMxn, invRows.length);
        for (let i = 0; i < invRows.length; i++) {
          await client.query(
            `INSERT INTO transaction_freight_allocations (transaction_id, sales_invoice_id, customer_id, amount_mxn)
             VALUES ($1,$2,$3,$4)`,
            [ins.rows[0].id, invRows[i].id, invRows[i].customer_id, parts[i]]);
        }
      }
      if (apDocId != null) await syncApprovalDoc(cq, apDocId, req.ctx.perm.userId);   // 회차 집행완료 · 사후승인 요청
      if (mv.meta && await moveReady(cq)) await client.query(`UPDATE transactions SET move_meta=$1 WHERE id=$2`, [JSON.stringify(mv.meta), ins.rows[0].id]);
      return ins;
    });
    if (r.error) return reply.code(409).send({ error: r.error });
    await logEvent({ userId: req.ctx.perm.userId, action: 'create', target: `transaction:${r.rows[0].id}`, detail: { direction, approved, approval_payment_id: apPayId } });
    return { id: r.rows[0].id, approved, amount_mxn: amountMxn, fx_rate: fx, approval_doc_id: apDocId };
  });

  // 거래등록 화면의 고객 태그용 경량 고객 목록(id·이름만).
  //   'transactions' 페이지 권한만 있으면 조회 가능 — 고객 관리 화면 권한과 무관.
  app.get('/api/finance/customers', { preHandler: [authGuard, requirePage('transactions')] }, async () => {
    const rows = (await query(
      `SELECT id, name FROM customers WHERE deleted_at IS NULL ORDER BY name ASC`)).rows;
    return { items: rows.map((c) => ({ id: Number(c.id), name: c.name })) };
  });

  // 거래등록 운반비 인보이스 태그용 — 선택 고객의 최근 게시 인보이스 목록(최근 50건).
  app.get('/api/finance/customer-invoices', { preHandler: [authGuard, requirePage('transactions')] }, async (req, reply) => {
    const cid = Number(req.query.customer_id);
    if (!Number.isInteger(cid) || cid <= 0) return reply.code(400).send({ error: 'bad_customer' });
    const rows = (await query(
      `SELECT id, sat_no, to_char(inv_date,'YYYY-MM-DD') AS inv_date, total_mxn
         FROM sales_invoices
        WHERE customer_id=$1 AND status='posted' AND deleted_at IS NULL
        ORDER BY inv_date DESC, id DESC
        LIMIT 50`, [cid])).rows;
    return { items: rows.map((i) => ({
      id: Number(i.id), sat_no: i.sat_no || null, inv_date: i.inv_date, total_mxn: Number(i.total_mxn) })) };
  });

  // 거래 일괄 등록(엑셀 업로드 — 과거자료 마이그레이션).
  // 전건 검증 통과 시에만 단일 트랜잭션으로 전부 삽입(부분 성공 없음 → 마이그레이션 무결성).
  // body: { rows: [{ txn_date, direction, account_id, category_code, currency, amount, fx_rate, status, memo }] }
  app.post('/api/transactions/bulk-import', { preHandler: [authGuard, requirePage('transactions')] }, async (req, reply) => {
    const rows = Array.isArray(req.body && req.body.rows) ? req.body.rows : [];
    if (!rows.length) return reply.code(400).send({ error: 'rows_required' });
    if (rows.length > 1000) return reply.code(400).send({ error: 'too_many_rows', max: 1000 });
    const isDirector = req.ctx.perm.role === 'director';
    const accIds = new Set((await query(`SELECT id FROM accounts WHERE deleted_at IS NULL`)).rows.map((a) => Number(a.id)));
    const catCodes = new Set((await query(`SELECT code FROM categories`)).rows.map((c) => String(c.code)));
    const dateRe = /^\d{4}-\d{2}-\d{2}$/;
    const errors = [];
    const prepared = [];
    const fxCache = new Map(); // 날짜별 환율 캐시(USD 실제 거래)
    let fxToday = null;
    for (let i = 0; i < rows.length; i++) {
      const b = rows[i] || {};
      const line = i + 2; // 엑셀 기준 행 번호(1행=헤더)
      const direction = b.direction === 'in' ? 'in' : (b.direction === 'out' ? 'out' : null);
      if (!direction) { errors.push({ line, error: 'bad_direction' }); continue; }
      const currency = ['MXN', 'USD'].includes(b.currency) ? b.currency : (b.currency == null || b.currency === '' ? 'MXN' : null);
      if (!currency) { errors.push({ line, error: 'bad_currency' }); continue; }
      const amount = Number(b.amount);
      if (!(amount > 0)) { errors.push({ line, error: 'bad_amount' }); continue; }
      const dstr = String(b.txn_date || '');
      let dOk = dateRe.test(dstr);
      if (dOk) { const dt = new Date(dstr + 'T00:00:00Z'); dOk = !isNaN(dt.getTime()) && dt.toISOString().slice(0, 10) === dstr; }
      if (!dOk) { errors.push({ line, error: 'bad_date' }); continue; }
      const status = b.status === 'plan' ? 'plan' : 'actual';
      const accountId = (b.account_id == null || b.account_id === '') ? null : Number(b.account_id);
      if (accountId != null && !accIds.has(accountId)) { errors.push({ line, error: 'account_not_found' }); continue; }
      if (status === 'actual' && accountId == null) { errors.push({ line, error: 'account_required_for_actual' }); continue; }
      if (accountId != null && !canOperateAccount(req.ctx.perm, accountId)) { errors.push({ line, error: 'account_not_operable' }); continue; }
      if (accountId == null && !isDirector) { errors.push({ line, error: 'account_required' }); continue; }
      const categoryCode = (b.category_code == null || b.category_code === '') ? null : String(b.category_code);
      if (categoryCode != null && !catCodes.has(categoryCode)) { errors.push({ line, error: 'category_not_found' }); continue; }
      if (categoryCode != null && RESERVED_CATS.has(categoryCode)) { errors.push({ line, error: 'use_move_form' }); continue; }   // 0383
      let fx = 1;
      if (currency === 'USD') {
        if (Number(b.fx_rate) > 0) fx = Number(b.fx_rate);
        else if (status === 'actual') {
          if (!fxCache.has(b.txn_date)) fxCache.set(b.txn_date, await getRateForDate(b.txn_date));
          fx = fxCache.get(b.txn_date);
        } else {
          if (fxToday == null) fxToday = (await getUsdMxnRate()).rate;
          fx = fxToday;
        }
      }
      const approved = !(direction === 'out' && !isDirector);
      prepared.push({ accountId, txn_date: b.txn_date, direction, amount: r2(amount), currency, fx,
        amountMxn: r2(amount * fx), categoryCode, status, approved,
        memo: (b.memo == null || String(b.memo).trim() === '') ? null : String(b.memo).trim().slice(0, 500),
        receiptNo: (b.receipt_no == null || String(b.receipt_no).trim() === '') ? null : String(b.receipt_no).trim().slice(0, 60) });
    }
    if (errors.length) return reply.code(400).send({ error: 'validation_failed', errors: errors.slice(0, 50), total_errors: errors.length });
    const userId = req.ctx.perm.userId;
    const ids = await withTx(async (c) => {
      const run = (s, p) => c.query(s, p);
      const out = [];
      for (const p of prepared) {
        const r = await run(
          `INSERT INTO transactions
             (account_id, txn_date, direction, amount, currency, fx_rate, amount_mxn, category_code, status, kind, approved, owner_id, memo, created_by, plan_amount, plan_date, receipt_no)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'general',$10,$11,$12,$11,$13,$14,$15) RETURNING id`,
          [p.accountId, p.txn_date, p.direction, p.amount, p.currency, p.fx, p.amountMxn, p.categoryCode, p.status, p.approved, userId, p.memo,
           p.status === 'plan' ? p.amount : null, p.status === 'plan' ? p.txn_date : null, p.receiptNo]);
        out.push(Number(r.rows[0].id));
      }
      return out;
    });
    await logEvent({ userId, action: 'create', target: 'transaction:bulk-import', detail: { count: ids.length } });
    const pendingCount = prepared.filter((p) => !p.approved).length;
    return { ok: true, inserted: ids.length, pending_approval: pendingCount };
  });

  // ===== 거래목록 추가 필터 (2026-12-18 fin-1218catsat) =====
  //  · category_code : 계정과목 코드 정확히 일치. 'none' = 계정과목 없는 거래만.
  //  · sat_q         : SAT 번호 찾기(부분일치·대소문자 무시). 거래목록 「SAT 번호」 열에 보이는 값과 같은 범위 —
  //                    연결 인보이스의 SAT 번호·폴리오 + 메모(비매출 행은 그 열에 메모가 표시됨)
  //                    + 이 입금 거래로 수금 배분된 인보이스(sales_payment_allocations.txn_id)
  //                    + 운반비 배분 인보이스(transaction_freight_allocations).
  //  목록(/api/transactions)과 엑셀(/api/transactions/export)이 같은 함수를 써서 두 결과가 항상 일치한다.
  function txnExtraFilters(q, cond, args) {
    const cc = q.category_code == null ? '' : String(q.category_code).trim();
    if (cc === 'none') cond.push('t.category_code IS NULL');
    else if (cc) { args.push(cc.slice(0, 20)); cond.push(`t.category_code=$${args.length}`); }
    const sq = q.sat_q == null ? '' : String(q.sat_q).trim().slice(0, 60);
    if (sq) {
      args.push('%' + sq.replace(/[\\%_]/g, (m) => '\\' + m) + '%'); const k = args.length;
      cond.push(`(si.sat_no ILIKE $${k} ESCAPE '\\' OR si.folio_no ILIKE $${k} ESCAPE '\\' OR t.memo ILIKE $${k} ESCAPE '\\'
        OR t.id IN (SELECT spa.txn_id FROM sales_payment_allocations spa JOIN sales_invoices s2 ON s2.id=spa.invoice_id
                     WHERE spa.txn_id IS NOT NULL AND (s2.sat_no ILIKE $${k} ESCAPE '\\' OR s2.folio_no ILIKE $${k} ESCAPE '\\'))
        OR t.id IN (SELECT tfa.transaction_id FROM transaction_freight_allocations tfa JOIN sales_invoices s3 ON s3.id=tfa.sales_invoice_id
                     WHERE s3.sat_no ILIKE $${k} ESCAPE '\\' OR s3.folio_no ILIKE $${k} ESCAPE '\\'))`);
    }
  }

  // 거래 목록(필터: status, direction, account_id, from, to, category_code, sat_q)
  app.get('/api/transactions', { preHandler: [authGuard, requirePage('transactions')] }, async (req) => {
    const q = req.query || {};
    const cond = ['t.deleted_at IS NULL']; const args = [];
    // 비디렉터: 거래내역 열람 권한(can_detail) 있는 계좌의 거래만. "잔액만" 계좌는 거래내역 숨김.
    // ⚠ 계좌미지정(NULL) 거래 = 회사 공통 예정(마케팅 지출계획 · 매출 수금예정 AR)은 계좌 권한과 무관하게 포함.
    //   (2026-08-26) 기존엔 `= ANY(allow)` 라 NULL 이 통째로 빠져, 비디렉터 거래목록에서
    //   **마케팅 지출계획이 아예 안 보이고 고정비만 보이던** 문제가 있었다.
    //   loadCashTxns(현금흐름)·pending-plans(예정 내역)는 이미 NULL 을 포함하므로 이걸로 세 화면 기준이 일치한다.
    const allow = allowedDetailAccountIds(req.ctx.perm);
    if (allow !== null) {
      if (allow.length === 0) {
        cond.push('t.account_id IS NULL');
      } else {
        args.push(allow); cond.push(`(t.account_id IS NULL OR t.account_id = ANY($${args.length}))`);
      }
    }
    // 현금·불공제 세부 차단(디렉터 포함): 해당 계좌 거래는 목록에서 숨김.
    const block = blockedDetailAccountIds(req.ctx.perm);
    if (block.length) { args.push(block); cond.push(`(t.account_id IS NULL OR t.account_id <> ALL($${args.length}))`); }
    // 비공개 고정비 거래: 디렉터 외 숨김
    if (req.ctx.perm.role !== 'director') cond.push('t.is_private=false');
    if (q.status) { args.push(q.status); cond.push(`t.status=$${args.length}`); }
    if (q.direction) { args.push(q.direction); cond.push(`t.direction=$${args.length}`); }
    // account_id=none → 계좌미지정 거래만(마케팅 지출계획·매출 수금예정 등 회사 공통 예정 보기)
    if (q.account_id === 'none') cond.push('t.account_id IS NULL');
    else if (q.account_id) { args.push(Number(q.account_id)); cond.push(`t.account_id=$${args.length}`); }
    if (q.from) { args.push(q.from); cond.push(`t.txn_date>=$${args.length}`); }
    if (q.to) { args.push(q.to); cond.push(`t.txn_date<=$${args.length}`); }
    txnExtraFilters(q, cond, args);   // 계정과목·SAT 번호 (fin-1218catsat)
    // ===== 페이지네이션 (2026-09-02 도입 → 같은 날 옛 사본 push(c398078)로 유실 → 2026-09-30 복원) =====
    // 예전엔 LIMIT 200 고정이라, 건수가 많은 조건(예: 전체 계좌)에서 최신 200건에 밀려
    // 과거 거래가 **화면에서 통째로 사라진 것처럼** 보였다. 프런트의 [더 보기]가 offset 을 올려 이어받는다.
    //  · 파라미터를 안 주면 기존과 100% 동일(첫 200건) — 하위호환.
    //  · has_more 는 limit+1 건을 떠서 판정한 뒤 잘라낸다(별도 COUNT 쿼리 없이).
    //  · ORDER BY (txn_date DESC, id DESC) 가 유일키를 포함하므로 offset 페이징이 안정적이다.
    const TXN_PAGE_MAX = 500;
    const limit = Math.min(Math.max(parseInt(q.limit, 10) || 200, 1), TXN_PAGE_MAX);
    const offset = Math.max(parseInt(q.offset, 10) || 0, 0);
    args.push(limit + 1); const pLimit = args.length;
    args.push(offset); const pOffset = args.length;
    const filesOk = await txnFilesReady();   // 0230 전이면 file_count=0
    const mvOk = await moveReady();          // 0383 전이면 move_type='general'
    if (mvOk && q.move_type && ['general', 'transfer', 'sat', 'loan'].includes(q.move_type)) { args.push(q.move_type); cond.push(`t.move_type=$${args.length}`); }
    const rows = (await query(
      `SELECT t.id, t.account_id, a.name AS account_name, t.txn_date, t.direction, t.amount, t.currency, t.fx_rate,
              t.amount_mxn, t.category_code, cat.name AS category_name, t.status, t.kind, t.approved, t.change_status, t.memo, t.receipt_no, t.sales_invoice_id,
              t.plan_amount, t.plan_date, t.plan_memo, t.change_count, t.recurring_rule_id, t.plan_account_manual,
              t.cash_due, t.cash_due_done_at,
              si.sat_no AS sat_no, c.name AS customer_name,
              t.customer_id, fc.name AS freight_customer_name,
              (SELECT COUNT(*) FROM transaction_freight_allocations fa WHERE fa.transaction_id=t.id) AS freight_alloc_n,
              (SELECT COUNT(*) FROM txn_change_requests cr WHERE cr.txn_id=t.id AND cr.req_type='edit' AND cr.status='approved') AS edit_count,
              ${filesOk ? '(SELECT COUNT(*) FROM transaction_files tf WHERE tf.transaction_id=t.id)' : '0'} AS file_count,
              ${mvOk ? `t.move_type, t.move_group_id, t.move_meta,
              (SELECT string_agg(a2.name, ', ' ORDER BY t2.id) FROM transactions t2 JOIN accounts a2 ON a2.id=t2.account_id
                WHERE t.move_type='transfer' AND t2.move_group_id=t.move_group_id AND t2.id<>t.id AND t2.deleted_at IS NULL) AS move_other_account`
                : `'general' AS move_type, NULL AS move_group_id, NULL AS move_meta, NULL AS move_other_account`}
         FROM transactions t
         LEFT JOIN accounts a ON a.id=t.account_id
         LEFT JOIN categories cat ON cat.code=t.category_code
         LEFT JOIN sales_invoices si ON si.id=t.sales_invoice_id
         LEFT JOIN customers c ON c.id=si.customer_id
         LEFT JOIN customers fc ON fc.id=t.customer_id
        WHERE ${cond.join(' AND ')}
        ORDER BY t.txn_date DESC, t.id DESC LIMIT $${pLimit} OFFSET $${pOffset}`, args)).rows;
    const hasMore = rows.length > limit;
    if (hasMore) rows.length = limit;
    // 거래 후 잔고(계좌 통화) — 필터·페이지와 무관하게 계좌 전 이력으로 누적한 값. 예정·미승인·계좌없음은 null.
    const withBal = await attachBalanceAfter(query, rows);
    const apLinks = await approvalLinksForTxns(query, rows.map((t) => t.id));   // 0258 전자결재 증빙
    return { limit, offset, has_more: hasMore, balance_after: true,
      items: withBal.map((t) => ({ ...t, amount: Number(t.amount), amount_mxn: Number(t.amount_mxn), fx_rate: Number(t.fx_rate),
      approval: apLinks[Number(t.id)] || null,
      plan_amount: t.plan_amount == null ? null : Number(t.plan_amount),
      edit_count: Number(t.edit_count), change_count: Number(t.change_count || 0),
      freight_alloc_n: Number(t.freight_alloc_n || 0),
      file_count: Number(t.file_count || 0),
      move_group_id: t.move_group_id == null ? null : Number(t.move_group_id),
      // 출처 — 예정 내역(pending-plans)과 같은 기준. 마케팅은 메모 접두사가 규약(0125).
      source: t.sales_invoice_id ? 'sales'
        : (t.recurring_rule_id ? 'recurring'
          : (apLinks[Number(t.id)] ? 'approval' : (String(t.memo || '').startsWith('[마케팅]') ? 'marketing' : 'manual'))),
      editable: (t.kind === 'general' && !t.sales_invoice_id) })) };
  });

  // ===== 거래목록 엑셀 내보내기 — 디렉터 전용 (2026-08-26) =====
  // 화면 목록(/api/transactions)은 200건씩 페이징이라 "지금까지 불러온 것만" 받는다.
  // 내보내기는 **필터에 걸린 전부**를 줘야 하므로 별도 엔드포인트로 분리한다.
  //  · 같은 필터(status·direction·account_id[=none]·from·to)를 그대로 받는다.
  //  · 디렉터 전용(requireDirector) — 계좌 권한·비공개 필터가 필요 없다(디렉터는 전부 열람).
  //  · 상한 20,000행(초과 시 truncated=true 로 알림) — 브라우저에서 xlsx 를 만들기 때문.
  app.get('/api/transactions/export', { preHandler: [authGuard, requireDirector] }, async (req) => {
    const q = req.query || {};
    const cond = ['t.deleted_at IS NULL']; const args = [];
    if (q.status === 'plan' || q.status === 'actual') { args.push(q.status); cond.push(`t.status=$${args.length}`); }
    if (q.direction === 'in' || q.direction === 'out') { args.push(q.direction); cond.push(`t.direction=$${args.length}`); }
    if (q.account_id === 'none') cond.push('t.account_id IS NULL');
    else if (q.account_id) { args.push(Number(q.account_id)); cond.push(`t.account_id=$${args.length}`); }
    if (q.from) { args.push(q.from); cond.push(`t.txn_date>=$${args.length}`); }
    if (q.to) { args.push(q.to); cond.push(`t.txn_date<=$${args.length}`); }
    txnExtraFilters(q, cond, args);   // 계정과목·SAT 번호 (fin-1218catsat)
    const CAP = 20000;
    const rows = (await query(
      `SELECT t.id, t.account_id, a.name AS account_name, to_char(t.txn_date,'YYYY-MM-DD') AS txn_date,
              t.direction, t.amount, t.currency, t.fx_rate, t.amount_mxn,
              t.category_code, cat.name AS category_name, t.status, t.kind, t.approved, t.change_status,
              t.memo, t.receipt_no, t.sales_invoice_id, t.recurring_rule_id, rr.name AS rule_name,
              t.plan_amount, to_char(t.plan_date,'YYYY-MM-DD') AS plan_date, t.plan_memo, t.change_count,
              t.plan_account_manual, t.cash_due, t.cash_due_done_at, t.is_private, t.report_excluded,
              si.sat_no AS sat_no, c.name AS customer_name, fc.name AS freight_customer_name,
              u.name AS created_by_name, uu.name AS updated_by_name,
              to_char(t.created_at,'YYYY-MM-DD HH24:MI') AS created_at
         FROM transactions t
         LEFT JOIN accounts a ON a.id=t.account_id
         LEFT JOIN categories cat ON cat.code=t.category_code
         LEFT JOIN sales_invoices si ON si.id=t.sales_invoice_id
         LEFT JOIN customers c ON c.id=si.customer_id
         LEFT JOIN customers fc ON fc.id=t.customer_id
         LEFT JOIN recurring_rules rr ON rr.id=t.recurring_rule_id
         LEFT JOIN users u ON u.id=t.created_by
         LEFT JOIN users uu ON uu.id=t.updated_by
        WHERE ${cond.join(' AND ')}
        ORDER BY t.txn_date DESC, t.id DESC
        LIMIT ${CAP + 1}`, args)).rows;
    const truncated = rows.length > CAP;
    const items = (await attachBalanceAfter(query, rows.slice(0, CAP))).map((t) => ({
      ...t,
      amount: Number(t.amount), amount_mxn: Number(t.amount_mxn), fx_rate: Number(t.fx_rate),
      plan_amount: t.plan_amount == null ? null : Number(t.plan_amount),
      change_count: Number(t.change_count || 0),
      source: t.sales_invoice_id ? 'sales'
        : (t.recurring_rule_id ? 'recurring'
          : (String(t.memo || '').startsWith('[마케팅]') ? 'marketing' : 'manual')),
    }));
    await logEvent({ userId: req.ctx.perm.userId, action: 'export', target: 'transactions:export',
      detail: { count: items.length, truncated, filter: { status: q.status || null, direction: q.direction || null,
        account_id: q.account_id || null, from: q.from || null, to: q.to || null,
        category_code: q.category_code || null, sat_q: q.sat_q || null } } });
    return { count: items.length, truncated, cap: CAP, generated_at: new Date().toISOString(), items };
  });

  // ===== 영수증 번호 「다음 번호」 제안 (2026-08-31) =====
  // 거래등록에서 영수증 번호를 넣을 때마다 지난 번호를 찾아야 하던 수고를 없앤다.
  //  · 기준(디렉터 확인 2026-08-31): **가장 최근에 등록된**(created_at DESC, id DESC) 영수증 번호 1건.
  //    → 그 번호의 맨 뒤 숫자 덩어리 +1 = 제안값(`nextReceiptNo`, 순수 함수라 테스트로 고정).
  //  · 번호 자체는 **전체 거래 기준**이다. 사내 연번이라 계좌 권한으로 모수를 끊으면 번호가 어긋난다.
  //    다만 그 거래의 **맥락(계좌·계정과목·메모·등록자)** 은 거래목록과 같은 가시성 규칙을 적용해
  //    볼 권한이 없으면 내려주지 않는다(`visible:false` → 화면은 번호만 보여준다).
  //  · 숫자가 없는 번호(예: `FACTURA`)는 건너뛰고 다음 후보를 본다(최근 30건까지 훑음).
  //  · 제안일 뿐이다 — 저장은 화면에서 사람이 확인·수정한 값으로 한다. 중복 검사는 하지 않는다
  //    (공급처 팩투라 번호가 섞여 들어오는 자유 텍스트 필드라 유일성을 강제할 수 없다).
  app.get('/api/transactions/receipt-next', { preHandler: [authGuard, requirePage('transactions')] }, async (req) => {
    const rows = (await query(
      `SELECT t.id, t.receipt_no, t.txn_date, t.created_at, t.account_id, t.is_private,
              a.name AS account_name, cat.name AS category_name, t.memo, u.name AS created_by_name
         FROM transactions t
         LEFT JOIN accounts a ON a.id=t.account_id
         LEFT JOIN categories cat ON cat.code=t.category_code
         LEFT JOIN users u ON u.id=t.created_by
        WHERE t.deleted_at IS NULL AND t.receipt_no IS NOT NULL AND btrim(t.receipt_no) <> ''
        ORDER BY t.created_at DESC, t.id DESC LIMIT 30`)).rows;

    // 숫자를 못 찾는 번호는 건너뛴다 — 그런 값 하나 때문에 제안이 멈추면 안 된다.
    let last = null, suggest = null;
    for (const r of rows) {
      const s = nextReceiptNo(r.receipt_no);
      if (s) { last = r; suggest = s; break; }
    }
    if (!last) return { suggest: null, last: null, skipped: rows.length };

    // 맥락 노출 여부 — /api/transactions 목록과 같은 규칙(계좌 열람권한·세부차단·비공개).
    const allow = allowedDetailAccountIds(req.ctx.perm);
    const block = blockedDetailAccountIds(req.ctx.perm);
    const accId = last.account_id == null ? null : Number(last.account_id);
    const visible =
      (accId == null || allow === null || allow.includes(accId)) &&
      (accId == null || !block.includes(accId)) &&
      (req.ctx.perm.role === 'director' || !last.is_private);

    return {
      suggest,
      last: {
        receipt_no: last.receipt_no,
        txn_date: last.txn_date,
        created_at: last.created_at,
        visible,
        account_name: visible ? (last.account_name || null) : null,
        category_name: visible ? (last.category_name || null) : null,
        memo: visible ? (last.memo || null) : null,
        created_by_name: visible ? (last.created_by_name || null) : null,
      },
      skipped: rows.indexOf(last),   // 숫자가 없어 건너뛴 최근 건수(참고용)
    };
  });

  // ===== 거래 영수증 파일 (2026-09-24 · 0230) =====
  // 재무 > 거래등록에서 거래를 등록하면서, 또는 거래목록에서 행을 펼쳐 영수증 파일(사진·PDF·CFDI XML)을 붙인다.
  //  · 거래 1건당 여러 파일(최대 20). 파일당 원본 8MB.
  //  · 보기: 거래목록과 같은 가시성(계좌 열람권한·세부차단·비공개 고정비).
  //  · 올리기: 디렉터 · 그 거래 등록자 · 계좌 운영권한자 · 계좌 미지정(회사 공통) 거래.
  //    영수증은 금액·계좌를 바꾸지 않으므로 **승인된 거래에도 수정요청 없이** 붙일 수 있다.
  //  · 지우기: 디렉터 또는 올린 본인.
  //  · 목록 응답에는 file_data 를 싣지 않는다(무겁다). 보기는 단건 GET 으로.
  async function loadTxnForFiles(req, reply, txnId) {
    if (!Number.isInteger(txnId) || txnId <= 0) { reply.code(400).send({ error: 'bad_id' }); return null; }
    if (!(await txnFilesReady())) { reply.code(503).send({ error: 'migration_required', migration: '0230' }); return null; }
    const t = (await query(
      `SELECT id, account_id, is_private, created_by FROM transactions WHERE id=$1 AND deleted_at IS NULL`, [txnId])).rows[0];
    if (!t) { reply.code(404).send({ error: 'not_found' }); return null; }
    const perm = req.ctx.perm;
    const visible = txnVisibleTo(perm, t, { allow: allowedDetailAccountIds(perm), block: blockedDetailAccountIds(perm) });
    if (!visible) { reply.code(404).send({ error: 'not_found' }); return null; }
    const canAttach = canAttachTxnFile(perm, t, { visible, canOperate: canOperateAccount(perm, t.account_id) });
    return { t, canAttach };
  }

  // ===== 0258 전자결재 문서를 증빙(영수증 대용)으로 — 고를 수 있는 회차 · 연결 · 해제 =====
  //   고를 수 있는 회차: 승인완료·미삭제 문서 · 중단 아님 · 아직 거래등록 실적이 없는 회차.
  app.get('/api/transactions/approval-options', { preHandler: [authGuard, requirePage('transactions')] }, async (req) => {
    const ready = await approvalFinReady(query);
    return { ready, items: ready ? await approvalOptions(query, { search: req.query.q }) : [] };
  });
  // 이미 등록한 실적(지출)에 전자결재 회차를 증빙으로 연결 → 그 회차 예정은 빠지고 회차 집행완료
  app.post('/api/transactions/:id/approval-link', { preHandler: [authGuard, requirePage('transactions')] }, async (req, reply) => {
    const id = Number(req.params.id);
    const pid = Number(req.body?.payment_id);
    if (!Number.isInteger(pid) || pid <= 0) return reply.code(400).send({ error: 'payment_id_required' });
    const ctx = await loadTxnForFiles(req, reply, id);
    if (!ctx) return reply;
    if (!ctx.canAttach) return reply.code(403).send({ error: 'forbidden' });
    const out = await withTx(async (c) => {
      const cq = c.query.bind(c);
      const t = (await cq(`SELECT id, status, direction FROM transactions WHERE id=$1 AND deleted_at IS NULL FOR UPDATE`, [id])).rows[0];
      if (!t) return { code: 404, error: 'not_found' };
      if (t.status !== 'actual' || t.direction !== 'out') return { code: 409, error: 'approval_needs_actual_out' };
      if ((await cq(`SELECT 1 FROM approval_payments WHERE txn_id=$1`, [id])).rows.length) return { code: 409, error: 'txn_already_linked' };
      const lk = await lockPaymentForLink(cq, pid);
      if (lk.error) return { code: 409, error: lk.error };
      if (lk.planTxnId) await cq(`UPDATE transactions SET deleted_at=now(), updated_by=$2 WHERE id=$1 AND status='plan'`, [lk.planTxnId, req.ctx.perm.userId]);
      await cq(`UPDATE approval_payments SET txn_id=$2 WHERE id=$1`, [pid, id]);
      await syncApprovalDoc(cq, lk.docId, req.ctx.perm.userId);
      return { ok: true, doc_id: lk.docId, plan_removed: lk.planTxnId || null };
    });
    if (out.error) return reply.code(out.code).send({ error: out.error });
    await logEvent({ userId: req.ctx.perm.userId, action: 'update', target: `transaction:${id}`, detail: { approval_link: pid, plan_removed: out.plan_removed } });
    return out;
  });
  // 연결 해제 — 거래등록으로 집행한 회차는 미집행으로 돌아가고 예정이 다시 생긴다(사후승인까지 끝난 문서는 불가)
  app.delete('/api/transactions/:id/approval-link', { preHandler: [authGuard, requirePage('transactions')] }, async (req, reply) => {
    const id = Number(req.params.id);
    const ctx = await loadTxnForFiles(req, reply, id);
    if (!ctx) return reply;
    if (!ctx.canAttach) return reply.code(403).send({ error: 'forbidden' });
    const lockNo = await approvalCloseLock(query, id);
    if (lockNo) return reply.code(409).send({ error: 'approval_closed', doc_no: lockNo });
    const out = await withTx(async (c) => {
      const cq = c.query.bind(c);
      const t = (await cq(`SELECT status FROM transactions WHERE id=$1 FOR UPDATE`, [id])).rows[0];
      if (!t || t.status !== 'actual') return { code: 409, error: 'not_actual' };
      const rows = (await cq(`UPDATE approval_payments SET txn_id=NULL WHERE txn_id=$1 RETURNING document_id`, [id])).rows;
      if (!rows.length) return { code: 404, error: 'not_linked' };
      for (const r of rows) await syncApprovalDoc(cq, Number(r.document_id), req.ctx.perm.userId);
      return { ok: true };
    });
    if (out.error) return reply.code(out.code).send({ error: out.error });
    await logEvent({ userId: req.ctx.perm.userId, action: 'update', target: `transaction:${id}`, detail: { approval_unlink: true } });
    return out;
  });

  app.get('/api/transactions/:id/files', { preHandler: [authGuard, requirePage('transactions')] }, async (req, reply) => {
    const ctx = await loadTxnForFiles(req, reply, Number(req.params.id));
    if (!ctx) return reply;
    const rows = (await query(
      `SELECT f.id, f.file_name, f.mime_type, f.file_size, f.uploaded_by, f.uploaded_at, u.name AS uploaded_by_name
         FROM transaction_files f
         LEFT JOIN users u ON u.id = f.uploaded_by
        WHERE f.transaction_id = $1
        ORDER BY f.uploaded_at ASC, f.id ASC`, [Number(req.params.id)])).rows;
    const perm = req.ctx.perm;
    const apLink = (await approvalLinksForTxns(query, [Number(req.params.id)]))[Number(req.params.id)] || null;   // 0258 전자결재 증빙
    return {
      can_attach: ctx.canAttach,
      max_files: TXN_FILE_MAX_PER_TXN,
      approval: apLink,
      can_unlink_approval: !!apLink && ctx.canAttach,
      items: rows.map((f) => ({
        id: Number(f.id), file_name: f.file_name || null, mime_type: f.mime_type,
        file_size: f.file_size == null ? null : Number(f.file_size),
        uploaded_by_name: f.uploaded_by_name || null, uploaded_at: f.uploaded_at,
        can_delete: canDeleteTxnFile(perm, f),
      })),
    };
  });

  // body: { file_name, data(dataURL) }
  app.post('/api/transactions/:id/files', { preHandler: [authGuard, requirePage('transactions')] }, async (req, reply) => {
    const txnId = Number(req.params.id);
    const ctx = await loadTxnForFiles(req, reply, txnId);
    if (!ctx) return reply;
    if (!ctx.canAttach) return reply.code(403).send({ error: 'forbidden' });
    const b = req.body || {};
    const v = validateTxnFileDataUrl(b.data);
    if (!v.ok) return reply.code(400).send({ error: 'invalid_file', note: v.error });
    const n = Number((await query(`SELECT COUNT(*) AS n FROM transaction_files WHERE transaction_id=$1`, [txnId])).rows[0].n);
    if (n >= TXN_FILE_MAX_PER_TXN) return reply.code(409).send({ error: 'too_many_files', max: TXN_FILE_MAX_PER_TXN });
    const ins = (await query(
      `INSERT INTO transaction_files (transaction_id, file_name, mime_type, file_data, file_size, uploaded_by)
       VALUES ($1,$2,$3,$4,$5,$6) RETURNING id, uploaded_at`,
      [txnId, cleanFileName(b.file_name), v.mime, b.data, v.bytes, req.ctx.perm.userId])).rows[0];
    await logEvent({ userId: req.ctx.perm.userId, action: 'create', target: `transaction:${txnId}`,
      detail: { receipt_file: Number(ins.id), mime: v.mime, bytes: v.bytes } });
    return { ok: true, id: Number(ins.id), uploaded_at: ins.uploaded_at };
  });

  // 단일 파일(보기용) — 인증 헤더가 필요해 화면이 fetch → Blob → 새 창으로 연다.
  app.get('/api/transactions/files/:fileId', { preHandler: [authGuard, requirePage('transactions')] }, async (req, reply) => {
    const fid = Number(req.params.fileId);
    if (!Number.isInteger(fid) || fid <= 0) return reply.code(400).send({ error: 'bad_id' });
    if (!(await txnFilesReady())) return reply.code(503).send({ error: 'migration_required', migration: '0230' });
    const f = (await query(`SELECT id, transaction_id, file_name, mime_type, file_data FROM transaction_files WHERE id=$1`, [fid])).rows[0];
    if (!f) return reply.code(404).send({ error: 'not_found' });
    const ctx = await loadTxnForFiles(req, reply, Number(f.transaction_id));
    if (!ctx) return reply;
    return { id: Number(f.id), transaction_id: Number(f.transaction_id), file_name: f.file_name || null, mime_type: f.mime_type, file_data: f.file_data };
  });

  app.delete('/api/transactions/files/:fileId', { preHandler: [authGuard, requirePage('transactions')] }, async (req, reply) => {
    const fid = Number(req.params.fileId);
    if (!Number.isInteger(fid) || fid <= 0) return reply.code(400).send({ error: 'bad_id' });
    if (!(await txnFilesReady())) return reply.code(503).send({ error: 'migration_required', migration: '0230' });
    const f = (await query(`SELECT id, transaction_id, file_name, uploaded_by FROM transaction_files WHERE id=$1`, [fid])).rows[0];
    if (!f) return reply.code(404).send({ error: 'not_found' });
    const ctx = await loadTxnForFiles(req, reply, Number(f.transaction_id));
    if (!ctx) return reply;
    if (!canDeleteTxnFile(req.ctx.perm, f)) return reply.code(403).send({ error: 'forbidden' });
    await query(`DELETE FROM transaction_files WHERE id=$1`, [fid]);
    await logEvent({ userId: req.ctx.perm.userId, action: 'delete', target: `transaction:${f.transaction_id}`,
      detail: { receipt_file: fid, file_name: f.file_name || null } });
    return { ok: true };
  });

  // 운반비 인보이스 배분 내역(거래 드릴다운) — 거래 1건의 균등 배분 결과.
  app.get('/api/transactions/:id/freight-allocations', { preHandler: [authGuard, requirePage('transactions')] }, async (req, reply) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) return reply.code(400).send({ error: 'bad_id' });
    const rows = (await query(
      `SELECT fa.sales_invoice_id, fa.amount_mxn, fa.customer_id,
              c.name AS customer_name, si.sat_no, to_char(si.inv_date,'YYYY-MM-DD') AS inv_date, si.total_mxn AS invoice_total_mxn
         FROM transaction_freight_allocations fa
         JOIN sales_invoices si ON si.id = fa.sales_invoice_id
         JOIN customers c ON c.id = fa.customer_id
        WHERE fa.transaction_id = $1
        ORDER BY fa.id`, [id])).rows;
    return { items: rows.map((x) => ({
      sales_invoice_id: Number(x.sales_invoice_id),
      amount_mxn: Number(x.amount_mxn),
      customer_id: Number(x.customer_id),
      customer_name: x.customer_name,
      sat_no: x.sat_no || null,
      inv_date: x.inv_date,
      invoice_total_mxn: Number(x.invoice_total_mxn),
    })), total_mxn: rows.reduce((s, x) => s + Number(x.amount_mxn), 0) };
  });

  // 승인 대기(디렉터) — 담당자가 올린 미승인 지출
  // 0383: 같은 묶음(이체 출금·입금 / SAT 세목)의 다른 거래 id 목록. 마이그레이션 전이면 [].
  async function groupMates(id, q = query) {
    if (!(await moveReady(q))) return [];
    const rows = (await q(
      `SELECT t2.id FROM transactions t1 JOIN transactions t2 ON t2.move_group_id=t1.move_group_id AND t2.id<>t1.id AND t2.deleted_at IS NULL
        WHERE t1.id=$1 AND t1.move_group_id IS NOT NULL`, [id])).rows;
    return rows.map((r) => Number(r.id));
  }
  async function isMoveLocked(t) {
    // 구분 거래(이체·SAT·차입)는 직접 수정·수정요청 불가 — 삭제 후 전용 버튼으로 다시 등록
    return !!(t && ((t.move_type && t.move_type !== 'general') || t.move_group_id));
  }

  app.get('/api/transactions/pending-approval', { preHandler: [authGuard, requireDirector] }, async () => {
    const rows = (await query(
      `SELECT t.id, t.txn_date, t.direction, t.amount, t.currency, t.amount_mxn, t.category_code, cat.name AS category_name,
              a.name AS account_name, t.memo, u.name AS created_by_name
         FROM transactions t
         LEFT JOIN accounts a ON a.id=t.account_id
         LEFT JOIN categories cat ON cat.code=t.category_code
         LEFT JOIN users u ON u.id=t.created_by
        WHERE t.approved=false AND t.deleted_at IS NULL AND t.kind='general'
        ORDER BY t.txn_date DESC, t.id DESC`)).rows;
    return { items: rows.map((t) => ({ ...t, amount: Number(t.amount), amount_mxn: Number(t.amount_mxn) })) };
  });

  app.post('/api/transactions/:id/approve', { preHandler: [authGuard, requireDirector] }, async (req, reply) => {
    const id = Number(req.params.id);
    const r = await query(`UPDATE transactions SET approved=true, updated_by=$1 WHERE id=$2 AND approved=false AND deleted_at IS NULL RETURNING id`, [req.ctx.perm.userId, id]);
    if (!r.rows[0]) return reply.code(409).send({ error: 'not_pending' });
    // 0383: 이체·SAT 묶음은 함께 승인(한쪽만 잔액에 반영되는 일 방지)
    const grp = await groupMates(id);
    if (grp.length) await query(`UPDATE transactions SET approved=true, updated_by=$1 WHERE id = ANY($2::bigint[]) AND approved=false AND deleted_at IS NULL`, [req.ctx.perm.userId, grp]);
    await logEvent({ userId: req.ctx.perm.userId, action: 'update', target: `transaction:${id}`, detail: { approved: true, group_with: grp.length ? grp : undefined } });
    return { ok: true };
  });

  app.post('/api/transactions/:id/reject', { preHandler: [authGuard, requireDirector] }, async (req, reply) => {
    const id = Number(req.params.id);
    const lockNo = await approvalCloseLock(query, id);
    if (lockNo) return reply.code(409).send({ error: 'approval_closed', doc_no: lockNo });
    const grpR = await groupMates(id);
    const r = await query(`UPDATE transactions SET deleted_at=now(), updated_by=$1 WHERE id=$2 AND approved=false AND deleted_at IS NULL RETURNING id`, [req.ctx.perm.userId, id]);
    if (!r.rows[0]) return reply.code(409).send({ error: 'not_pending' });
    if (grpR.length) await query(`UPDATE transactions SET deleted_at=now(), updated_by=$1 WHERE id = ANY($2::bigint[]) AND deleted_at IS NULL`, [req.ctx.perm.userId, grpR]);
    await logEvent({ userId: req.ctx.perm.userId, action: 'update', target: `transaction:${id}`, detail: { rejected: true, group_with: grpR.length ? grpR : undefined } });
    await afterTxnChange(id, req.ctx.perm.userId);   // 0258 전자결재 회차 미집행으로
    return { ok: true };
  });

  // ===== 거래 수정/삭제 =====
  // amount_mxn 계산: 입력값 우선 → (실제)거래일 캐시 → 오늘. 예정은 오늘.
  async function calcMxn(currency, amount, fxIn, status, txnDate) {
    let fx = 1;
    if (currency === 'USD') {
      if (Number(fxIn) > 0) fx = Number(fxIn);
      else if (status === 'actual') fx = await getRateForDate(txnDate);
      else fx = (await getUsdMxnRate()).rate;
    }
    return { fx, amountMxn: r2(Number(amount) * fx) };
  }

  // 미승인 일반 거래: 등록자/디렉터가 바로 수정 (잔액 영향 없음)
  app.patch('/api/transactions/:id', { preHandler: [authGuard, requirePage('transactions')] }, async (req, reply) => {
    const id = Number(req.params.id);
    const t = (await query(`SELECT * FROM transactions WHERE id=$1 AND deleted_at IS NULL`, [id])).rows[0];
    if (!t) return reply.code(404).send({ error: 'not_found' });
    if (t.is_private && req.ctx.perm.role !== 'director') return reply.code(404).send({ error: 'not_found' });
    if (t.kind !== 'general' || t.sales_invoice_id) return reply.code(409).send({ error: 'sales_linked_readonly' });
    if (await isMoveLocked(t)) return reply.code(409).send({ error: 'move_reenter', note: '이체·환전·SAT·차입 거래는 수정할 수 없습니다 — 삭제 후 다시 등록하세요.' });
    if (t.approved) return reply.code(409).send({ error: 'already_approved_use_request' });
    const isDir = req.ctx.perm.role === 'director';
    // 미승인 거래의 직접 수정은 등록 본인 또는 디렉터만(승인된 건은 수정요청 경로 사용).
    if (!isDir && Number(t.created_by) !== Number(req.ctx.perm.userId)) {
      return reply.code(403).send({ error: 'not_owner' });
    }
    const b = req.body || {};
    // 옮길/현재 계좌 모두 운영권한 필요.
    const targetAcc = b.account_id ?? t.account_id;
    if (!canOperateAccount(req.ctx.perm, t.account_id) || (targetAcc != null && !canOperateAccount(req.ctx.perm, targetAcc))) {
      return reply.code(403).send({ error: 'account_not_operable' });
    }
    const direction = b.direction === 'in' ? 'in' : (b.direction === 'out' ? 'out' : t.direction);
    const currency = ['MXN', 'USD'].includes(b.currency) ? b.currency : t.currency;
    const amount = b.amount != null ? Number(b.amount) : Number(t.amount);
    const txnDate = b.txn_date || t.txn_date;
    const { fx, amountMxn } = await calcMxn(currency, amount, b.fx_rate, t.status, txnDate);
    // 필드가 body에 있으면 null=비우기(계정과목 '(없음)'·메모 지움), 없으면 기존값 유지.
    // (기존 `?? t.x`는 null을 '변경 없음'으로 삼켜 비우기가 불가능했음)
    const newCat = ('category_code' in b) ? (b.category_code || null) : t.category_code;
    // 운반비(6160) 고객·인보이스 태그 — 수정에서도 고르게 (fin-1013fr)
    const tag = await parseFreightTag(query, b);
    if (tag.error) return reply.code(400).send({ error: tag.error });
    await withTx(async (c) => {
      const cq = c.query.bind(c);
      await cq(
        `UPDATE transactions SET account_id=$1, txn_date=$2, direction=$3, amount=$4, currency=$5, fx_rate=$6, amount_mxn=$7,
           category_code=$8, memo=$9, receipt_no=$10, updated_by=$11 WHERE id=$12`,
        [b.account_id ?? t.account_id, b.txn_date || t.txn_date, direction, r2(amount), currency, fx, amountMxn,
         newCat,
         ('memo' in b) ? (b.memo || null) : t.memo,
         b.receipt_no !== undefined ? ((b.receipt_no && String(b.receipt_no).trim()) ? String(b.receipt_no).trim().slice(0, 60) : null) : t.receipt_no,
         req.ctx.perm.userId, id]);
      // 태그 교체 또는(태그 미전송 시) 기존 배분행을 새 금액으로 균등 재분할.
      await syncFreightTag(cq, id, { categoryCode: newCat, prevCategoryCode: t.category_code, amountMxn, tag });
    });
    await logEvent({ userId: req.ctx.perm.userId, action: 'update', target: `transaction:${id}`, detail: { direct_edit: true, freight_tag: tag.set ? (tag.invRows.length || 'customer') : undefined } });
    await afterTxnChange(id, req.ctx.perm.userId);   // 0258 연결 전자결재 실적 갱신
    return { ok: true };
  });

  // 승인된 일반 거래: 수정 요청 (원본 유지)
  app.post('/api/transactions/:id/edit-request', { preHandler: [authGuard, requirePage('transactions')] }, async (req, reply) => {
    const id = Number(req.params.id);
    const t = (await query(`SELECT * FROM transactions WHERE id=$1 AND deleted_at IS NULL`, [id])).rows[0];
    if (!t) return reply.code(404).send({ error: 'not_found' });
    if (t.is_private && req.ctx.perm.role !== 'director') return reply.code(404).send({ error: 'not_found' });
    if (t.kind !== 'general' || t.sales_invoice_id) return reply.code(409).send({ error: 'sales_linked_readonly' });
    if (await isMoveLocked(t)) return reply.code(409).send({ error: 'move_reenter', note: '이체·환전·SAT·차입 거래는 수정할 수 없습니다 — 삭제 후 다시 등록하세요.' });
    if (!t.approved) return reply.code(409).send({ error: 'not_approved_edit_directly' });
    if (t.change_status) return reply.code(409).send({ error: 'change_in_progress' });
    const payload = req.body?.payload || {};
    // 운반비 태그가 실려 있으면 요청 시점에 먼저 검증(승인 때 실패하지 않도록) (fin-1013fr)
    const tagChk = await parseFreightTag(query, payload);
    if (tagChk.error) return reply.code(400).send({ error: tagChk.error });
    const r = await query(
      `INSERT INTO txn_change_requests (txn_id, req_type, payload, reason, requested_by) VALUES ($1,'edit',$2,$3,$4) RETURNING id`,
      [id, JSON.stringify(payload), req.body?.reason || null, req.ctx.perm.userId]);
    await query(`UPDATE transactions SET change_status='edit_pending' WHERE id=$1`, [id]);
    await logEvent({ userId: req.ctx.perm.userId, action: 'create', target: `txn_change_request:${r.rows[0].id}`, detail: { type: 'edit', txn: id } });
    return { id: r.rows[0].id, status: 'pending' };
  });

  // 승인된 일반 거래: 삭제 요청
  app.post('/api/transactions/:id/delete-request', { preHandler: [authGuard, requirePage('transactions')] }, async (req, reply) => {
    const id = Number(req.params.id);
    const t = (await query(`SELECT id, kind, sales_invoice_id, approved, change_status, is_private FROM transactions WHERE id=$1 AND deleted_at IS NULL`, [id])).rows[0];
    if (!t) return reply.code(404).send({ error: 'not_found' });
    if (t.is_private && req.ctx.perm.role !== 'director') return reply.code(404).send({ error: 'not_found' });
    if (t.kind !== 'general' || t.sales_invoice_id) return reply.code(409).send({ error: 'sales_linked_readonly' });
    if (!t.approved) return reply.code(409).send({ error: 'not_approved_delete_directly' });
    if (t.change_status) return reply.code(409).send({ error: 'change_in_progress' });
    const r = await query(
      `INSERT INTO txn_change_requests (txn_id, req_type, payload, reason, requested_by) VALUES ($1,'delete',NULL,$2,$3) RETURNING id`,
      [id, req.body?.reason || null, req.ctx.perm.userId]);
    await query(`UPDATE transactions SET change_status='delete_pending' WHERE id=$1`, [id]);
    await logEvent({ userId: req.ctx.perm.userId, action: 'create', target: `txn_change_request:${r.rows[0].id}`, detail: { type: 'delete', txn: id } });
    return { id: r.rows[0].id, status: 'pending' };
  });

  // 변경요청 대기 목록(디렉터)
  app.get('/api/transactions/change-requests/pending', { preHandler: [authGuard, requireDirector] }, async () => {
    const rows = (await query(
      `SELECT cr.id, cr.txn_id, cr.req_type, cr.payload, cr.reason, cr.requested_at,
              t.txn_date, t.direction, t.amount, t.currency, t.amount_mxn, t.category_code, t.account_id, t.memo,
              a.name AS account_name, cat.name AS category_name, u.name AS requested_by_name
         FROM txn_change_requests cr
         JOIN transactions t ON t.id=cr.txn_id
         LEFT JOIN accounts a ON a.id=t.account_id
         LEFT JOIN categories cat ON cat.code=t.category_code
         LEFT JOIN users u ON u.id=cr.requested_by
        WHERE cr.status='pending' ORDER BY cr.requested_at`)).rows;
    return { items: rows };
  });

  // 변경요청 상세(전/후 비교)
  app.get('/api/transactions/change-requests/:id/detail', { preHandler: [authGuard, requireDirector] }, async (req, reply) => {
    const reqId = Number(req.params.id);
    const cr = (await query(`SELECT * FROM txn_change_requests WHERE id=$1`, [reqId])).rows[0];
    if (!cr) return reply.code(404).send({ error: 'not_found' });
    const t = (await query(
      `SELECT t.*, a.name AS account_name, cat.name AS category_name FROM transactions t
         LEFT JOIN accounts a ON a.id=t.account_id LEFT JOIN categories cat ON cat.code=t.category_code WHERE t.id=$1`, [cr.txn_id])).rows[0];
    const orig = {
      account_id: t.account_id, account_name: t.account_name, txn_date: toYMD(t.txn_date), direction: t.direction,
      amount: Number(t.amount), currency: t.currency, fx_rate: Number(t.fx_rate), amount_mxn: Number(t.amount_mxn),
      category_code: t.category_code, category_name: t.category_name, memo: t.memo, receipt_no: t.receipt_no,
    };
    if (cr.req_type === 'delete') return { type: 'delete', reason: cr.reason, orig };
    const p = typeof cr.payload === 'string' ? JSON.parse(cr.payload) : (cr.payload || {});
    const direction = p.direction === 'in' ? 'in' : (p.direction === 'out' ? 'out' : t.direction);
    const currency = ['MXN', 'USD'].includes(p.currency) ? p.currency : t.currency;
    const amount = p.amount != null ? Number(p.amount) : Number(t.amount);
    const { fx, amountMxn } = await calcMxn(currency, amount, p.fx_rate, t.status, p.txn_date || t.txn_date);
    let accName = orig.account_name;
    if (p.account_id != null && p.account_id !== t.account_id) {
      accName = (await query(`SELECT name FROM accounts WHERE id=$1`, [p.account_id])).rows[0]?.name || null;
    }
    const next = {
      account_id: p.account_id ?? t.account_id, account_name: accName, txn_date: p.txn_date || orig.txn_date, direction,
      amount, currency, fx_rate: fx, amount_mxn: amountMxn,
      category_code: ('category_code' in p) ? (p.category_code || null) : t.category_code, // null=비우기(승인적용과 동일 규칙)
      memo: ('memo' in p) ? (p.memo || null) : t.memo,
      receipt_no: p.receipt_no !== undefined ? p.receipt_no : t.receipt_no,
    };
    // 운반비 태그(전/후) — 요청에 태그가 실렸거나 계정이 6160 에서 바뀔 때만 비교 표시 (fin-1013fr)
    const fLabel = (custName, invIds) => invIds.length ? ('인보이스 ' + invIds.map((x) => '#' + x).join(', ')) : (custName ? ('고객 ' + custName) : '미지정');
    const origAlloc = (await query(`SELECT sales_invoice_id FROM transaction_freight_allocations WHERE transaction_id=$1 ORDER BY id`, [t.id])).rows.map((x) => Number(x.sales_invoice_id));
    const origCust = t.customer_id ? (await query(`SELECT name FROM customers WHERE id=$1`, [t.customer_id])).rows[0]?.name || ('#' + t.customer_id) : null;
    orig.freight = t.category_code === FREIGHT_OUT_CODE ? fLabel(origCust, origAlloc) : null;
    const pTagged = ('customer_id' in p) || ('freight_invoice_ids' in p);
    if (next.category_code !== FREIGHT_OUT_CODE) next.freight = null;
    else if (!pTagged) next.freight = orig.freight;
    else {
      const ids = Array.isArray(p.freight_invoice_ids) ? p.freight_invoice_ids.map(Number) : [];
      const nc = (!ids.length && p.customer_id) ? ((await query(`SELECT name FROM customers WHERE id=$1`, [Number(p.customer_id)])).rows[0]?.name || ('#' + p.customer_id)) : null;
      next.freight = fLabel(nc, ids);
    }
    return { type: 'edit', reason: cr.reason, orig, next };
  });

  // 변경요청 승인(디렉터) — 잔액은 거래행에서 자동 재계산되므로 행을 갱신/소프트삭제만
  app.post('/api/transactions/change-requests/:id/approve', { preHandler: [authGuard, requireDirector] }, async (req, reply) => {
    const reqId = Number(req.params.id);
    const userId = req.ctx.perm.userId;
    const out = await withTx(async (c) => {
      const cr = (await c.query(`SELECT * FROM txn_change_requests WHERE id=$1`, [reqId])).rows[0];
      if (!cr || cr.status !== 'pending') return { error: 'not_pending' };
      const t = (await c.query(`SELECT * FROM transactions WHERE id=$1 AND deleted_at IS NULL`, [cr.txn_id])).rows[0];
      if (!t) return { error: 'txn_not_found' };
      if (cr.req_type === 'delete') {
        const lockNo = await approvalCloseLock(c.query.bind(c), t.id);
        if (lockNo) return { error: 'approval_closed', doc_no: lockNo };
        await c.query(`UPDATE transactions SET deleted_at=now(), change_status=NULL, updated_by=$1 WHERE id=$2`, [userId, t.id]);
        const mates = await groupMates(Number(t.id), c.query.bind(c));   // 0383 묶음 함께 삭제
        if (mates.length) await c.query(`UPDATE transactions SET deleted_at=now(), change_status=NULL, updated_by=$1 WHERE id = ANY($2::bigint[]) AND deleted_at IS NULL`, [userId, mates]);
      } else {
        const p = typeof cr.payload === 'string' ? JSON.parse(cr.payload) : (cr.payload || {});
        const direction = p.direction === 'in' ? 'in' : (p.direction === 'out' ? 'out' : t.direction);
        const currency = ['MXN', 'USD'].includes(p.currency) ? p.currency : t.currency;
        const amount = p.amount != null ? Number(p.amount) : Number(t.amount);
        const newDate = p.txn_date || t.txn_date;
        let fx = 1;
        if (currency === 'USD') {
          if (Number(p.fx_rate) > 0) fx = Number(p.fx_rate);
          else if (t.status === 'actual') fx = await getRateForDate(newDate);
          else fx = (await getUsdMxnRate()).rate;
        }
        const amountMxn = r2(amount * fx);
        const newCat = ('category_code' in p) ? (p.category_code || null) : t.category_code; // null=비우기
        const cq = c.query.bind(c);
        const tag = await parseFreightTag(cq, p);   // 운반비 태그(fin-1013fr) — 요청 후 인보이스가 지워졌으면 승인 중단
        if (tag.error) return { error: tag.error };
        await c.query(
          `UPDATE transactions SET account_id=$1, txn_date=$2, direction=$3, amount=$4, currency=$5, fx_rate=$6, amount_mxn=$7,
             category_code=$8, memo=$9, receipt_no=$10, change_status=NULL, updated_by=$11 WHERE id=$12`,
          [p.account_id ?? t.account_id, p.txn_date || t.txn_date, direction, r2(amount), currency, fx, amountMxn,
           newCat,
           ('memo' in p) ? (p.memo || null) : t.memo,
           p.receipt_no !== undefined ? ((p.receipt_no && String(p.receipt_no).trim()) ? String(p.receipt_no).trim().slice(0, 60) : null) : t.receipt_no,
           userId, t.id]);
        // 태그 교체 또는 기존 배분행 금액 재분할(종전엔 승인 경로에서 재분할이 빠져 있었다)
        await syncFreightTag(cq, Number(t.id), { categoryCode: newCat, prevCategoryCode: t.category_code, amountMxn, tag });
      }
      await c.query(`UPDATE txn_change_requests SET status='approved', decided_by=$1, decided_at=now() WHERE id=$2`, [userId, reqId]);
      await syncApprovalByTxn(c.query.bind(c), Number(t.id), userId);   // 0258 연결 전자결재 실적 갱신/되돌림
      return { ok: true, type: cr.req_type };
    });
    if (out.error) return reply.code(409).send(out);
    await logEvent({ userId, action: 'update', target: `txn_change_request:${reqId}`, detail: { approved: true, type: out.type } });
    return out;
  });

  // 변경요청 반려(디렉터) — 원본 복귀
  app.post('/api/transactions/change-requests/:id/reject', { preHandler: [authGuard, requireDirector] }, async (req, reply) => {
    const reqId = Number(req.params.id);
    const out = await withTx(async (c) => {
      const cr = (await c.query(`SELECT * FROM txn_change_requests WHERE id=$1`, [reqId])).rows[0];
      if (!cr || cr.status !== 'pending') return { error: 'not_pending' };
      await c.query(`UPDATE txn_change_requests SET status='rejected', decided_by=$1, decided_at=now() WHERE id=$2`, [req.ctx.perm.userId, reqId]);
      await c.query(`UPDATE transactions SET change_status=NULL WHERE id=$1`, [cr.txn_id]);
      return { ok: true };
    });
    if (out.error) return reply.code(409).send(out);
    await logEvent({ userId: req.ctx.perm.userId, action: 'update', target: `txn_change_request:${reqId}`, detail: { rejected: true } });
    return out;
  });

  // ===== 매출 AR 반제(입금 배분) =====
  // 미수 고객 목록(미반제 인보이스가 있는 고객 + 미수 합계 + 선수금)
  app.get('/api/ar/customers', { preHandler: [authGuard, requirePage('settlement')] }, async (req) => {
    const vis = visibleTeamIds(req.ctx.perm);
    const cargs = []; let cTeam = '';
    if (vis !== null) { cargs.push(vis); cTeam = ` AND c.team_id = ANY($${cargs.length})`; }
    const rows = (await query(
      `SELECT c.id, c.code, c.name,
              COALESCE(SUM(s.total_mxn),0) - COALESCE(SUM(pa.paid),0) AS outstanding,
              COALESCE(adv.advance,0) AS advance
         FROM customers c
         JOIN sales_invoices s ON s.customer_id=c.id AND s.deleted_at IS NULL AND s.status='posted'
         LEFT JOIN (SELECT invoice_id, SUM(amount) AS paid FROM sales_payment_allocations GROUP BY invoice_id) pa ON pa.invoice_id=s.id
         LEFT JOIN (SELECT customer_id, SUM(advance_amount) AS advance FROM sales_payments GROUP BY customer_id) adv ON adv.customer_id=c.id
        WHERE c.deleted_at IS NULL${cTeam}
        GROUP BY c.id, c.code, c.name, adv.advance
       HAVING COALESCE(SUM(s.total_mxn),0) - COALESCE(SUM(pa.paid),0) >= 0.5
        ORDER BY outstanding DESC`, cargs)).rows;
    return { items: rows.map((r) => ({ ...r, outstanding: Number(r.outstanding), advance: Number(r.advance) })) };
  });

  // 한 고객의 미반제 인보이스(오래된 순) + 미수금
  app.get('/api/ar/open-invoices', { preHandler: [authGuard, requirePage('settlement')] }, async (req) => {
    const customerId = Number(req.query.customer_id);
    if (!customerId) return { items: [], advance: 0 };
    // 팀 가드: 담당팀 밖 고객 id 직접 조회 차단(영업담당 등). 디렉터·영업지원(vis=null)은 통과.
    const vis = visibleTeamIds(req.ctx.perm);
    if (vis !== null) {
      const ct = (await query(`SELECT team_id FROM customers WHERE id=$1`, [customerId])).rows[0];
      if (!ct || !canViewTeam(req.ctx.perm, ct.team_id)) return { items: [], advance: 0 };
    }
    const rows = (await query(
      `SELECT s.id, s.sat_no, s.inv_date, s.due_date, s.total_mxn,
              COALESCE(pa.paid,0) AS paid, s.total_mxn - COALESCE(pa.paid,0) AS outstanding
         FROM sales_invoices s
         LEFT JOIN (SELECT invoice_id, SUM(amount) AS paid FROM sales_payment_allocations GROUP BY invoice_id) pa ON pa.invoice_id=s.id
        WHERE s.customer_id=$1 AND s.deleted_at IS NULL AND s.status='posted'
          AND s.total_mxn - COALESCE(pa.paid,0) >= 0.5
        ORDER BY s.inv_date, s.id`, [customerId])).rows;
    const adv = (await query(`SELECT COALESCE(SUM(advance_amount),0) AS a FROM sales_payments WHERE customer_id=$1`, [customerId])).rows[0];
    return {
      items: rows.map((r) => ({ id: r.id, sat_no: r.sat_no, inv_date: r.inv_date, due_date: r.due_date,
        total_mxn: Number(r.total_mxn), paid: Number(r.paid), outstanding: r2(Number(r.outstanding)) })),
      advance: Number(adv.a),
    };
  });

  // 반제용 계좌 목록(최소 정보: 이름·통화) — 잔액(balance/open_balance) 미노출.
  // /api/accounts 는 잔액까지 주므로 transactions 권한이 필요. 반제만 하는 사용자(settlement)는 이걸 사용.
  app.get('/api/ar/accounts', { preHandler: [authGuard, requirePage('settlement')] }, async () => {
    const rows = (await query(
      `SELECT id, name, currency FROM accounts WHERE deleted_at IS NULL ORDER BY id`)).rows;
    return { items: rows };
  });

  // 입금(반제) 생성 — 통지(미배분 입금) **부분 배분** 지원
  // body: { customer_id, deposit_id, allocations:[{invoice_id, amount}], close_deposit?, receipt?, memo }
  //  - 기본(close_deposit 미지정): 배분한 만큼만 통지에서 소진하고, 잔여가 남으면 통지는 pending 유지.
  //    → 인박스에 "부분배분 · 잔여 MX$X" 로 계속 보이고 다른 인보이스에 이어서 반제할 수 있다.
  //  - close_deposit=true: 남은 잔여를 선수금(과입금)으로 확정하고 통지를 닫는다.
  //    (allocations 를 비우고 close_deposit=true 만 보내면 "잔여 전액 선수금 처리")
  //  - 잔여가 BD_REMAIN_EPS(0.5) 미만인 센타보 먼지는 자동으로 선수금 처리되며 통지가 닫힌다.
  app.post('/api/ar/payments', { preHandler: [authGuard, requirePage('settlement')] }, async (req, reply) => {
    const b = req.body || {};
    const customerId = Number(b.customer_id);
    const depositId = Number(b.deposit_id);
    const wantClose = b.close_deposit === true || b.close_deposit === 'true' || b.close_deposit === 1;
    const allocations = Array.isArray(b.allocations) ? b.allocations.filter((a) => Number(a.amount) > 0).map((a) => ({ invoice_id: Number(a.invoice_id), amount: r2(a.amount) })) : [];
    if (!customerId) return reply.code(400).send({ error: 'missing_fields' });
    // 통지 우선 강제: 반제는 반드시 미배분 입금(통지)에 연결. 계좌·입금일·금액은 통지에서 확정(클라이언트 값 무시).
    if (!Number.isInteger(depositId) || depositId <= 0) return reply.code(400).send({ error: 'deposit_required' });
    // 입금증(은행 입금증 등) 첨부 — 선택. 있으면 형식·크기 검증 후 입금건에 함께 저장.
    let receipt = null;
    if (b.receipt) {
      const rv = validateReceiptDataUrl(b.receipt);
      if (!rv.ok) return reply.code(400).send({ error: 'invalid_receipt', detail: rv.error });
      receipt = { data: b.receipt, name: b.receipt_name || null, mime: rv.mime };
    }
    const userId = req.ctx.perm.userId;
    const out = await withTx(async (c) => {
      // 통지 잠금 + 상태 확인. 계좌·입금일은 통지에서 확정. 금액 상한은 통지 **잔여**.
      const dep = (await c.query(
        `SELECT id, account_id, deposit_date, amount, COALESCE(allocated_amount,0) AS allocated_amount, status
           FROM bank_deposits_pending WHERE id=$1 FOR UPDATE`, [depositId])).rows[0];
      if (!dep) return { error: 'deposit_not_found' };
      if (dep.status !== 'pending') return { error: 'deposit_not_pending', status: dep.status };
      const accountId = Number(dep.account_id);
      // node-pg는 DATE를 JS Date 객체로 반환 → String().slice(0,10)은 "Mon Jul 13"(연도 잘림)이 되어
      // pay_date INSERT가 invalid input syntax로 터짐(반제 500의 원인). toYMD로 안전 변환.
      const payDate = toYMD(dep.deposit_date);
      if (!payDate) return { error: 'bad_deposit_date' };
      const depTotal = r2(Number(dep.amount));
      const depUsed = r2(Number(dep.allocated_amount));
      const depRemain = r2(depTotal - depUsed);           // 이번에 쓸 수 있는 한도
      if (!(depRemain > 0.001)) return { error: 'deposit_exhausted', deposit: depTotal, used: depUsed };
      // 현재 미수금 맵(검증용) — 이 고객 인보이스만
      const inv = (await c.query(
        `SELECT s.id, s.total_mxn - COALESCE(pa.paid,0) AS outstanding
           FROM sales_invoices s
           LEFT JOIN (SELECT invoice_id, SUM(amount) AS paid FROM sales_payment_allocations GROUP BY invoice_id) pa ON pa.invoice_id=s.id
          WHERE s.customer_id=$1 AND s.deleted_at IS NULL AND s.status='posted'`, [customerId])).rows;
      const outMap = {}; inv.forEach((r) => { outMap[r.id] = r2(Number(r.outstanding)); });
      // 배분 대상 인보이스는 반드시 이 고객 소속(통지 고객)이어야 함
      for (const a of allocations) { if (outMap[a.invoice_id] == null) return { error: 'invalid_allocations', detail: [{ invoice_id: a.invoice_id, error: 'not_customer_invoice' }] }; }
      const sumAlloc = r2(allocations.reduce((s, a) => s + a.amount, 0));
      // 통지 잔여 상한: 배분 합계는 통지의 **남은 금액**을 초과할 수 없다.
      if (sumAlloc - depRemain > 0.001) return { error: 'allocations_exceed_deposit', deposit: depRemain, sum: sumAlloc };
      // 이번 반제 후 통지에 남는 금액.
      const remainAfter = r2(depRemain - sumAlloc);
      // 닫기 요청이거나 잔여가 센타보 먼지(0.5 미만)면 → 잔여를 선수금으로 확정하고 통지를 닫는다.
      const closing = wantClose || remainAfter < BD_REMAIN_EPS;
      const advance = closing ? remainAfter : 0;
      // 이번 입금 헤더 금액 = 배분합 + (닫을 때만) 잔여 선수금. 부분 배분이면 배분합 그대로.
      const amount = r2(sumAlloc + advance);
      if (!(amount > 0.001)) return { error: 'nothing_to_allocate' };
      const v = validateAllocations(amount, allocations, outMap, advance);
      if (!v.ok) return { error: 'invalid_allocations', detail: v.errors };
      // 헤더
      const pay = (await c.query(
        `INSERT INTO sales_payments (customer_id, pay_date, account_id, amount, advance_amount, memo, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
        [customerId, payDate, accountId, amount, advance, b.memo || null, userId])).rows[0];
      // 배분별 실제 입금 거래 + 배분행
      for (const a of allocations) {
        const txn = (await c.query(
          `INSERT INTO transactions (account_id, txn_date, direction, amount, currency, fx_rate, amount_mxn, category_code, status, kind, approved, owner_id, sales_invoice_id, memo, created_by)
           VALUES ($1,$2,'in',$3,'MXN',1,$3,'4010','actual','payment',true,$4,$5,$6,$4) RETURNING id`,
          [accountId, payDate, a.amount, userId, a.invoice_id, `입금 반제 (인보이스 #${a.invoice_id})`])).rows[0];
        await c.query(`INSERT INTO sales_payment_allocations (payment_id, invoice_id, amount, txn_id) VALUES ($1,$2,$3,$4)`, [pay.id, a.invoice_id, a.amount, txn.id]);
      }
      // 선수금(과입금)
      if (advance > 0.001) {
        const at = (await c.query(
          `INSERT INTO transactions (account_id, txn_date, direction, amount, currency, fx_rate, amount_mxn, category_code, status, kind, approved, owner_id, memo, created_by)
           VALUES ($1,$2,'in',$3,'MXN',1,$3,'2030','actual','advance',true,$4,$5,$4) RETURNING id`,
          [accountId, payDate, advance, userId, '선수금(과입금)'])).rows[0];
        await c.query(`UPDATE sales_payments SET advance_txn_id=$1 WHERE id=$2`, [at.id, pay.id]);
      }
      // 입금증 저장(있으면)
      if (receipt) {
        await c.query(
          `INSERT INTO sales_payment_docs (payment_id, file_name, mime_type, file_data, uploaded_by)
           VALUES ($1,$2,$3,$4,$5)`,
          [pay.id, receipt.name, receipt.mime, receipt.data, userId]);
      }
      // 배분한 인보이스의 「매출 입금예정」을 잔액에 맞춘다(완납이면 예정 소멸).
      for (const a of allocations) await syncArPlanTxn(c, a.invoice_id);
      // 통지 ↔ 반제 링크(한 통지 : 여러 반제). 부분 배분을 몇 번 하든 이력이 남는다.
      await c.query(
        `INSERT INTO bank_deposit_payments (deposit_id, payment_id, amount, created_by)
         VALUES ($1,$2,$3,$4) ON CONFLICT (deposit_id, payment_id) DO NOTHING`,
        [depositId, pay.id, amount, userId]);
      // 통지 소진액 갱신. 잔여가 남으면 pending 유지(→ 인박스에 "부분배분 · 잔여"로 계속 표시),
      // 다 소진했으면 allocated 로 닫는다. FOR UPDATE 로 잠갔으므로 경합 없음.
      //   ※ 통지 → 실거래는 배분한 금액만큼만 생성되므로 이중계상은 여전히 구조적으로 불가.
      const depUpd = (await c.query(
        `UPDATE bank_deposits_pending
            SET allocated_amount = COALESCE(allocated_amount,0) + $1::numeric,
                payment_id   = $2,
                status       = CASE WHEN $3::boolean THEN 'allocated' ELSE 'pending' END,
                allocated_by = CASE WHEN $3::boolean THEN $4::bigint ELSE allocated_by END,
                allocated_at = CASE WHEN $3::boolean THEN now() ELSE allocated_at END
          WHERE id=$5 AND status='pending' RETURNING id`,
        [amount, pay.id, closing, userId, depositId])).rows[0];
      if (!depUpd) return { error: 'deposit_not_pending' };
      return {
        id: Number(pay.id), amount, advance, allocated: sumAlloc, receipt: !!receipt, deposit_linked: true,
        deposit_closed: closing,
        deposit_total: depTotal,
        deposit_used: r2(depUsed + amount),
        deposit_remaining: closing ? 0 : r2(depTotal - depUsed - amount),
      };
    });
    if (out.error) {
      const code = (out.error === 'invalid_allocations' || out.error === 'deposit_not_pending') ? 409
        : (out.error === 'deposit_not_found') ? 404 : 400;
      return reply.code(code).send(out);
    }
    await logEvent({ userId, action: 'create', target: `sales_payment:${out.id}`, detail: { amount: out.amount, advance: out.advance, receipt: out.receipt, deposit_id: depositId, deposit_closed: out.deposit_closed, deposit_remaining: out.deposit_remaining } });
    return out;
  });

  // ===== 미배분 입금함 (bank_deposits_pending) =====
  // 재무담당/디렉터가 은행에 들어온 매출 입금을 '통지'로 등록 → 영업지원이 수금/정산에서 반제.
  // 등록은 transactions 미생성(이중계상 방지). 반제 시점에만 거래 1건 생성됨.
  function _bdCanRegister(perm) { return perm.role === 'director' || perm.role === 'treasury' || perm.role === 'hr_admin'; }
  function _bdCanNotify(perm) { return perm.role === 'director' || perm.role === 'sales_support'; }

  // 등록 (디렉터·재무) — 은행 입금내역 스크린캡처 첨부 필수(file: data URL, 이미지/PDF 8MB↓)
  app.post('/api/bank-deposits', { preHandler: [authGuard] }, async (req, reply) => {
    if (!_bdCanRegister(req.ctx.perm)) return reply.code(403).send({ error: 'forbidden' });
    const b = req.body || {};
    const accountId = Number(b.account_id), amount = r2(b.amount);
    if (!accountId || !b.deposit_date || !(amount > 0)) return reply.code(400).send({ error: 'missing_fields' });
    if (!b.file) return reply.code(400).send({ error: 'file_required', note: '은행계좌 입금내역을 스크린캡춰해서 업로드해주세요' });
    const fv = validateReceiptDataUrl(b.file);
    if (!fv.ok) return reply.code(400).send({ error: 'invalid_file', detail: fv.error });
    const userId = req.ctx.perm.userId;
    // 중복 등록 방지 — 같은 계좌·같은 입금일·같은 금액의 통지가 이미 있으면 되묻는다.
    //   (2026-09-02: LUEMI 7,280.57 한 건이 통지 3건으로 등록돼, 각 통지에 반쪽씩 반제가 걸리는
    //    바람에 어느 쪽도 닫히지 않고 인박스에 유령으로 남았다. 통장에 한 번 들어온 돈은 통지도 한 건이다.)
    //   의도적인 같은 금액 2회 입금이면 화면에서 confirm_duplicate=true 로 다시 보낸다.
    if (!b.confirm_duplicate) {
      const dup = (await query(
        `SELECT id, status, COALESCE(allocated_amount,0) AS allocated_amount
           FROM bank_deposits_pending
          WHERE account_id=$1 AND deposit_date=$2 AND amount=$3::numeric AND status <> 'void'
          ORDER BY id`, [accountId, b.deposit_date, amount])).rows;
      if (dup.length) {
        return reply.code(409).send({
          error: 'duplicate_suspect',
          count: dup.length,
          existing: dup.map((x) => ({ id: Number(x.id), status: x.status, allocated_amount: Number(x.allocated_amount) })),
        });
      }
    }
    const out = await withTx(async (c) => {
      const r = await c.query(
        `INSERT INTO bank_deposits_pending (account_id, deposit_date, amount, payer_memo, customer_id, note, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
        [accountId, b.deposit_date, amount, b.payer_memo || null, b.customer_id ? Number(b.customer_id) : null, b.note || null, userId]);
      const id = Number(r.rows[0].id);
      await c.query(
        `INSERT INTO bank_deposit_docs (deposit_id, file_name, mime_type, file_data, uploaded_by)
         VALUES ($1,$2,$3,$4,$5)`,
        [id, b.file_name || null, fv.mime, b.file, userId]);
      return { id };
    });
    await logEvent({ userId, action: 'create', target: `bank_deposit:${out.id}`, detail: { amount, file: true } });
    return out;
  });

  // 목록 (디렉터·재무·정산권한자) — status=pending(기본) | all
  app.get('/api/bank-deposits', { preHandler: [authGuard] }, async (req) => {
    const perm = req.ctx.perm;
    const allowed = perm.role === 'director' || perm.role === 'treasury' || perm.role === 'hr_admin' || pageAllowed(perm, 'settlement', req.ctx.isRegistered);
    if (!allowed) return { items: [] };
    const status = String((req.query && req.query.status) || 'pending').toLowerCase();
    const where = status === 'all' ? '' : `WHERE d.status='pending'`;
    // ap: 이 통지에 이미 붙은 반제(부분 배분)에서 실제 배분된 고객 — 잔여를 이어서 반제할 때 쓴다.
    const rows = (await query(
      `SELECT d.id, d.deposit_date, d.account_id, a.name AS account_name, d.amount, d.payer_memo,
              COALESCE(d.allocated_amount,0) AS allocated_amount,
              d.amount - COALESCE(d.allocated_amount,0) AS remaining,
              d.customer_id, c.name AS customer_name, d.status, d.created_by, u.name AS created_by_name,
              (rd.user_id IS NOT NULL) AS read_by_me,
              (fd.deposit_id IS NOT NULL) AS has_file,
              (SELECT COUNT(*) FROM bank_deposits_pending x
                WHERE x.account_id=d.account_id AND x.deposit_date=d.deposit_date
                  AND x.amount=d.amount AND x.status <> 'void') AS dup_count,
              ap.customer_id AS alloc_customer_id, ac.name AS alloc_customer_name
         FROM bank_deposits_pending d
         LEFT JOIN accounts a ON a.id=d.account_id
         LEFT JOIN customers c ON c.id=d.customer_id
         LEFT JOIN users u ON u.id=d.created_by
         LEFT JOIN bank_deposit_reads rd ON rd.deposit_id=d.id AND rd.user_id=$1
         LEFT JOIN bank_deposit_docs fd ON fd.deposit_id=d.id
         LEFT JOIN LATERAL (
           SELECT p.customer_id FROM bank_deposit_payments bp
             JOIN sales_payments p ON p.id=bp.payment_id
            WHERE bp.deposit_id=d.id ORDER BY bp.created_at DESC LIMIT 1
         ) ap ON true
         LEFT JOIN customers ac ON ac.id=ap.customer_id
         ${where}
        ORDER BY d.created_at DESC`, [perm.userId])).rows;
    return {
      items: rows.map((x) => {
        const amount = Number(x.amount);
        const used = Number(x.allocated_amount || 0);
        const remaining = Number(x.remaining);
        return {
          ...x, id: Number(x.id), account_id: Number(x.account_id), amount,
          allocated_amount: used, remaining, partial: used > 0.001 && remaining > 0.001,
          dup_count: Number(x.dup_count || 1),
          customer_id: x.customer_id != null ? Number(x.customer_id) : null,
          alloc_customer_id: x.alloc_customer_id != null ? Number(x.alloc_customer_id) : null,
          read_by_me: x.read_by_me === true, has_file: x.has_file === true,
        };
      }),
    };
  });

  // 폴링용 안읽음 (디렉터·영업지원만 결과). 자기 등록·이미 읽은 건 제외.
  app.get('/api/bank-deposits/unread', { preHandler: [authGuard] }, async (req) => {
    const perm = req.ctx.perm;
    if (!_bdCanNotify(perm)) return { count: 0, items: [] };
    const rows = (await query(
      `SELECT d.id, d.deposit_date, a.name AS account_name, d.amount, d.payer_memo
         FROM bank_deposits_pending d
         LEFT JOIN accounts a ON a.id=d.account_id
         LEFT JOIN bank_deposit_reads rd ON rd.deposit_id=d.id AND rd.user_id=$1
        WHERE d.status='pending' AND rd.user_id IS NULL AND COALESCE(d.created_by,0) <> $1
          AND COALESCE(d.allocated_amount,0) <= 0.001
        ORDER BY d.created_at DESC`, [perm.userId])).rows;
    const items = rows.map((x) => ({ ...x, id: Number(x.id), amount: Number(x.amount) }));
    return { count: items.length, items };
  });

  // 읽음 처리(멱등) — 로그인 누구나
  app.post('/api/bank-deposits/read', { preHandler: [authGuard] }, async (req) => {
    const ids = Array.isArray(req.body && req.body.ids) ? req.body.ids.map(Number).filter((n) => Number.isInteger(n)) : [];
    const userId = req.ctx.perm.userId;
    for (const id of ids) {
      await query(
        `INSERT INTO bank_deposit_reads (deposit_id, user_id) VALUES ($1,$2)
         ON CONFLICT (deposit_id, user_id) DO NOTHING`, [id, userId]);
    }
    return { ok: true, marked: ids.length };
  });

  // 취소 (디렉터·재무) — pending 만. allocated 면 409.
  app.post('/api/bank-deposits/:id/void', { preHandler: [authGuard] }, async (req, reply) => {
    if (!_bdCanRegister(req.ctx.perm)) return reply.code(403).send({ error: 'forbidden' });
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) return reply.code(400).send({ error: 'bad_id' });
    const userId = req.ctx.perm.userId;
    // 부분 배분된 통지는 이미 실거래(반제)가 있으므로 취소 불가 — 반제를 먼저 되돌려야 한다.
    const r = await query(
      `UPDATE bank_deposits_pending SET status='void', voided_by=$1, voided_at=now()
        WHERE id=$2 AND status='pending' AND COALESCE(allocated_amount,0) <= 0.001 RETURNING id`, [userId, id]);
    if (!r.rows[0]) {
      const cur = (await query(`SELECT status, COALESCE(allocated_amount,0) AS used FROM bank_deposits_pending WHERE id=$1`, [id])).rows[0];
      if (!cur) return reply.code(404).send({ error: 'not_found' });
      if (cur.status === 'pending') return reply.code(409).send({ error: 'has_allocation', allocated_amount: Number(cur.used) });
      return reply.code(409).send({ error: 'not_pending', status: cur.status });
    }
    await logEvent({ userId, action: 'update', target: `bank_deposit:${id}`, detail: { voided: true } });
    return { ok: true, id };
  });

  // 캡처 파일 보기 (디렉터·재무·정산권한자) — 통지의 은행 입금내역 스크린캡처
  app.get('/api/bank-deposits/:id/file', { preHandler: [authGuard] }, async (req, reply) => {
    const perm = req.ctx.perm;
    const allowed = perm.role === 'director' || perm.role === 'treasury' || perm.role === 'hr_admin' || pageAllowed(perm, 'settlement', req.ctx.isRegistered);
    if (!allowed) return reply.code(403).send({ error: 'forbidden' });
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) return reply.code(400).send({ error: 'bad_id' });
    const r = (await query(`SELECT file_name, mime_type, file_data FROM bank_deposit_docs WHERE deposit_id=$1`, [id])).rows[0];
    if (!r) return reply.code(404).send({ error: 'not_found' });
    return { file_name: r.file_name, mime_type: r.mime_type, file_data: r.file_data };
  });

  // 수정 (디렉터·재무) — pending 만. 계좌·입금일·금액·적요.
  // 캡처 1개 보장: 새 file이 오면 교체, 없으면 기존 캡처가 있어야 저장(레거시 무캡처 통지는 첨부 필수).
  app.patch('/api/bank-deposits/:id', { preHandler: [authGuard] }, async (req, reply) => {
    if (!_bdCanRegister(req.ctx.perm)) return reply.code(403).send({ error: 'forbidden' });
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) return reply.code(400).send({ error: 'bad_id' });
    const cur = (await query(`SELECT status, COALESCE(allocated_amount,0) AS used FROM bank_deposits_pending WHERE id=$1`, [id])).rows[0];
    if (!cur) return reply.code(404).send({ error: 'not_found' });
    if (cur.status !== 'pending') return reply.code(409).send({ error: 'not_pending', status: cur.status });
    // 부분 배분된 통지는 금액·계좌·일자 수정 불가(이미 만들어진 반제 거래와 어긋난다).
    if (Number(cur.used) > 0.001) return reply.code(409).send({ error: 'has_allocation', allocated_amount: Number(cur.used) });
    const b = req.body || {};
    const accountId = Number(b.account_id), amount = r2(b.amount);
    if (!accountId || !b.deposit_date || !(amount > 0)) return reply.code(400).send({ error: 'missing_fields' });
    const userId = req.ctx.perm.userId;
    if (b.file) {
      const fv = validateReceiptDataUrl(b.file);
      if (!fv.ok) return reply.code(400).send({ error: 'invalid_file', detail: fv.error });
      await withTx(async (c) => {
        await c.query(
          `UPDATE bank_deposits_pending
              SET account_id=$1, deposit_date=$2, amount=$3, payer_memo=$4
            WHERE id=$5 AND status='pending'`,
          [accountId, b.deposit_date, amount, b.payer_memo || null, id]);
        await c.query(
          `INSERT INTO bank_deposit_docs (deposit_id, file_name, mime_type, file_data, uploaded_by)
           VALUES ($1,$2,$3,$4,$5)
           ON CONFLICT (deposit_id) DO UPDATE
             SET file_name=EXCLUDED.file_name, mime_type=EXCLUDED.mime_type, file_data=EXCLUDED.file_data,
                 uploaded_by=EXCLUDED.uploaded_by, uploaded_at=now()`,
          [id, b.file_name || null, fv.mime, b.file, userId]);
      });
    } else {
      const hasDoc = (await query(`SELECT 1 FROM bank_deposit_docs WHERE deposit_id=$1`, [id])).rows[0];
      if (!hasDoc) return reply.code(400).send({ error: 'file_required', note: '은행계좌 입금내역을 스크린캡춰해서 업로드해주세요' });
      await query(
        `UPDATE bank_deposits_pending
            SET account_id=$1, deposit_date=$2, amount=$3, payer_memo=$4
          WHERE id=$5 AND status='pending'`,
        [accountId, b.deposit_date, amount, b.payer_memo || null, id]);
    }
    await logEvent({ userId, action: 'update', target: `bank_deposit:${id}`, detail: { edited: true, amount, file: !!b.file } });
    return { ok: true, id };
  });

  // 삭제 (디렉터·재무) — pending|void 만 완전 삭제(하드). allocated·booked 는 실거래가 있어 불가(409).
  app.delete('/api/bank-deposits/:id', { preHandler: [authGuard] }, async (req, reply) => {
    if (!_bdCanRegister(req.ctx.perm)) return reply.code(403).send({ error: 'forbidden' });
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) return reply.code(400).send({ error: 'bad_id' });
    const cur = (await query(`SELECT status, COALESCE(allocated_amount,0) AS used FROM bank_deposits_pending WHERE id=$1`, [id])).rows[0];
    if (!cur) return reply.code(404).send({ error: 'not_found' });
    if (cur.status !== 'pending' && cur.status !== 'void') {
      return reply.code(409).send({ error: 'has_transaction', status: cur.status });
    }
    // 부분 배분(반제 거래 존재) 중인 통지는 삭제 불가 — 반제를 먼저 되돌려야 한다.
    if (Number(cur.used) > 0.001) return reply.code(409).send({ error: 'has_allocation', allocated_amount: Number(cur.used) });
    const userId = req.ctx.perm.userId;
    await query(`DELETE FROM bank_deposits_pending WHERE id=$1`, [id]); // bank_deposit_reads 는 ON DELETE CASCADE
    await logEvent({ userId, action: 'delete', target: `bank_deposit:${id}`, detail: { hard: true, prevStatus: cur.status } });
    return { ok: true, id };
  });

  // 수입 전환 (디렉터 전용) — pending 을 일반 수입 거래 1건으로 직접 기표.
  //  반제 경로 대신 디렉터가 "거래등록 수입"으로 확정. 입금은 booked 로 닫혀 반제 인박스에서 사라짐(이중계상 불가).
  app.post('/api/bank-deposits/:id/book-income', { preHandler: [authGuard] }, async (req, reply) => {
    if (req.ctx.perm.role !== 'director') return reply.code(403).send({ error: 'director_only' });
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) return reply.code(400).send({ error: 'bad_id' });
    const dep = (await query(
      `SELECT id, account_id, deposit_date, amount, payer_memo, status, COALESCE(allocated_amount,0) AS used
         FROM bank_deposits_pending WHERE id=$1`, [id])).rows[0];
    if (!dep) return reply.code(404).send({ error: 'not_found' });
    if (dep.status !== 'pending') return reply.code(409).send({ error: 'not_pending', status: dep.status });
    // 부분 배분된 통지는 수입 전환 불가(반제 거래와 이중계상). 반제를 먼저 되돌려야 한다.
    if (Number(dep.used) > 0.001) return reply.code(409).send({ error: 'has_allocation', allocated_amount: Number(dep.used) });
    const b = req.body || {};
    // 기본값은 입금 정보. 디렉터가 계좌·일자·금액·적요·계정과목을 덮어쓸 수 있음.
    const accountId = Number(b.account_id || dep.account_id);
    const txnDate = b.txn_date || toYMD(dep.deposit_date); // Date 객체 안전 변환(반제 500과 동일 패턴 예방)
    const amount = r2(b.amount != null ? b.amount : dep.amount);
    const categoryCode = b.category_code || null;
    const memo = (b.memo != null ? b.memo : (dep.payer_memo || '')) || null;
    if (!accountId || !txnDate || !(amount > 0)) return reply.code(400).send({ error: 'missing_fields' });
    const userId = req.ctx.perm.userId;
    // 일반 수입 거래 1건(actual/general/approved). MXN, fx=1.
    const tr = await query(
      `INSERT INTO transactions
         (account_id, txn_date, direction, amount, currency, fx_rate, amount_mxn, category_code, status, kind, approved, owner_id, memo, created_by)
       VALUES ($1,$2,'in',$3,'MXN',1,$3,$4,'actual','general',true,$5,$6,$5) RETURNING id`,
      [accountId, txnDate, amount, categoryCode, userId, memo]);
    const txnId = Number(tr.rows[0].id);
    const upd = await query(
      `UPDATE bank_deposits_pending
          SET status='booked', txn_id=$1, booked_by=$2, booked_at=now()
        WHERE id=$3 AND status='pending' RETURNING id`,
      [txnId, userId, id]);
    if (!upd.rows[0]) {
      // 경합(사이에 상태 변경) → 방금 만든 거래 취소하고 409.
      await query(`DELETE FROM transactions WHERE id=$1`, [txnId]);
      const now = (await query(`SELECT status FROM bank_deposits_pending WHERE id=$1`, [id])).rows[0];
      return reply.code(409).send({ error: 'not_pending', status: now ? now.status : 'gone' });
    }
    await logEvent({ userId, action: 'create', target: `transaction:${txnId}`, detail: { from_bank_deposit: id, amount } });
    await logEvent({ userId, action: 'update', target: `bank_deposit:${id}`, detail: { booked: true, txn_id: txnId } });
    return { ok: true, id, txn_id: txnId, amount_mxn: amount };
  });

  // 입금 이력
  app.get('/api/ar/payments', { preHandler: [authGuard, requirePage('settlement')] }, async (req) => {
    const cond = []; const args = [];
    if (req.query.customer_id) { args.push(Number(req.query.customer_id)); cond.push(`p.customer_id=$${args.length}`); }
    const vis = visibleTeamIds(req.ctx.perm);
    if (vis !== null) { args.push(vis); cond.push(`c.team_id = ANY($${args.length})`); }
    const where = cond.length ? 'WHERE ' + cond.join(' AND ') : '';
    const rows = (await query(
      `SELECT p.id, p.pay_date, p.amount, p.advance_amount, p.memo, c.code AS customer_code, c.name AS customer_name,
              a.name AS account_name,
              (SELECT json_agg(json_build_object('invoice_id', al.invoice_id, 'amount', al.amount) ORDER BY al.invoice_id)
                 FROM sales_payment_allocations al WHERE al.payment_id=p.id) AS allocations
         FROM sales_payments p
         JOIN customers c ON c.id=p.customer_id
         JOIN accounts a ON a.id=p.account_id
         ${where}
        ORDER BY p.pay_date DESC, p.id DESC LIMIT 100`, args)).rows;
    return { items: rows.map((r) => ({ ...r, amount: Number(r.amount), advance_amount: Number(r.advance_amount) })) };
  });

  // ===== 선수금(과입금) 관리 =====
  // 배경: 통지 잔여를 선수금으로 확정했거나, 배분을 지웠는데 선수금이 남아 헤더만 남은 입금건은
  //   배분(allocation)이 0건이라 인보이스 수금내역 드릴다운 어디에도 나타나지 않는다
  //   ("반제가 사라지고 선수금으로만 보인다"의 정체). 이 화면이 그 유일한 진입점이다.
  // 의미: sales_payments.advance_amount = **아직 인보이스에 배분되지 않고 남은 선수금**.
  //   배분하면 그만큼 줄고, 0이 되면 목록에서 사라진다.

  // 선수금이 남아 있는 입금건 목록 (settlement 열람권 · 팀 범위 적용)
  app.get('/api/ar/advances', { preHandler: [authGuard, requirePage('settlement')] }, async (req) => {
    const args = []; const cond = [`p.advance_amount >= 0.5`];
    if (req.query.customer_id) { args.push(Number(req.query.customer_id)); cond.push(`p.customer_id=$${args.length}`); }
    const vis = visibleTeamIds(req.ctx.perm);
    if (vis !== null) { args.push(vis); cond.push(`c.team_id = ANY($${args.length})`); }
    const rows = (await query(
      `SELECT p.id, to_char(p.pay_date,'YYYY-MM-DD') AS pay_date, p.amount, p.advance_amount, p.memo,
              p.customer_id, c.code AS customer_code, c.name AS customer_name,
              p.account_id, a.name AS account_name, u.name AS created_by_name,
              COALESCE(al.cnt,0) AS alloc_count, COALESCE(al.sum_amount,0) AS allocated,
              bp.deposit_id
         FROM sales_payments p
         JOIN customers c ON c.id=p.customer_id
         LEFT JOIN accounts a ON a.id=p.account_id
         LEFT JOIN users u ON u.id=p.created_by
         LEFT JOIN (SELECT payment_id, COUNT(*) AS cnt, SUM(amount) AS sum_amount
                      FROM sales_payment_allocations GROUP BY payment_id) al ON al.payment_id=p.id
         LEFT JOIN bank_deposit_payments bp ON bp.payment_id=p.id
        WHERE ${cond.join(' AND ')}
        ORDER BY p.pay_date DESC, p.id DESC
        LIMIT 200`, args)).rows;
    return {
      items: rows.map((r) => ({
        id: Number(r.id), pay_date: r.pay_date, amount: r2(Number(r.amount)),
        advance_amount: r2(Number(r.advance_amount)), allocated: r2(Number(r.allocated)),
        alloc_count: Number(r.alloc_count), memo: r.memo || null,
        customer_id: Number(r.customer_id), customer_code: r.customer_code, customer_name: r.customer_name,
        account_id: r.account_id == null ? null : Number(r.account_id), account_name: r.account_name || null,
        created_by_name: r.created_by_name || null,
        deposit_id: r.deposit_id == null ? null : Number(r.deposit_id),
      })),
    };
  });

  // 선수금을 인보이스에 배분(적용) — 디렉터 전용.
  //   현금은 이미 계좌에 들어와 있다(선수금 2030 거래로 기표됨). 따라서 **새 현금을 만들지 않고**
  //   선수금 거래(2030 부채)를 배분액만큼 줄이고, 같은 금액의 매출수금 거래(4010)를 만든다.
  //   → 계좌 잔액은 그대로, 돈만 "선수금 → 매출수금"으로 이동. 이중계상 없음.
  //   body: { allocations:[{invoice_id, amount}] }
  //   권한(2026-10-02): 디렉터 + 영업지원(반제 담당) — 통지 반제와 같은 _bdCanNotify. [입금 취소]는 디렉터 전용 유지.
  app.post('/api/ar/advances/:id/apply', { preHandler: [authGuard, requirePage('settlement')] }, async (req, reply) => {
    if (!_bdCanNotify(req.ctx.perm)) return reply.code(403).send({ error: 'forbidden' });
    const pid = Number(req.params.id);
    if (!pid) return reply.code(400).send({ error: 'bad_id' });
    const b = req.body || {};
    const allocations = Array.isArray(b.allocations)
      ? b.allocations.filter((a) => Number(a.amount) > 0).map((a) => ({ invoice_id: Number(a.invoice_id), amount: r2(a.amount) }))
      : [];
    if (!allocations.length) return reply.code(400).send({ error: 'no_allocations' });
    const userId = req.ctx.perm.userId;
    const out = await withTx(async (c) => {
      const pay = (await c.query(
        `SELECT id, customer_id, account_id, to_char(pay_date,'YYYY-MM-DD') AS pay_date,
                advance_amount, advance_txn_id
           FROM sales_payments WHERE id=$1 FOR UPDATE`, [pid])).rows[0];
      if (!pay) return { error: 'not_found' };
      const advance = r2(Number(pay.advance_amount || 0));
      if (!(advance > 0.005)) return { error: 'no_advance' };
      const sum = r2(allocations.reduce((s, a) => s + a.amount, 0));
      if (sum - advance > 0.001) return { error: 'exceeds_advance', advance, sum };

      // 대상 인보이스는 같은 고객 · 발행(posted) · 미수 범위 안이어야 한다.
      const inv = (await c.query(
        `SELECT s.id, s.total_mxn - COALESCE(pa.paid,0) AS outstanding
           FROM sales_invoices s
           LEFT JOIN (SELECT invoice_id, SUM(amount) AS paid FROM sales_payment_allocations GROUP BY invoice_id) pa ON pa.invoice_id=s.id
          WHERE s.customer_id=$1 AND s.deleted_at IS NULL AND s.status='posted'`, [pay.customer_id])).rows;
      const outMap = {}; inv.forEach((r) => { outMap[r.id] = r2(Number(r.outstanding)); });
      for (const a of allocations) {
        if (outMap[a.invoice_id] == null) return { error: 'invalid_allocations', detail: [{ invoice_id: a.invoice_id, error: 'not_customer_invoice' }] };
        if (a.amount - outMap[a.invoice_id] > 0.001) return { error: 'invalid_allocations', detail: [{ invoice_id: a.invoice_id, error: 'over_outstanding', outstanding: outMap[a.invoice_id] }] };
      }

      const accountId = Number(pay.account_id);
      const payDate = pay.pay_date;
      for (const a of allocations) {
        const txn = (await c.query(
          `INSERT INTO transactions (account_id, txn_date, direction, amount, currency, fx_rate, amount_mxn, category_code, status, kind, approved, owner_id, sales_invoice_id, memo, created_by)
           VALUES ($1,$2,'in',$3,'MXN',1,$3,'4010','actual','payment',true,$4,$5,$6,$4) RETURNING id`,
          [accountId, payDate, a.amount, userId, a.invoice_id, `선수금 배분 (인보이스 #${a.invoice_id})`])).rows[0];
        await c.query(
          `INSERT INTO sales_payment_allocations (payment_id, invoice_id, amount, txn_id, kind) VALUES ($1,$2,$3,$4,'cash')`,
          [pid, a.invoice_id, a.amount, txn.id]);
      }

      for (const a of allocations) await syncArPlanTxn(c, a.invoice_id);
      // 선수금 잔여 갱신 + 2030 선수금 거래를 배분액만큼 축소(0 이면 소프트 삭제).
      const left = r2(advance - sum);
      if (pay.advance_txn_id) {
        if (left > 0.005) {
          await c.query(
            `UPDATE transactions SET amount=$1, amount_mxn=$1, updated_by=$2 WHERE id=$3 AND deleted_at IS NULL`,
            [left, userId, pay.advance_txn_id]);
        } else {
          await c.query(
            `UPDATE transactions SET deleted_at=now(), updated_by=$1 WHERE id=$2 AND deleted_at IS NULL`,
            [userId, pay.advance_txn_id]);
        }
      }
      await c.query(
        `UPDATE sales_payments SET advance_amount=$1, advance_txn_id=$2 WHERE id=$3`,
        [left, left > 0.005 ? pay.advance_txn_id : null, pid]);
      return { ok: true, applied: sum, advance_left: left, customer_id: Number(pay.customer_id) };
    });
    if (out.error) {
      const code = (out.error === 'not_found') ? 404
        : (out.error === 'invalid_allocations') ? 409 : 400;
      return reply.code(code).send(out);
    }
    await logEvent({ userId, action: 'update', target: `sales_payment:${pid}`, detail: { advance_applied: out.applied, advance_left: out.advance_left, allocations } });
    return out;
  });

  // 수금 상세: 오픈 인보이스 전체 목록(회사/팀/영업담당자/고객 토글은 프런트에서 그룹·필터)
  // 각 행: 고객·팀·담당자 + 청구액(total_mxn)·입금(반제합)·잔액(outstanding) + 연체여부/일수
  app.get('/api/ar/open-list', { preHandler: [authGuard, requirePage('settlement')] }, async (req) => {
    const includeClosed = ['1', 'true', 'yes', 'on'].includes(String((req.query && req.query.closed) || '').toLowerCase());
    const vis = visibleTeamIds(req.ctx.perm);
    const oargs = []; let oTeam = '';
    if (vis !== null) { oargs.push(vis); oTeam = ` AND c.team_id = ANY($${oargs.length})`; }
    const rows = (await query(
      `SELECT s.id, s.sat_no, s.folio_no,
              to_char(s.inv_date,'YYYY-MM-DD') AS inv_date,
              to_char(s.due_date,'YYYY-MM-DD') AS due_date,
              s.total_mxn,
              COALESCE(pa.paid,0) AS paid,
              (s.total_mxn - COALESCE(pa.paid,0)) AS outstanding,
              (s.due_date IS NOT NULL AND s.due_date < CURRENT_DATE AND (s.total_mxn - COALESCE(pa.paid,0)) >= 0.5) AS is_overdue,
              CASE WHEN s.due_date IS NOT NULL THEN (CURRENT_DATE - s.due_date) ELSE NULL END AS day_diff,
              to_char(sd.settled_dt,'YYYY-MM-DD') AS settled_date,
              CASE WHEN s.due_date IS NOT NULL AND sd.settled_dt IS NOT NULL
                   THEN (sd.settled_dt - s.due_date) ELSE NULL END AS settled_delay,
              COALESCE(sd.has_nc,false) AS settled_has_nc,
              c.id AS customer_id, c.code AS customer_code, c.name AS customer_name, c.rfc AS customer_rfc, c.phone AS customer_phone,
              c.team_id, t.name AS team_name,
              c.owner_id, u.name AS owner_name
         FROM sales_invoices s
         JOIN customers c ON c.id=s.customer_id AND c.deleted_at IS NULL
         LEFT JOIN sales_teams t ON t.id=c.team_id
         LEFT JOIN users u ON u.id=c.owner_id
         LEFT JOIN (SELECT invoice_id, SUM(amount) AS paid FROM sales_payment_allocations GROUP BY invoice_id) pa ON pa.invoice_id=s.id
         ${AR_SETTLED_SQL} sd ON sd.invoice_id=s.id
        WHERE s.deleted_at IS NULL AND s.status='posted'${oTeam}
          ${includeClosed ? '' : 'AND (s.total_mxn - COALESCE(pa.paid,0)) >= 0.5'}
        ORDER BY ((s.total_mxn - COALESCE(pa.paid,0)) < 0.5), s.due_date NULLS LAST, s.inv_date, s.id`, oargs)).rows;
    return {
      today: new Date().toISOString().slice(0, 10),
      items: rows.map((r) => ({
        id: Number(r.id), sat_no: r.sat_no, folio_no: r.folio_no || null, inv_date: r.inv_date, due_date: r.due_date,
        total_mxn: r2(Number(r.total_mxn)), paid: r2(Number(r.paid)), outstanding: r2(Number(r.outstanding)),
        paid_full: arIsPaid(r2(Number(r.outstanding))),
        overdue: !!r.is_overdue, day_diff: r.day_diff == null ? null : Number(r.day_diff),
        settled_date: r.settled_date || null,
        settled_delay: r.settled_delay == null ? null : Number(r.settled_delay),
        settled_has_nc: r.settled_has_nc === true,
        customer_id: Number(r.customer_id), customer_code: r.customer_code, customer_name: r.customer_name,
        customer_rfc: r.customer_rfc || null, customer_phone: r.customer_phone || null,
        team_id: r.team_id == null ? null : Number(r.team_id), team_name: r.team_name || null,
        owner_id: r.owner_id == null ? null : Number(r.owner_id), owner_name: r.owner_name || null,
      })),
    };
  });

  // 한 인보이스의 수금(반제) 내역 + 요약 — 드릴다운용.
  //   각 행: 입금일·금액(배분)·계좌·메모·등록자 + 입금증 첨부 여부.
  app.get('/api/ar/invoice/:id/payments', { preHandler: [authGuard, requirePage('settlement')] }, async (req, reply) => {
    const invId = Number(req.params.id);
    if (!invId) return reply.code(400).send({ error: 'bad_id' });
    const inv = (await query(
      `SELECT s.id, s.sat_no, to_char(s.inv_date,'YYYY-MM-DD') AS inv_date, to_char(s.due_date,'YYYY-MM-DD') AS due_date,
              s.total_mxn, COALESCE(pa.paid,0) AS paid,
              to_char(sd.settled_dt,'YYYY-MM-DD') AS settled_date,
              CASE WHEN s.due_date IS NOT NULL AND sd.settled_dt IS NOT NULL
                   THEN (sd.settled_dt - s.due_date) ELSE NULL END AS settled_delay,
              COALESCE(sd.has_nc,false) AS settled_has_nc,
              c.id AS customer_id, c.code AS customer_code, c.name AS customer_name, c.team_id AS customer_team_id
         FROM sales_invoices s
         JOIN customers c ON c.id=s.customer_id
         LEFT JOIN (SELECT invoice_id, SUM(amount) AS paid FROM sales_payment_allocations GROUP BY invoice_id) pa ON pa.invoice_id=s.id
         ${AR_SETTLED_SQL} sd ON sd.invoice_id=s.id
        WHERE s.id=$1 AND s.deleted_at IS NULL`, [invId])).rows[0];
    if (!inv) return reply.code(404).send({ error: 'not_found' });
    if (!canViewTeam(req.ctx.perm, inv.customer_team_id)) return reply.code(403).send({ error: 'forbidden_team' });
    const rows = (await query(
      `SELECT al.id AS alloc_id, al.amount, p.id AS payment_id, p.account_id,
              to_char(p.pay_date,'YYYY-MM-DD') AS pay_date, p.memo,
              a.name AS account_name, u.name AS created_by_name,
              (d.payment_id IS NOT NULL) AS has_receipt, d.file_name AS receipt_name, d.mime_type AS receipt_mime,
              (p.advance_amount = 0 AND ac.cnt = 1) AS editable
         FROM sales_payment_allocations al
         JOIN sales_payments p ON p.id=al.payment_id
         LEFT JOIN accounts a ON a.id=p.account_id
         LEFT JOIN users u ON u.id=p.created_by
         LEFT JOIN sales_payment_docs d ON d.payment_id=p.id
         LEFT JOIN (SELECT payment_id, COUNT(*) AS cnt FROM sales_payment_allocations GROUP BY payment_id) ac ON ac.payment_id=p.id
        WHERE al.invoice_id=$1
        ORDER BY p.pay_date, al.id`, [invId])).rows;
    const total = r2(Number(inv.total_mxn)), paid = r2(Number(inv.paid)), outstanding = r2(total - paid);
    return {
      invoice: {
        id: Number(inv.id), sat_no: inv.sat_no, inv_date: inv.inv_date, due_date: inv.due_date,
        total_mxn: total, paid, outstanding, paid_full: arIsPaid(outstanding),
        settled_date: inv.settled_date || null,
        settled_delay: inv.settled_delay == null ? null : Number(inv.settled_delay),
        settled_has_nc: inv.settled_has_nc === true,
        customer_id: Number(inv.customer_id), customer_code: inv.customer_code, customer_name: inv.customer_name,
      },
      payments: rows.map((r) => ({
        alloc_id: Number(r.alloc_id), payment_id: Number(r.payment_id), amount: r2(Number(r.amount)),
        pay_date: r.pay_date, memo: r.memo || null,
        account_id: r.account_id == null ? null : Number(r.account_id), account_name: r.account_name || null,
        created_by_name: r.created_by_name || null, editable: !!r.editable,
        has_receipt: !!r.has_receipt, receipt_name: r.receipt_name || null, receipt_mime: r.receipt_mime || null,
      })),
    };
  });

  // 입금증 파일 보기(데이터 URL 반환)
  app.get('/api/ar/payments/:id/receipt/file', { preHandler: [authGuard, requirePage('settlement')] }, async (req, reply) => {
    const pid = Number(req.params.id);
    const row = (await query(`SELECT file_data, file_name, mime_type FROM sales_payment_docs WHERE payment_id=$1`, [pid])).rows[0];
    if (!row) return reply.code(404).send({ error: 'not_found' });
    return { file_data: row.file_data, file_name: row.file_name || null, mime_type: row.mime_type || null };
  });

  // 기존 입금건에 입금증 부착(나중에 업로드/교체)
  app.post('/api/ar/payments/:id/receipt', { preHandler: [authGuard, requirePage('settlement')] }, async (req, reply) => {
    const pid = Number(req.params.id);
    const b = req.body || {};
    const v = validateReceiptDataUrl(b.receipt);
    if (!v.ok) return reply.code(400).send({ error: 'invalid_receipt', detail: v.error });
    const exists = (await query(`SELECT id FROM sales_payments WHERE id=$1`, [pid])).rows[0];
    if (!exists) return reply.code(404).send({ error: 'not_found' });
    await query(
      `INSERT INTO sales_payment_docs (payment_id, file_name, mime_type, file_data, uploaded_by)
       VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (payment_id) DO UPDATE
         SET file_name=EXCLUDED.file_name, mime_type=EXCLUDED.mime_type, file_data=EXCLUDED.file_data,
             uploaded_by=EXCLUDED.uploaded_by, uploaded_at=now()`,
      [pid, b.receipt_name || null, v.mime, b.receipt, req.ctx.perm.userId]);
    await logEvent({ userId: req.ctx.perm.userId, action: 'update', target: `sales_payment:${pid}`, detail: { receipt: true } });
    return { ok: true };
  });

  // 수금(반제) 취소 — 디렉터 전용. 입금건 전체 되돌리기:
  //   배분(allocations) 삭제 → 인보이스 미수 자동 복구 / 통장 입금 거래 소프트취소(잔액 복구)
  //   / 선수금 거래 소프트취소 / 입금증·헤더 삭제. 거래는 deleted_at로 이력 보존.
  app.delete('/api/ar/payments/:id', { preHandler: [authGuard, requireDirector] }, async (req, reply) => {
    const pid = Number(req.params.id);
    if (!pid) return reply.code(400).send({ error: 'bad_id' });
    const userId = req.ctx.perm.userId;
    const out = await withTx(async (c) => {
      const pay = (await c.query(`SELECT id, customer_id, amount, advance_amount, advance_txn_id FROM sales_payments WHERE id=$1`, [pid])).rows[0];
      if (!pay) return { error: 'not_found' };
      { const g = await repGuardForPayment(c.query.bind(c), pid); if (g) return g; }   // 0371
      const allocs = (await c.query(`SELECT id, invoice_id, amount, txn_id FROM sales_payment_allocations WHERE payment_id=$1`, [pid])).rows;
      for (const a of allocs) {
        if (a.txn_id) await c.query(`UPDATE transactions SET deleted_at=now(), updated_by=$1 WHERE id=$2 AND deleted_at IS NULL`, [userId, a.txn_id]);
      }
      if (pay.advance_txn_id) await c.query(`UPDATE transactions SET deleted_at=now(), updated_by=$1 WHERE id=$2 AND deleted_at IS NULL`, [userId, pay.advance_txn_id]);
      await c.query(`DELETE FROM sales_payment_allocations WHERE payment_id=$1`, [pid]);
      await c.query(`DELETE FROM sales_payment_docs WHERE payment_id=$1`, [pid]);
      // 되살아난 미수만큼 「매출 입금예정」도 복구한다(완납으로 지워졌던 예정이 다시 선다).
      for (const a of allocs) await syncArPlanTxn(c, a.invoice_id);
      // 통지 연동 반제면 이 반제가 통지에서 소진한 금액만큼 통지를 다시 열어준다(부분 배분 지원).
      // bank_deposits_pending.payment_id FK가 sales_payments를 참조하므로 먼저 끊지 않으면
      // 헤더 DELETE가 FK 위반(삭제 500의 원인) → bdReleaseAmount 가 payment_id 도 함께 정리한다.
      // 복귀된 통지는 미배분 입금함에 (잔여가 늘어난 채) 다시 나타나 재반제 가능.
      const reopened = await bdReleaseAmount(c, pid, r2(Number(pay.amount)), true);
      await c.query(`DELETE FROM sales_payments WHERE id=$1`, [pid]);
      return {
        ok: true, customer_id: Number(pay.customer_id), amount: r2(Number(pay.amount)),
        advance: r2(Number(pay.advance_amount || 0)),
        deposit_reopened: reopened,
        restored: allocs.map((a) => ({ invoice_id: Number(a.invoice_id), amount: r2(Number(a.amount)) })),
      };
    });
    if (out.error) return reply.code(out.error === 'not_found' ? 404 : 400).send(out);
    await logEvent({ userId, action: 'delete', target: `sales_payment:${pid}`, detail: { amount: out.amount, advance: out.advance, restored: out.restored } });
    return out;
  });

  // 수금내역 건별(배분 1건) 삭제 — 디렉터 전용.
  //   해당 배분만 삭제 → 그 인보이스 미수 복구 / 배분 거래 소프트취소 / 헤더 금액 차감.
  //   배분을 빼고 남은 게 없고 선수금도 0이면 입금 헤더·증빙까지 삭제.
  app.delete('/api/ar/allocations/:id', { preHandler: [authGuard, requireDirector] }, async (req, reply) => {
    const aid = Number(req.params.id);
    if (!aid) return reply.code(400).send({ error: 'bad_id' });
    const userId = req.ctx.perm.userId;
    const out = await withTx(async (c) => {
      const al = (await c.query(
        `SELECT al.id, al.payment_id, al.invoice_id, al.amount, al.txn_id,
                p.advance_amount, p.advance_txn_id
           FROM sales_payment_allocations al JOIN sales_payments p ON p.id=al.payment_id
          WHERE al.id=$1`, [aid])).rows[0];
      if (!al) return { error: 'not_found' };
      { const g = await repGuardForAllocation(c.query.bind(c), aid); if (g) return g; }   // 0371
      if (al.txn_id) await c.query(`UPDATE transactions SET deleted_at=now(), updated_by=$1 WHERE id=$2 AND deleted_at IS NULL`, [userId, al.txn_id]);
      await c.query(`DELETE FROM sales_payment_allocations WHERE id=$1`, [aid]);
      const remain = Number((await c.query(`SELECT COUNT(*) AS n FROM sales_payment_allocations WHERE payment_id=$1`, [al.payment_id])).rows[0].n);
      let payment_deleted = false;
      let deposit_reopened = false;
      if (remain === 0 && r2(Number(al.advance_amount || 0)) === 0) {
        if (al.advance_txn_id) await c.query(`UPDATE transactions SET deleted_at=now(), updated_by=$1 WHERE id=$2 AND deleted_at IS NULL`, [userId, al.advance_txn_id]);
        await c.query(`DELETE FROM sales_payment_docs WHERE payment_id=$1`, [al.payment_id]);
        // 통지 연동 반제면 소진액만큼 통지를 되돌린다(부분 배분 지원). payment_id FK 도 함께 정리.
        deposit_reopened = await bdReleaseAmount(c, al.payment_id, r2(Number(al.amount)), true);
        await c.query(`DELETE FROM sales_payments WHERE id=$1`, [al.payment_id]);
        payment_deleted = true;
      } else {
        await c.query(`UPDATE sales_payments SET amount = amount - $1 WHERE id=$2`, [r2(Number(al.amount)), al.payment_id]);
        // 이 배분만큼 통지 잔여를 되돌린다(반제 헤더는 남아 있으므로 링크 금액만 차감).
        deposit_reopened = await bdReleaseAmount(c, al.payment_id, r2(Number(al.amount)), false);
      }
      await syncArPlanTxn(c, al.invoice_id);
      return { ok: true, invoice_id: Number(al.invoice_id), amount: r2(Number(al.amount)), payment_deleted, deposit_reopened };
    });
    if (out.error) return reply.code(out.error === 'not_found' ? 404 : 400).send(out);
    await logEvent({ userId, action: 'delete', target: `sales_payment_allocation:${aid}`, detail: { invoice_id: out.invoice_id, amount: out.amount, payment_deleted: out.payment_deleted } });
    return out;
  });

  // 수금내역 건별 수정 — 디렉터 전용. (입금 1건=배분 1건인 경우만; 다배분/선수금 동반 입금은 불가)
  //   수정 항목: 금액·입금일·계좌·메모. 금액은 인보이스 미수 한도 내에서만.
  app.patch('/api/ar/allocations/:id', { preHandler: [authGuard, requireDirector] }, async (req, reply) => {
    const aid = Number(req.params.id);
    if (!aid) return reply.code(400).send({ error: 'bad_id' });
    const b = req.body || {};
    const userId = req.ctx.perm.userId;
    const out = await withTx(async (c) => {
      const al = (await c.query(
        `SELECT al.id, al.payment_id, al.invoice_id, al.amount, al.txn_id,
                p.advance_amount, p.account_id, p.pay_date, p.memo,
                (SELECT COUNT(*) FROM sales_payment_allocations x WHERE x.payment_id=al.payment_id) AS cnt,
                s.total_mxn
           FROM sales_payment_allocations al
           JOIN sales_payments p ON p.id=al.payment_id
           JOIN sales_invoices s ON s.id=al.invoice_id
          WHERE al.id=$1`, [aid])).rows[0];
      if (!al) return { error: 'not_found' };
      { const g = await repGuardForAllocation(c.query.bind(c), aid); if (g) return g; }   // 0371 · REP 나간 반제는 금액·날짜·계좌 수정 불가
      if (Number(al.cnt) !== 1 || r2(Number(al.advance_amount || 0)) !== 0) return { error: 'multi_allocation' };
      // 새 값(미지정이면 기존 유지)
      const newAmount = b.amount != null ? r2(b.amount) : r2(Number(al.amount));
      const newDate = b.pay_date || (al.pay_date instanceof Date ? al.pay_date.toISOString().slice(0, 10) : al.pay_date);
      const newAcc = b.account_id != null ? Number(b.account_id) : Number(al.account_id);
      const newMemo = b.memo !== undefined ? (b.memo || null) : (al.memo || null);
      if (!(newAmount > 0)) return { error: 'bad_amount' };
      if (!newAcc) return { error: 'bad_account' };
      if (!newDate) return { error: 'bad_date' };
      // 금액 한도: 인보이스 총액 − (이 배분 제외 다른 배분 합)
      const paidOthers = Number((await c.query(
        `SELECT COALESCE(SUM(amount),0) AS s FROM sales_payment_allocations WHERE invoice_id=$1 AND id<>$2`, [al.invoice_id, aid])).rows[0].s) || 0;
      const maxAmount = r2(Number(al.total_mxn) - paidOthers);
      if (newAmount > maxAmount + 0.005) return { error: 'amount_exceeds_outstanding', max: maxAmount };
      // 배분 · 거래 · 헤더 갱신
      await c.query(`UPDATE sales_payment_allocations SET amount=$1 WHERE id=$2`, [newAmount, aid]);
      if (al.txn_id) await c.query(`UPDATE transactions SET amount=$1, amount_mxn=$1, txn_date=$2, account_id=$3, updated_by=$4 WHERE id=$5`, [newAmount, newDate, newAcc, userId, al.txn_id]);
      await c.query(`UPDATE sales_payments SET amount=$1, pay_date=$2, account_id=$3, memo=$4 WHERE id=$5`, [newAmount, newDate, newAcc, newMemo, al.payment_id]);
      await syncArPlanTxn(c, al.invoice_id);
      return { ok: true, invoice_id: Number(al.invoice_id), amount: newAmount };
    });
    if (out.error) {
      const code = out.error === 'not_found' ? 404 : (out.error === 'multi_allocation' || out.error === 'amount_exceeds_outstanding' ? 409 : 400);
      return reply.code(code).send(out);
    }
    await logEvent({ userId, action: 'update', target: `sales_payment_allocation:${aid}`, detail: { invoice_id: out.invoice_id, amount: out.amount } });
    return out;
  });

  // SAT 번호(또는 고객명/코드)로 인보이스 검색 — 완납 인보이스 포함.
  //   open-list와 같은 행 모양 + paid_full 플래그를 주어 같은 화면 렌더 재사용.
  app.get('/api/ar/search', { preHandler: [authGuard, requirePage('settlement')] }, async (req) => {
    const today = new Date().toISOString().slice(0, 10);
    const q = String(req.query.q || '').trim();
    if (q.length < 1) return { today, items: [] };
    const like = '%' + q.replace(/[%_\\]/g, (m) => '\\' + m) + '%';
    const vis = visibleTeamIds(req.ctx.perm);
    const sargs = [like]; let sTeam = '';
    if (vis !== null) { sargs.push(vis); sTeam = ` AND c.team_id = ANY($${sargs.length})`; }
    const rows = (await query(
      `SELECT s.id, s.sat_no, s.folio_no,
              to_char(s.inv_date,'YYYY-MM-DD') AS inv_date,
              to_char(s.due_date,'YYYY-MM-DD') AS due_date,
              s.total_mxn, COALESCE(pa.paid,0) AS paid,
              (s.total_mxn - COALESCE(pa.paid,0)) AS outstanding,
              (s.due_date IS NOT NULL AND s.due_date < CURRENT_DATE AND (s.total_mxn - COALESCE(pa.paid,0)) >= 0.5) AS is_overdue,
              CASE WHEN s.due_date IS NOT NULL THEN (CURRENT_DATE - s.due_date) ELSE NULL END AS day_diff,
              to_char(sd.settled_dt,'YYYY-MM-DD') AS settled_date,
              CASE WHEN s.due_date IS NOT NULL AND sd.settled_dt IS NOT NULL
                   THEN (sd.settled_dt - s.due_date) ELSE NULL END AS settled_delay,
              COALESCE(sd.has_nc,false) AS settled_has_nc,
              c.id AS customer_id, c.code AS customer_code, c.name AS customer_name, c.rfc AS customer_rfc, c.phone AS customer_phone,
              c.team_id, t.name AS team_name, c.owner_id, u.name AS owner_name
         FROM sales_invoices s
         JOIN customers c ON c.id=s.customer_id AND c.deleted_at IS NULL
         LEFT JOIN sales_teams t ON t.id=c.team_id
         LEFT JOIN users u ON u.id=c.owner_id
         LEFT JOIN (SELECT invoice_id, SUM(amount) AS paid FROM sales_payment_allocations GROUP BY invoice_id) pa ON pa.invoice_id=s.id
         ${AR_SETTLED_SQL} sd ON sd.invoice_id=s.id
        WHERE s.deleted_at IS NULL AND s.status='posted'${sTeam}
          AND (s.sat_no ILIKE $1 ESCAPE '\\' OR s.folio_no ILIKE $1 ESCAPE '\\' OR c.name ILIKE $1 ESCAPE '\\')
        ORDER BY s.inv_date DESC, s.id DESC
        LIMIT 80`, sargs)).rows;
    return {
      today,
      items: rows.map((r) => {
        const total = r2(Number(r.total_mxn)), paid = r2(Number(r.paid)), outstanding = r2(Number(r.outstanding));
        return {
          id: Number(r.id), sat_no: r.sat_no, folio_no: r.folio_no || null, inv_date: r.inv_date, due_date: r.due_date,
          total_mxn: total, paid, outstanding, paid_full: arIsPaid(outstanding),
          overdue: !!r.is_overdue, day_diff: r.day_diff == null ? null : Number(r.day_diff),
          settled_date: r.settled_date || null,
          settled_delay: r.settled_delay == null ? null : Number(r.settled_delay),
          settled_has_nc: r.settled_has_nc === true,
          customer_id: Number(r.customer_id), customer_code: r.customer_code, customer_name: r.customer_name,
          customer_rfc: r.customer_rfc || null, customer_phone: r.customer_phone || null,
          team_id: r.team_id == null ? null : Number(r.team_id), team_name: r.team_name || null,
          owner_id: r.owner_id == null ? null : Number(r.owner_id), owner_name: r.owner_name || null,
        };
      }),
    };
  });

  // ===== 수금 보기 전용(재무탭) — 영업지원이 처리한 반제 결과를 재무에서 "열람만" =====
  // settlement(입력) 권한 없이 transactions(재무) 권한만으로 볼 수 있는 읽기 전용 엔드포인트.
  // 미수 요약(전사).
  app.get('/api/ar/view/summary', { preHandler: [authGuard, requirePage('transactions')] }, async () => {
    const today = new Date().toISOString().slice(0, 10);
    const rows = (await query(
      `SELECT (si.total_mxn - COALESCE(SUM(spa.amount),0)) AS outstanding,
              to_char(si.due_date,'YYYY-MM-DD') AS due_date
         FROM sales_invoices si
         LEFT JOIN sales_payment_allocations spa ON spa.invoice_id=si.id
        WHERE si.status='posted' AND si.deleted_at IS NULL
        GROUP BY si.id`)).rows;
    let open = 0, outstanding = 0, overdue = 0;
    for (const r of rows) {
      const o = Number(r.outstanding);
      if (arIsOpen(o)) { open += 1; outstanding += o; if (r.due_date < today) overdue += o; }
    }
    return { today, open_count: open, outstanding: r2(outstanding), overdue: r2(overdue) };
  });

  // 최근 반제(입금) 내역 — 영업지원이 기록한 수금 활동(읽기 전용).
  app.get('/api/ar/view/recent', { preHandler: [authGuard, requirePage('transactions')] }, async (req) => {
    const limit = Math.min(Number(req.query.limit) || 50, 200);
    const rows = (await query(
      `SELECT sp.id, to_char(sp.pay_date,'YYYY-MM-DD') AS pay_date, sp.amount, acc.name AS account_label,
              c.name AS customer_name, c.code AS customer_code, u.name AS by_name,
              (SELECT string_agg(si.sat_no, ', ') FROM sales_payment_allocations spa
                 JOIN sales_invoices si ON si.id=spa.invoice_id WHERE spa.payment_id=sp.id) AS sat_list
         FROM sales_payments sp
         JOIN customers c ON c.id=sp.customer_id
         LEFT JOIN accounts acc ON acc.id=sp.account_id
         LEFT JOIN users u ON u.id=sp.created_by
        ORDER BY sp.pay_date DESC, sp.id DESC LIMIT $1`, [limit])).rows;
    return { items: rows.map((r) => ({ ...r, amount: Number(r.amount) })) };
  });

  // 월별 수금(반제) 달력용 — 일자별 입금 합계 + 건별(읽기 전용).
  app.get('/api/ar/view/calendar', { preHandler: [authGuard, requirePage('transactions')] }, async (req) => {
    const month = /^\d{4}-\d{2}$/.test(req.query.month) ? req.query.month : new Date().toISOString().slice(0, 7);
    const rows = (await query(
      `SELECT sp.id, to_char(sp.pay_date,'YYYY-MM-DD') AS pay_date, sp.amount, acc.name AS account_label,
              c.name AS customer_name
         FROM sales_payments sp
         JOIN customers c ON c.id=sp.customer_id
         LEFT JOIN accounts acc ON acc.id=sp.account_id
        WHERE to_char(sp.pay_date,'YYYY-MM')=$1
        ORDER BY sp.pay_date, sp.id`, [month])).rows;
    const byDay = {};
    for (const r of rows) {
      const d = r.pay_date;
      if (!byDay[d]) byDay[d] = { sum: 0, items: [] };
      byDay[d].sum = r2(byDay[d].sum + Number(r.amount));
      byDay[d].items.push({ id: r.id, customer_name: r.customer_name, account_label: r.account_label, amount: Number(r.amount) });
    }
    return { month, days: byDay };
  });

  // ===== 고정비(반복 규칙) =====
  // 비공개(is_private) 규칙은 디렉터만 조회/조작. 비디렉터에겐 목록·거래·현금흐름 전부에서 숨김.
  const privTxnCond = (perm, alias = 't') => (perm.role === 'director' ? '' : ` AND ${alias}.is_private=false`);
  app.get('/api/recurring', { preHandler: [authGuard, requirePage('transactions')] }, async (req) => {
    const privCond = req.ctx.perm.role === 'director' ? '' : ' AND r.is_private=false';
    const rows = (await query(
      `SELECT r.id, r.name, r.category_code, cat.name AS category_name, r.amount, r.direction, r.currency,
              r.account_id, a.name AS account_name, r.freq, r.weekday, r.day_of_month, r.start_date, r.end_month, r.active, r.memo, r.generated_through, r.is_private,
              (SELECT COUNT(*) FROM transactions t WHERE t.recurring_rule_id=r.id AND t.deleted_at IS NULL) AS generated_count,
              (SELECT COUNT(*) FROM transactions t WHERE t.recurring_rule_id=r.id AND t.status='actual' AND t.deleted_at IS NULL) AS paid_count
         FROM recurring_rules r
         LEFT JOIN categories cat ON cat.code=r.category_code
         LEFT JOIN accounts a ON a.id=r.account_id
        WHERE r.deleted_at IS NULL${privCond} ORDER BY r.active DESC, r.id`)).rows;
    return { items: rows.map((r) => ({ ...r, amount: Number(r.amount), generated_count: Number(r.generated_count), paid_count: Number(r.paid_count) })) };
  });

  // 등록: 재무담당(transactions 권한)도 "공개" 고정비는 입력 가능. 비공개(is_private)는 디렉터만.
  app.post('/api/recurring', { preHandler: [authGuard, requirePage('transactions')] }, async (req, reply) => {
    const b = req.body || {};
    const isDir = req.ctx.perm.role === 'director';
    const isPrivate = isDir && b.is_private === true; // 비디렉터 요청은 무조건 공개로 강제
    const freq = b.freq === 'week' ? 'week' : 'month';
    const direction = b.direction === 'in' ? 'in' : 'out';
    const currency = ['MXN', 'USD'].includes(b.currency) ? b.currency : 'MXN';
    if (!b.name || !(Number(b.amount) > 0) || !b.start_date) return reply.code(400).send({ error: 'missing_fields' });
    if (freq === 'week' && (b.weekday == null || b.weekday < 0 || b.weekday > 6)) return reply.code(400).send({ error: 'weekday_required' });
    if (freq === 'month' && !(b.day_of_month >= 1 && b.day_of_month <= 31)) return reply.code(400).send({ error: 'day_of_month_required' });
    const r = await query(
      `INSERT INTO recurring_rules (name, category_code, amount, direction, currency, account_id, freq, weekday, day_of_month, start_date, end_month, active, memo, created_by, is_private)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING id`,
      [b.name, b.category_code || null, r2(b.amount), direction, currency, b.account_id || null, freq,
       freq === 'week' ? b.weekday : null, freq === 'month' ? b.day_of_month : null, b.start_date, b.end_month || null,
       b.active !== false, b.memo || null, req.ctx.perm.userId, isPrivate]);
    await logEvent({ userId: req.ctx.perm.userId, action: 'create', target: `recurring_rule:${r.rows[0].id}`, detail: { is_private: isPrivate } });
    return { id: r.rows[0].id };
  });

  // 수정: 비디렉터는 공개 규칙만(비공개는 존재 자체를 숨기려 404). is_private 전환은 디렉터만 — 전환 시 생성된 거래도 동기화.
  app.patch('/api/recurring/:id', { preHandler: [authGuard, requirePage('transactions')] }, async (req, reply) => {
    const id = Number(req.params.id); const b = req.body || {};
    const isDir = req.ctx.perm.role === 'director';
    const privCond = isDir ? '' : ' AND is_private=false';
    const newPriv = isDir && typeof b.is_private === 'boolean' ? b.is_private : null;
    const r = await query(
      `UPDATE recurring_rules SET name=COALESCE($1,name), category_code=COALESCE($2,category_code), amount=COALESCE($3,amount),
         account_id=COALESCE($4,account_id), end_month=$5, active=COALESCE($6,active), memo=COALESCE($7,memo),
         is_private=COALESCE($9,is_private), updated_at=now()
       WHERE id=$8 AND deleted_at IS NULL${privCond} RETURNING id, is_private`,
      [b.name ?? null, b.category_code ?? null, (b.amount == null ? null : r2(b.amount)), b.account_id ?? null,
       b.end_month ?? null, (b.active == null ? null : b.active), b.memo ?? null, id, newPriv]);
    if (!r.rows[0]) return reply.code(404).send({ error: 'not_found' });
    // 비공개 여부 전환 시, 이 규칙이 생성한 거래(예정+실적)의 is_private 동기화
    if (newPriv != null) {
      await query(`UPDATE transactions SET is_private=$1 WHERE recurring_rule_id=$2`, [newPriv, id]);
    }
    // ===== 규칙 수정 → 미실행(plan) 회차 동기화 (2026-08-14 디렉터 요청) =====
    // 증상: 고정비 금액을 고쳤는데 현금흐름 「구간별 세부내역」·워터폴의 급여 예정이 옛 금액 그대로.
    // 원인: 예정 회차는 [생성] 시점 값이 거래 행에 박제 — 규칙만 고치면 이미 생성된 회차는 그대로였다.
    //   (기존 정책 "새로 생성되는 예정부터"). 이제 금액·계정과목·자금출처 계좌를 그 규칙의
    //   '미실행(plan)·미삭제' 회차 전체에 반영한다.
    // 원칙:
    //   · 실적(actual)은 실제 집행 이력 → 절대 불변.
    //   · 개별 [계획 수정]으로 예외 지정한 회차도 규칙 값으로 덮음(2026-07-29 확정: 고정비 회차는
    //     기본적으로 규칙을 따른다 — 예외가 필요하면 규칙 저장 후 다시 [계획 수정]).
    //   · 규칙 값이 NULL 인 항목(계정과목·계좌 미지정)은 건드리지 않음 — 회차의 개별 지정을 지우지 않기 위해.
    //   · USD 규칙은 회차에 박제된 fx_rate 로 환산(금액만 갱신, 환율 이력 보존).
    const cur = (await query(
      `SELECT amount, category_code, account_id FROM recurring_rules WHERE id=$1`, [id])).rows[0];
    let planSynced = 0;
    if (cur) {
      const sets = ['amount=$1', 'plan_amount=$1', 'amount_mxn=ROUND($1 * t.fx_rate, 2)'];
      const diffs = ['t.amount IS DISTINCT FROM $1'];
      const params = [r2(cur.amount)];
      if (cur.category_code != null) {
        params.push(cur.category_code);
        sets.push(`category_code=$${params.length}`); diffs.push(`t.category_code IS DISTINCT FROM $${params.length}`);
      }
      if (cur.account_id != null) {
        params.push(Number(cur.account_id));
        // 2026-08-26: 거래목록 [계획 수정] 에서 **이 회차만** 다른 계좌로 지정한 건(plan_account_manual)은
        //   규칙을 다시 저장해도 계좌를 덮지 않는다(사람이 정한 예외를 보존).
        //   금액·계정과목은 종전대로 규칙을 따른다 — 계좌만 예외.
        sets.push(`account_id = CASE WHEN t.plan_account_manual THEN t.account_id ELSE $${params.length} END`);
        diffs.push(`(NOT t.plan_account_manual AND t.account_id IS DISTINCT FROM $${params.length})`);
      }
      params.push(req.ctx.perm.userId); const pUser = params.length;
      params.push(id); const pId = params.length;
      const up = await query(
        `UPDATE transactions t SET ${sets.join(', ')}, updated_by=$${pUser}, updated_at=now()
          WHERE t.recurring_rule_id=$${pId} AND t.status='plan' AND t.deleted_at IS NULL
            AND (${diffs.join(' OR ')})
          RETURNING t.id`, params);
      planSynced = up.rowCount || 0;
    }
    if (planSynced) {
      await logEvent({ userId: req.ctx.perm.userId, action: 'update', target: `recurring_rule:${id}`,
        detail: { plan_synced: planSynced } });
    }
    return { ok: true, is_private: r.rows[0].is_private, plan_synced: planSynced };
  });

  // ===== 고정비 잔여(고아) 예정 회차 점검 · 정리 (2026-08-14 v3) =====
  // 운영 사례: "고정비에서 지운 Nomina vendedor_1 (5,000×3) 이 구간별 세부내역·워터폴에 계속 보인다".
  // 규칙 DELETE 는 자기 회차를 소프트 삭제하고, 현금흐름도 삭제·비활성 규칙의 예정을 숨긴다(2026-08-14 v1).
  // 그래도 남는 경우가 있다 — **거래의 recurring_rule_id 링크가 끊긴 회차**.
  //   ([생성] 당시 메모는 '[고정비] 규칙명' 으로 남지만 링크가 없으면 규칙을 지워도 그 회차는 남고,
  //    현금흐름에서는 '수동 등록 예정'으로 보인다. 과거 데이터 이관·수동 편집 등으로 생길 수 있음.)
  // 여기서 미실행(plan) 예정 중 다음을 찾아 사유와 함께 돌려준다:
  //   rule_deleted  — 규칙이 삭제됨(회차만 남음)
  //   rule_inactive — 규칙이 꺼짐(회차만 남음)
  //   orphan_memo   — '[고정비] X' 메모인데 살아있는 규칙 X 가 없음  ← 위 사례의 정체
  //   unlinked      — '[고정비] X' 메모 + 살아있는 규칙 X 는 있는데 링크만 끊김(참고용, 정리 대상 아님)
  const FX_MEMO_PREFIX = '[고정비] ';
  async function orphanPlanRows(perm) {
    const priv = perm.role === 'director' ? '' : ' AND t.is_private=false';
    return (await query(
      `SELECT t.id, to_char(COALESCE(t.plan_date, t.txn_date),'YYYY-MM-DD') AS d,
              t.direction, t.amount_mxn, t.memo, t.category_code, cat.name AS category_name,
              t.account_id, a.name AS account_name, t.recurring_rule_id AS rid,
              rr.name AS rule_name, (rr.deleted_at IS NOT NULL) AS rule_deleted, rr.active AS rule_active,
              live.id AS live_rule_id, live.name AS live_rule_name
         FROM transactions t
         LEFT JOIN categories cat ON cat.code=t.category_code
         LEFT JOIN accounts a ON a.id=t.account_id
         LEFT JOIN recurring_rules rr ON rr.id=t.recurring_rule_id
         LEFT JOIN LATERAL (
           SELECT r2.id, r2.name FROM recurring_rules r2
            WHERE r2.deleted_at IS NULL AND t.memo = $1 || r2.name LIMIT 1
         ) live ON TRUE
        WHERE t.deleted_at IS NULL AND t.status='plan'${priv}
          AND (t.recurring_rule_id IS NOT NULL OR t.memo LIKE $2)
        ORDER BY COALESCE(t.plan_date, t.txn_date), t.id`,
      [FX_MEMO_PREFIX, FX_MEMO_PREFIX + '%'])).rows;
  }
  function classifyOrphan(r) {
    if (r.rid != null) {
      if (r.rule_deleted) return 'rule_deleted';
      if (r.rule_active === false) return 'rule_inactive';
      return null;                              // 정상 — 살아있는 규칙의 회차
    }
    if (!String(r.memo || '').startsWith(FX_MEMO_PREFIX)) return null;
    return r.live_rule_id == null ? 'orphan_memo' : 'unlinked';
  }
  app.get('/api/recurring/orphan-plans', { preHandler: [authGuard, requirePage('transactions')] }, async (req) => {
    const rows = await orphanPlanRows(req.ctx.perm);
    const items = [];
    for (const r of rows) {
      const reason = classifyOrphan(r);
      if (!reason) continue;
      items.push({ id: Number(r.id), d: r.d, dir: r.direction, amt: r2(Number(r.amount_mxn) || 0),
        cat: r.category_name || r.category_code || '(계정없음)', acct: r.account_name || null,
        memo: String(r.memo == null ? '' : r.memo).slice(0, 200),
        rid: r.rid == null ? null : Number(r.rid), rule_name: r.rule_name || r.live_rule_name || null, reason });
    }
    const sumBy = (rs) => r2(rs.reduce((s, x) => s + x.amt, 0));
    const purgeable = items.filter((x) => x.reason !== 'unlinked');
    return { items,
      summary: { total: items.length, total_amt: sumBy(items), purgeable: purgeable.length, purgeable_amt: sumBy(purgeable),
        by_reason: ['rule_deleted', 'rule_inactive', 'orphan_memo', 'unlinked'].map((k) => {
          const rs = items.filter((x) => x.reason === k); return { reason: k, count: rs.length, amt: sumBy(rs) };
        }).filter((x) => x.count) } };
  });
  // 정리: 지정한 잔여 예정만 소프트 삭제. 서버가 사유를 다시 판정해 '정상' 회차는 절대 지우지 않는다
  // (프런트가 잘못된 id 를 보내도 살아있는 고정비의 예정은 안전). unlinked 는 기본 제외 —
  // 살아있는 규칙과 같은 지출이라 지우면 계획이 사라지므로, force_unlinked=true 일 때만 포함.
  app.post('/api/recurring/orphan-plans/purge', { preHandler: [authGuard, requirePage('transactions')] }, async (req, reply) => {
    const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(Number).filter(Number.isInteger) : null;
    const forceUnlinked = req.body?.force_unlinked === true;
    const rows = await orphanPlanRows(req.ctx.perm);
    const target = [];
    for (const r of rows) {
      const reason = classifyOrphan(r);
      if (!reason) continue;
      if (reason === 'unlinked' && !forceUnlinked) continue;
      if (ids && !ids.includes(Number(r.id))) continue;
      target.push({ id: Number(r.id), reason });
    }
    if (!target.length) return { ok: true, deleted: 0, items: [] };
    await query(`UPDATE transactions SET deleted_at=now(), updated_by=$1 WHERE id = ANY($2) AND status='plan' AND deleted_at IS NULL`,
      [req.ctx.perm.userId, target.map((t) => t.id)]);
    await logEvent({ userId: req.ctx.perm.userId, action: 'delete', target: 'recurring_orphan_plans',
      detail: { count: target.length, ids: target.map((t) => t.id).slice(0, 50), reasons: target.map((t) => t.reason) } });
    return { ok: true, deleted: target.length, items: target };
  });

  // 규칙 삭제(소프트) + 아직 미지급(plan)인 미래 생성분 제거. 비디렉터는 공개 규칙만.
  app.delete('/api/recurring/:id', { preHandler: [authGuard, requirePage('transactions')] }, async (req, reply) => {
    const id = Number(req.params.id);
    const userId = req.ctx.perm.userId;
    const privCond = req.ctx.perm.role === 'director' ? '' : ' AND is_private=false';
    let found = false;
    await withTx(async (c) => {
      const r = await c.query(`UPDATE recurring_rules SET deleted_at=now(), active=false WHERE id=$1 AND deleted_at IS NULL${privCond} RETURNING id`, [id]);
      if (!r.rows[0]) return;
      found = true;
      await c.query(`UPDATE transactions SET deleted_at=now(), updated_by=$1 WHERE recurring_rule_id=$2 AND status='plan' AND deleted_at IS NULL`, [userId, id]);
    });
    if (!found) return reply.code(404).send({ error: 'not_found' });
    await logEvent({ userId, action: 'delete', target: `recurring_rule:${id}` });
    return { ok: true };
  });

  // 규칙별 생성/연장: 마지막 생성일 이후부터 "목표 월(through_month, YYYY-MM)"의 말일까지 생성. 오늘+24개월 상한.
  // body: { through_month }  (예: '2027-06'). 없으면 오늘+12개월.
  app.post('/api/recurring/:id/generate', { preHandler: [authGuard, requirePage('transactions')] }, async (req, reply) => {
    const id = Number(req.params.id);
    if (app.__recurGenerating) return reply.code(409).send({ error: 'generation_in_progress' });
    app.__recurGenerating = true;
    try {
      const rule = (await query(`SELECT * FROM recurring_rules WHERE id=$1 AND deleted_at IS NULL`, [id])).rows[0];
      if (!rule) return reply.code(404).send({ error: 'not_found' });
      if (rule.is_private && req.ctx.perm.role !== 'director') return reply.code(404).send({ error: 'not_found' });
      if (!rule.start_date) return reply.code(400).send({ error: 'no_start_date' });
      const today = new Date().toISOString().slice(0, 10);
      const cap = addMonthsUTC(today, RECUR_MAX_MONTHS); // 오늘+24개월 상한(날짜)
      // 목표 끝 날짜: through_month 말일, 없으면 오늘+12개월
      let target;
      if (req.body?.through_month && /^\d{4}-\d{2}$/.test(req.body.through_month)) {
        const [ty, tm] = req.body.through_month.split('-').map(Number);
        target = new Date(Date.UTC(ty, tm, 0)).toISOString().slice(0, 10); // 그 달 말일
      } else {
        target = addMonthsUTC(today, RECUR_HORIZON_MONTHS);
      }
      if (target > cap) target = cap; // 상한 초과 차단
      const startYmd = toYMD(rule.start_date);
      if (!startYmd) return reply.code(400).send({ error: 'bad_start_date' });
      const gthrough = toYMD(rule.generated_through);
      // 항상 시작일부터 전개 — 기존 생성분은 (rule_id, period) 멱등(ON CONFLICT)으로 자동 스킵.
      // generated_through 기준 연장 방식은 폐기: 과거 버그로 거래 0건 상태에서 generated_through만
      // 기록된 규칙이 "이미 생성됨"으로 오판돼 영구 복구 불가였음. 이 방식이면 [생성] 재클릭만으로 치유됨.
      const occ = expandBetween({
        freq: rule.freq, start_date: startYmd,
        day_of_month: rule.day_of_month == null ? null : Number(rule.day_of_month),
        weekday: rule.weekday == null ? null : Number(rule.weekday), end_month: rule.end_month,
      }, startYmd, target);
      const fx = rule.currency === 'USD' ? (await getUsdMxnRate()).rate : 1;
      const amt = r2(rule.amount); const amountMxn = r2(amt * fx);
      let created = 0;
      if (occ.length) {
        const existing = new Set((await query(
          `SELECT recurring_period FROM transactions WHERE recurring_rule_id=$1 AND deleted_at IS NULL`, [id])).rows.map((r) => r.recurring_period));
        const fresh = occ.filter((o) => !existing.has(o.period));
        if (fresh.length) {
          const userId = req.ctx.perm.userId;
          const vals = []; const params = []; let i = 1;
          for (const o of fresh) {
            vals.push(`($${i++},$${i++},$${i++},$${i++},$${i++},$${i++},$${i++},$${i++},'plan','general',true,$${i++},$${i++},$${i++},$${i++},$${i++},$${i++},$${i++},$${i++})`);
            params.push(rule.account_id || null, o.date, rule.direction, amt, rule.currency, fx, amountMxn,
              rule.category_code || null, userId, `[고정비] ${rule.name}`, userId, rule.id, o.period, amt, o.date,
              rule.is_private === true);
          }
          const res = await query(
            `INSERT INTO transactions
               (account_id, txn_date, direction, amount, currency, fx_rate, amount_mxn, category_code, status, kind, approved, owner_id, memo, created_by, recurring_rule_id, recurring_period, plan_amount, plan_date, is_private)
             VALUES ${vals.join(',')}
             ON CONFLICT (recurring_rule_id, recurring_period) WHERE recurring_rule_id IS NOT NULL AND deleted_at IS NULL DO NOTHING`, params);
          created = res.rowCount || 0;
        }
      }
      // generated_through는 이제 표시용(어디까지 생성했는지) — 뒤로 가지 않게만 유지
      const newThrough = gthrough && gthrough > target ? gthrough : target;
      await query(`UPDATE recurring_rules SET generated_through=$1 WHERE id=$2`, [newThrough, id]);
      return { ok: true, created, generated_through: newThrough, capped: target >= cap };
    } finally {
      app.__recurGenerating = false;
    }
  });

  // 지급/입금 확인: 예정(plan) 거래 → 실제(actual). 날짜·금액 수정 가능(계획과 다를 수 있음).
  // body: { account_id, pay_date?, amount?, fx_rate?, memo? }
  // 디렉터 직접 삭제(소프트): 잔액·현금흐름에서 즉시 제외.
  // 매출연계(sales_invoice_id) 거래는 반제/정산 무결성 보호를 위해 금지 — 반제 취소 경로 사용.
  // general 외 kind(NC·정산차액 등)는 각자의 취소 절차가 있으므로 금지.
  app.delete('/api/transactions/:id', { preHandler: [authGuard, requireDirector] }, async (req, reply) => {
    const id = Number(req.params.id);
    const t = (await query(`SELECT sales_invoice_id, kind, direction, amount, currency, memo FROM transactions WHERE id=$1 AND deleted_at IS NULL`, [id])).rows[0];
    if (!t) return reply.code(404).send({ error: 'not_found' });
    if (t.sales_invoice_id != null) return reply.code(400).send({ error: 'sales_linked' });
    if (t.kind !== 'general') return reply.code(400).send({ error: 'kind_not_deletable' });
    const lockNo = await approvalCloseLock(query, id);
    if (lockNo) return reply.code(409).send({ error: 'approval_closed', doc_no: lockNo });
    if (await approvalLinkedPlan(id) && (await query(`SELECT status FROM transactions WHERE id=$1`, [id])).rows[0].status === 'plan') {
      return reply.code(409).send({ error: 'approval_linked', note: '전자결재 예정은 전자결재에서 회차 중단·문서 삭제로 정리합니다' });
    }
    const matesD = await groupMates(id);   // 0383 이체·SAT 묶음 함께 삭제
    for (const mid of matesD) {            // 묶음 안에 마감된 전자결재 회차가 있으면 막는다
      const ln = await approvalCloseLock(query, mid);
      if (ln) return reply.code(409).send({ error: 'approval_closed', doc_no: ln });
    }
    await query(`UPDATE transactions SET deleted_at=now(), updated_by=$1 WHERE id=$2`, [req.ctx.perm.userId, id]);
    if (matesD.length) await query(`UPDATE transactions SET deleted_at=now(), updated_by=$1 WHERE id = ANY($2::bigint[]) AND deleted_at IS NULL`, [req.ctx.perm.userId, matesD]);
    await afterTxnChange(id, req.ctx.perm.userId);   // 0258
    for (const mid of matesD) await afterTxnChange(mid, req.ctx.perm.userId);
    await logEvent({ userId: req.ctx.perm.userId, action: 'delete', target: `transaction:${id}`,
      detail: { direction: t.direction, amount: Number(t.amount), currency: t.currency, memo: t.memo, group_with: matesD.length ? matesD : undefined } });
    return { ok: true };
  });

  // ===== 💰 현금받아야함 (금고 회수 관리) =====
  // 회수 목록 — 디렉터 전용. summary: 미수령 건수·합계(MXN), 수령완료 건수.
  app.get('/api/transactions/cash-due', { preHandler: [authGuard, requireDirector] }, async () => {
    const items = (await query(
      `SELECT t.id, to_char(t.txn_date,'YYYY-MM-DD') AS txn_date, a.name AS account_name,
              t.category_code, cat.name AS category_name, t.amount, t.currency, t.amount_mxn,
              t.memo, t.approved, t.receipt_no, t.cash_due_done_at, u.name AS done_by_name
         FROM transactions t
         LEFT JOIN accounts a ON a.id=t.account_id
         LEFT JOIN categories cat ON cat.code=t.category_code
         LEFT JOIN users u ON u.id=t.cash_due_done_by
        WHERE t.cash_due=true AND t.deleted_at IS NULL
        ORDER BY (t.cash_due_done_at IS NOT NULL), t.txn_date DESC, t.id DESC`)).rows
      .map((t) => ({ ...t, amount: Number(t.amount), amount_mxn: Number(t.amount_mxn) || 0 }));
    const pending = items.filter((x) => !x.cash_due_done_at);
    return { items, summary: { pending_count: pending.length, pending_mxn: r2(pending.reduce((s, x) => s + x.amount_mxn, 0)),
      done_count: items.length - pending.length } };
  });

  // 지정/해제 {on:boolean} — 지출 거래만. 해제 시 수령기록도 초기화.
  app.post('/api/transactions/:id/cash-due', { preHandler: [authGuard, requirePage('transactions')] }, async (req, reply) => {
    const id = Number(req.params.id);
    const on = req.body && req.body.on === true;
    const t = (await query(`SELECT direction FROM transactions WHERE id=$1 AND deleted_at IS NULL`, [id])).rows[0];
    if (!t) return reply.code(404).send({ error: 'not_found' });
    if (on && t.direction !== 'out') return reply.code(400).send({ error: 'expense_only' });
    await query(`UPDATE transactions SET cash_due=$1, cash_due_done_at=NULL, cash_due_done_by=NULL, updated_by=$2 WHERE id=$3`, [on, req.ctx.perm.userId, id]);
    await logEvent({ userId: req.ctx.perm.userId, action: 'update', target: `transaction:${id}`, detail: { cash_due: on } });
    return { ok: true, cash_due: on };
  });

  // 수령완료/되돌리기 {done:boolean} — 디렉터 전용(실물 현금을 받는 사람).
  app.post('/api/transactions/:id/cash-due-done', { preHandler: [authGuard, requireDirector] }, async (req, reply) => {
    const id = Number(req.params.id);
    const done = req.body && req.body.done === true;
    const r = await query(
      `UPDATE transactions SET cash_due_done_at=${'CASE WHEN $1 THEN now() ELSE NULL END'},
              cash_due_done_by=CASE WHEN $1 THEN $2::int ELSE NULL END, updated_by=$2
        WHERE id=$3 AND deleted_at IS NULL AND cash_due=true RETURNING id`, [done, req.ctx.perm.userId, id]);
    if (!r.rows[0]) return reply.code(404).send({ error: 'not_found' });
    await logEvent({ userId: req.ctx.perm.userId, action: 'update', target: `transaction:${id}`, detail: { cash_due_done: done } });
    return { ok: true };
  });

  app.post('/api/transactions/:id/confirm-pay', { preHandler: [authGuard, requirePage('transactions')] }, async (req, reply) => {
    const id = Number(req.params.id);
    const t = (await query(`SELECT * FROM transactions WHERE id=$1 AND deleted_at IS NULL`, [id])).rows[0];
    if (!t) return reply.code(404).send({ error: 'not_found' });
    if (t.is_private && req.ctx.perm.role !== 'director') return reply.code(404).send({ error: 'not_found' });
    if (t.status !== 'plan') return reply.code(409).send({ error: 'not_plan' });
    if (t.sales_invoice_id) return reply.code(409).send({ error: 'sales_linked' });
    const apLock = await approvalPlanLock(query, id);   // 2026-10-26 결재 전 전자결재 예정은 승인 후 실적 처리
    if (apLock) return reply.code(409).send({ error: 'approval_not_approved', doc_no: apLock.doc_no, note: '결재가 끝난 뒤 실적 처리할 수 있습니다' });
    const accountId = req.body?.account_id || t.account_id;
    if (!accountId) return reply.code(400).send({ error: 'account_required' });
    // 확정 대상 계좌에 운영권한 필요(원래 계좌도 확인).
    if (!canOperateAccount(req.ctx.perm, accountId) || (t.account_id != null && !canOperateAccount(req.ctx.perm, t.account_id))) {
      return reply.code(403).send({ error: 'account_not_operable' });
    }
    const payDate = req.body?.pay_date || t.txn_date;
    const newAmount = req.body?.amount != null ? r2(req.body.amount) : Number(t.amount);
    if (!(newAmount > 0)) return reply.code(400).send({ error: 'invalid_amount' });
    let fx = Number(t.fx_rate) || 1;
    if (t.currency === 'USD') fx = Number(req.body?.fx_rate) > 0 ? Number(req.body.fx_rate) : await getRateForDate(payDate);
    const amountMxn = r2(newAmount * fx);
    // 영수증 번호(선택): 예정 단계엔 영수증이 없으므로 확인 시 입력이 곧 최초 기록(빈값=null)
    const receiptNo = (req.body?.receipt_no != null && String(req.body.receipt_no).trim() !== '')
      ? String(req.body.receipt_no).trim().slice(0, 60) : null;
    // 계획 대비 변경 여부
    const planAmt = t.plan_amount != null ? Number(t.plan_amount) : Number(t.amount);
    // pg는 DATE 컬럼을 JS Date 객체로 반환 — String().slice는 'Mon Jul 06' 같은 깨진 값이 됨(잔액분리 INSERT 500의 원인)
    const planDate = toYMD(t.plan_date) || toYMD(t.txn_date);
    const changed = Math.abs(newAmount - planAmt) > 0.001 || toYMD(payDate) !== planDate;
    const memo = req.body?.memo ? String(req.body.memo).trim() : null;
    const newChangeCount = Number(t.change_count || 0) + (changed ? 1 : 0);
    const planMemo = changed && memo
      ? ((t.plan_memo ? t.plan_memo + ' | ' : '') + `${new Date().toISOString().slice(0, 10)}: ${memo}`)
      : t.plan_memo;
    // 지출(out)을 비디렉터가 확정하면 실적이지만 디렉터 승인 전까지 미반영(approved=false).
    const isDir = req.ctx.perm.role === 'director';
    const approved = !(t.direction === 'out' && !isDir);
    // 계정과목(선택) — 전자결재·고정비 예정도 지급 확인 때 계정을 바로잡을 수 있게. 키가 없으면 기존 유지.
    // 운반비(6160)면 고객·인보이스 태그도 함께 받는다 (fin-1013fr).
    const b0 = req.body || {};
    let newCat = t.category_code;
    if ('category_code' in b0) {
      newCat = b0.category_code ? String(b0.category_code) : null;
      if (newCat && !(await query(`SELECT 1 FROM categories WHERE code=$1`, [newCat])).rows.length) {
        return reply.code(400).send({ error: 'bad_category' });
      }
    }
    const tag = await parseFreightTag(query, b0);
    if (tag.error) return reply.code(400).send({ error: tag.error });
    // ===== 잔액 처리: 실적 < 계획일 때 선택 =====
    // remainder='close'(기본): 그대로 마감 → plan_amount(계획)는 유지되어 차액이 "절감"으로 기록됨.
    // remainder='keep': 부분 집행 → 이 행의 계획을 실집행분으로 낮추고, 잔액을 새 예정(plan) 거래로 분리해 남김(절감 아님·미집행).
    const remainderMode = req.body?.remainder === 'keep' ? 'keep' : 'close';
    const rem = r2(planAmt - newAmount);
    if (remainderMode === 'keep') {
      if (!(rem > 0.001)) return reply.code(400).send({ error: 'remainder_not_applicable' });
      const planFx = Number(t.fx_rate) || 1; // 잔액 예정은 기존 계획 환율 유지
      const remMxn = r2(rem * planFx);
      const remPeriod = t.recurring_period ? `${t.recurring_period}#r${id}` : null; // (rule_id, period) 유니크 회피
      const remMemo = `${t.memo || ''}${t.memo ? ' ' : ''}(잔액)`.trim();
      const splitNote = `${new Date().toISOString().slice(0, 10)}: 부분 집행 — 잔액 ${rem} ${t.currency} 예정으로 유지${memo ? ` (${memo})` : ''}`;
      const planMemoKeep = (t.plan_memo ? t.plan_memo + ' | ' : '') + splitNote;
      let remId = null;
      await withTx(async (exec) => {
        await exec.query(
          `UPDATE transactions SET status='actual', account_id=$1, txn_date=$2, amount=$3, fx_rate=$4, amount_mxn=$5,
             approved=$10, change_count=$6, plan_memo=$7, plan_amount=$3, receipt_no=$11, category_code=$12, updated_by=$8 WHERE id=$9`,
          [accountId, payDate, newAmount, fx, amountMxn, newChangeCount, planMemoKeep, req.ctx.perm.userId, id, approved, receiptNo, newCat]);
        await syncFreightTag(exec.query.bind(exec), id, { categoryCode: newCat, prevCategoryCode: t.category_code, amountMxn, tag });
        const rr = await exec.query(
          `INSERT INTO transactions
             (account_id, txn_date, direction, amount, currency, fx_rate, amount_mxn, category_code, status, kind, approved, owner_id, memo, created_by, recurring_rule_id, recurring_period, plan_amount, plan_date, is_private)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'plan','general',true,$9,$10,$9,$11,$12,$4,$2,$13) RETURNING id`,
          [t.account_id || null, planDate, t.direction, rem, t.currency, planFx, remMxn, newCat || null,
           req.ctx.perm.userId, remMemo, t.recurring_rule_id || null, remPeriod, t.is_private === true]);
        remId = Number(rr.rows[0].id);
      });
      await logEvent({ userId: req.ctx.perm.userId, action: 'update', target: `transaction:${id}`, detail: { confirm_pay: true, changed, approved, remainder: 'keep', remainder_amount: rem, remainder_txn_id: remId } });
      await afterTxnChange(id, req.ctx.perm.userId);   // 0258 전자결재 회차 집행완료
      return { ok: true, amount_mxn: amountMxn, changed, change_count: newChangeCount, approved,
        plan_amount: planAmt, diff: r2(newAmount - planAmt), remainder: 'keep', remainder_amount: rem, remainder_txn_id: remId };
    }
    await withTx(async (exec) => {
      await exec.query(
        `UPDATE transactions SET status='actual', account_id=$1, txn_date=$2, amount=$3, fx_rate=$4, amount_mxn=$5,
           approved=$10, change_count=$6, plan_memo=$7, receipt_no=$11, category_code=$12, updated_by=$8 WHERE id=$9`,
        [accountId, payDate, newAmount, fx, amountMxn, newChangeCount, planMemo, req.ctx.perm.userId, id, approved, receiptNo, newCat]);
      await syncFreightTag(exec.query.bind(exec), id, { categoryCode: newCat, prevCategoryCode: t.category_code, amountMxn, tag });
    });
    await logEvent({ userId: req.ctx.perm.userId, action: 'update', target: `transaction:${id}`, detail: { confirm_pay: true, changed, approved, remainder: 'close', category_code: newCat !== t.category_code ? newCat : undefined, freight_tag: tag.set ? (tag.invRows.length || 'customer') : undefined } });
    await afterTxnChange(id, req.ctx.perm.userId);   // 0258 전자결재 회차 집행완료
    return { ok: true, amount_mxn: amountMxn, changed, change_count: newChangeCount, approved,
      plan_amount: planAmt, diff: r2(newAmount - planAmt), remainder: 'close',
      saved: rem > 0.001 ? rem : 0, over: newAmount - planAmt > 0.001 ? r2(newAmount - planAmt) : 0 };
  });

  // ===== 0383b: 예정(전자결재·고정비 등) → SAT 납부로 실적 처리 =====
  // 예정 행 자체가 첫 세목 행이 되고(전자결재 회차 연결 유지), 나머지 세목은 같은 묶음으로 추가된다.
  //   body { account_id?, pay_date?, period?('YYYY-MM'), lines:[{tax_type, amount}], receipt_no?, memo? }
  //   기본 한 줄 {tax_type:'total'} = 「SAT 세금 (합계)」 손익 제외. 가산세(recargos)만 손익(7030).
  //   계획 대비: 첫 행 plan_amount = 원래 계획 − 나머지 세목 합 → 묶음 합계로 계획 대비가 맞는다.
  app.post('/api/transactions/:id/confirm-sat', { preHandler: [authGuard, requirePage('transactions')] }, async (req, reply) => {
    if (!(await moveReady())) return reply.code(503).send({ error: 'migration_required' });
    const id = Number(req.params.id);
    const t = (await query(`SELECT * FROM transactions WHERE id=$1 AND deleted_at IS NULL`, [id])).rows[0];
    if (!t) return reply.code(404).send({ error: 'not_found' });
    if (t.is_private && req.ctx.perm.role !== 'director') return reply.code(404).send({ error: 'not_found' });
    if (t.status !== 'plan') return reply.code(409).send({ error: 'not_plan' });
    if (t.sales_invoice_id) return reply.code(409).send({ error: 'sales_linked' });
    if (t.direction !== 'out') return reply.code(400).send({ error: 'sat_out_only' });
    if (t.currency !== 'MXN') return reply.code(400).send({ error: 'sat_mxn_only' });
    const apLock = await approvalPlanLock(query, id);
    if (apLock) return reply.code(409).send({ error: 'approval_not_approved', doc_no: apLock.doc_no, note: '결재가 끝난 뒤 실적 처리할 수 있습니다' });
    const b = req.body || {};
    const accountId = Number(b.account_id || t.account_id);
    if (!accountId) return reply.code(400).send({ error: 'account_required' });
    const acc = (await query(`SELECT id, currency FROM accounts WHERE id=$1 AND deleted_at IS NULL`, [accountId])).rows[0];
    if (!acc) return reply.code(400).send({ error: 'account_not_found' });
    if (acc.currency !== 'MXN') return reply.code(400).send({ error: 'sat_mxn_only' });
    if (!canOperateAccount(req.ctx.perm, accountId) || (t.account_id != null && !canOperateAccount(req.ctx.perm, t.account_id))) {
      return reply.code(403).send({ error: 'account_not_operable' });
    }
    const payDate = b.pay_date || toYMD(t.txn_date);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(payDate))) return reply.code(400).send({ error: 'bad_date' });
    const period = b.period ? String(b.period) : null;
    if (period && !/^\d{4}-(0[1-9]|1[0-2])$/.test(period)) return reply.code(400).send({ error: 'bad_period' });
    const p = planSat(b.lines, null);
    if (p.error) return reply.code(400).send(p);
    const planAmt = t.plan_amount != null ? Number(t.plan_amount) : Number(t.amount);
    const planDate = toYMD(t.plan_date) || toYMD(t.txn_date);
    const changed = Math.abs(p.sum - planAmt) > 0.001 || String(payDate) !== planDate;
    const isDir = req.ctx.perm.role === 'director';
    const approved = isDir;
    const uid = req.ctx.perm.userId;
    const receiptNo = (b.receipt_no != null && String(b.receipt_no).trim() !== '') ? String(b.receipt_no).trim().slice(0, 60) : null;
    const memoNote = b.memo ? String(b.memo).trim().slice(0, 200) : '';
    const planMemo = changed && memoNote ? ((t.plan_memo ? t.plan_memo + ' | ' : '') + `${new Date().toISOString().slice(0, 10)}: ${memoNote}`) : t.plan_memo;
    const rest = r2(p.sum - p.rows[0].amount);
    const ids = [id];
    const g = await withTx(async (c) => {
      const grp = Number((await c.query(`SELECT nextval('txn_move_group_seq') AS g`)).rows[0].g);
      const r0 = p.rows[0];
      await c.query(
        `UPDATE transactions SET status='actual', account_id=$1, txn_date=$2, amount=$3, fx_rate=1, amount_mxn=$3, approved=$4,
           change_count=$5, plan_memo=$6, plan_amount=$7, receipt_no=$8, category_code=$9, move_type='sat', move_group_id=$10,
           move_meta=$11, report_excluded=$12, updated_by=$13 WHERE id=$14`,
        [accountId, payDate, r0.amount, approved, Number(t.change_count || 0) + (changed ? 1 : 0), planMemo, r2(planAmt - rest), receiptNo,
         r0.cat, grp, JSON.stringify({ tax_type: r0.tax_type, period, total: p.sum, from_plan: true }), !r0.pl, uid, id]);
      for (const row of p.rows.slice(1)) {
        const rr = await c.query(
          `INSERT INTO transactions (account_id, txn_date, direction, amount, currency, fx_rate, amount_mxn, category_code, status, kind, approved,
             owner_id, created_by, memo, receipt_no, plan_amount, plan_date, is_private, move_type, move_group_id, move_meta, report_excluded)
           VALUES ($1,$2,'out',$3,'MXN',1,$3,$4,'actual','general',$5,$6,$6,$7,$8,$3,$9,$10,'sat',$11,$12,$13) RETURNING id`,
          [accountId, payDate, row.amount, row.cat, approved, uid, `SAT ${row.label}${period ? ' ' + period : ''}${t.memo ? ' · ' + String(t.memo).slice(0, 120) : ''}`,
           receiptNo, planDate, t.is_private === true, grp, JSON.stringify({ tax_type: row.tax_type, period, total: p.sum, from_plan: true }), !row.pl]);
        ids.push(Number(rr.rows[0].id));
      }
      return grp;
    });
    await logEvent({ userId: uid, action: 'update', target: `transaction:${ids.join(',')}`, detail: { confirm_sat: true, group: g, total: p.sum, plan: planAmt, approved } });
    await afterTxnChange(id, uid);   // 전자결재 회차 집행완료
    const plAmt = r2(p.rows.filter((r) => r.pl).reduce((s2, r) => s2 + r.amount, 0));
    return { ok: true, ids, group_id: g, approved, total: p.sum, pl_amount: plAmt, non_pl_amount: r2(p.sum - plAmt),
      plan_amount: planAmt, diff: r2(p.sum - planAmt), changed };
  });

  // 계획 대비 실적(고정비) 차이 리포트: 확정된 고정비 실적을 기간별로 계획 대비 비교
  app.get('/api/recurring/variance', { preHandler: [authGuard, requirePage('transactions')] }, async (req) => {
    const gran = req.query.granularity === 'week' ? 'week' : 'month';
    const bucket = gran === 'week' ? `to_char(date_trunc('week', t.txn_date), 'IYYY-"W"IW')` : `to_char(t.txn_date, 'YYYY-MM')`;
    const rows = (await query(
      `SELECT ${bucket} AS period,
              SUM(t.plan_amount * (CASE WHEN t.currency='USD' THEN t.fx_rate ELSE 1 END)) AS plan_mxn,
              SUM(t.amount_mxn) AS actual_mxn,
              COUNT(*) AS items,
              SUM(CASE WHEN t.change_count>0 THEN 1 ELSE 0 END) AS changed_items
         FROM transactions t
        WHERE t.recurring_rule_id IS NOT NULL AND t.status='actual' AND t.deleted_at IS NULL${privTxnCond(req.ctx.perm)}
        GROUP BY 1 ORDER BY 1 DESC LIMIT 60`)).rows;
    return { granularity: gran, items: rows.map((r) => {
      const plan = Number(r.plan_mxn) || 0, actual = Number(r.actual_mxn) || 0;
      return { period: r.period, plan_mxn: r2(plan), actual_mxn: r2(actual), diff_mxn: r2(actual - plan),
        items: Number(r.items), changed_items: Number(r.changed_items) };
    }) };
  });

  // 월별 고정비 집계 — 고정비 탭 상단(월간 총 고정비 3개월 카드)·추이 그래프·계정과목별 매트릭스용.
  // 데이터원: recurring_rule_id 보유 '지출' 거래의 amount_mxn. status로 실적(actual)/예정(plan) 분리.
  // 월 귀속: COALESCE(plan_date, txn_date) 기준(예정된 달에 귀속 — 고정비는 예정월이 곧 그 달 비용).
  // 게이팅: privTxnCond(비공개 고정비는 비디렉터에 제외) — 기존 고정비 variance와 동일 기준. (계좌 스코프는 미적용: variance와 대칭.)
  app.get('/api/recurring/monthly', { preHandler: [authGuard, requirePage('transactions')] }, async (req) => {
    const mRe = /^\d{4}-\d{2}$/;
    const from = mRe.test(String(req.query.from || '')) ? String(req.query.from) : null;
    const to = mRe.test(String(req.query.to || '')) ? String(req.query.to) : null;
    if (!from || !to || from > to) return { months: [], total: {}, by_cat: [], fx_rate: (await getUsdMxnRate()).rate, error: 'bad_range' };
    const fromDate = from + '-01';
    const [ty, tm] = to.split('-').map(Number);
    const nextY = tm === 12 ? ty + 1 : ty, nextM = tm === 12 ? 1 : tm + 1;
    const toExcl = `${nextY}-${String(nextM).padStart(2, '0')}-01`;
    const rows = (await query(
      `SELECT to_char(COALESCE(t.plan_date, t.txn_date), 'YYYY-MM') AS ym,
              t.category_code AS code, cat.name AS cat_name, t.status,
              SUM(t.amount_mxn) AS mxn
         FROM transactions t
         LEFT JOIN categories cat ON cat.code=t.category_code
        WHERE t.recurring_rule_id IS NOT NULL AND t.direction='out' AND t.deleted_at IS NULL
          AND COALESCE(t.plan_date, t.txn_date) >= $1::date
          AND COALESCE(t.plan_date, t.txn_date) <  $2::date${privTxnCond(req.ctx.perm)}
        GROUP BY 1, 2, 3, 4`, [fromDate, toExcl])).rows;
    // 연속 월 목록 생성
    const months = [];
    { let [y, m] = from.split('-').map(Number); const [ey, em] = to.split('-').map(Number);
      while (y < ey || (y === ey && m <= em)) { months.push(`${y}-${String(m).padStart(2, '0')}`);
        if (m === 12) { y++; m = 1; } else m++; } }
    const total = {}; months.forEach((ym) => { total[ym] = { actual: 0, plan: 0 }; });
    const catMap = new Map();
    const emptyM = () => { const o = {}; months.forEach((z) => { o[z] = { actual: 0, plan: 0 }; }); return o; };
    for (const r of rows) {
      const ym = r.ym; const v = Number(r.mxn) || 0;
      const bucket = r.status === 'actual' ? 'actual' : 'plan';
      if (!total[ym]) total[ym] = { actual: 0, plan: 0 };
      total[ym][bucket] = r2(total[ym][bucket] + v);
      const key = r.code || '(none)';
      if (!catMap.has(key)) catMap.set(key, { code: r.code || null, name: r.cat_name || '(미분류)', m: emptyM() });
      const c = catMap.get(key); if (!c.m[ym]) c.m[ym] = { actual: 0, plan: 0 };
      c.m[ym][bucket] = r2(c.m[ym][bucket] + v);
    }
    const by_cat = [...catMap.values()].sort((a, b) => {
      const sa = months.reduce((s, z) => s + a.m[z].actual + a.m[z].plan, 0);
      const sb = months.reduce((s, z) => s + b.m[z].actual + b.m[z].plan, 0);
      return sb - sa;
    });
    return { months, total, by_cat, fx_rate: (await getUsdMxnRate()).rate };
  });

  // ===== 예정(plan) 거래 계획 수정 =====
  // 매출에서 온 AR(sales_invoice_id)은 인보이스와 묶여 수정 불가. 일반 예정만 금액/날짜/메모 수정.
  app.patch('/api/transactions/:id/plan', { preHandler: [authGuard, requirePage('transactions')] }, async (req, reply) => {
    const id = Number(req.params.id);
    const t = (await query(`SELECT * FROM transactions WHERE id=$1 AND deleted_at IS NULL`, [id])).rows[0];
    if (!t) return reply.code(404).send({ error: 'not_found' });
    if (t.is_private && req.ctx.perm.role !== 'director') return reply.code(404).send({ error: 'not_found' });
    if (t.status !== 'plan') return reply.code(409).send({ error: 'not_plan' });
    if (t.sales_invoice_id) return reply.code(409).send({ error: 'sales_linked' });
    if (!canOperateAccount(req.ctx.perm, t.account_id)) return reply.code(403).send({ error: 'account_not_operable' });
    const b = req.body || {};
    // 0258 전자결재 예정: 금액·날짜는 결재 문서가 정한다(바꾸려면 전자결재에서 결재선 수정·회차 중단). 계좌만 지정 가능.
    if (await approvalLinkedPlan(id)) {
      const amtCh = b.amount != null && Math.abs(r2(b.amount) - Number(t.amount)) > 0.001;
      const dateCh = b.plan_date && b.plan_date !== (toYMD(t.plan_date) || toYMD(t.txn_date));
      if (amtCh || dateCh) return reply.code(409).send({ error: 'approval_linked', note: '전자결재 예정은 금액·날짜를 바꿀 수 없습니다(계좌만 지정)' });
    }
    const newAmount = b.amount != null ? r2(b.amount) : Number(t.amount);
    if (!(newAmount > 0)) return reply.code(400).send({ error: 'invalid_amount' });
    const newDate = b.plan_date || toYMD(t.plan_date) || toYMD(t.txn_date);
    let fx = Number(t.fx_rate) || 1;
    if (t.currency === 'USD') fx = Number(b.fx_rate) > 0 ? Number(b.fx_rate) : (await getUsdMxnRate()).rate;
    const amountMxn = r2(newAmount * fx);

    // ===== 자금출처 계좌 변경 (2026-08-26 — 2026-07-29 v3 에서 유실됐던 기능 복구) =====
    // "어느 은행계좌에서 출금되는지" 를 예정 행에서 직접 고친다.
    //  · account_id 키가 body 에 없으면 기존 계좌 유지 — 구프런트 하위호환.
    //  · null 허용 = (계좌 미지정) 으로 되돌리기.
    //  · 새 계좌도 운영권한(canOperateAccount) 필요 — 거래등록과 같은 원칙.
    //  · 실제로 바뀌면 plan_account_manual=true → 이후 고정비 규칙을 저장해도 이 회차의 '계좌만' 보존.
    //    (금액·계정과목은 종전대로 규칙을 따른다)
    let newAcc = t.account_id == null ? null : Number(t.account_id);
    if ('account_id' in b) {
      if (b.account_id == null || b.account_id === '') newAcc = null;
      else {
        const cand = Number(b.account_id);
        if (!Number.isInteger(cand) || cand <= 0) return reply.code(400).send({ error: 'bad_account_id' });
        const acc = (await query(`SELECT id FROM accounts WHERE id=$1 AND deleted_at IS NULL`, [cand])).rows[0];
        if (!acc) return reply.code(400).send({ error: 'bad_account_id' });
        newAcc = cand;
      }
      if (newAcc != null && !canOperateAccount(req.ctx.perm, newAcc)) {
        return reply.code(403).send({ error: 'account_not_operable' });
      }
    }
    const accountChanged = (t.account_id == null ? null : Number(t.account_id)) !== newAcc;

    const changed = Math.abs(newAmount - Number(t.amount)) > 0.001 || newDate !== toYMD(t.txn_date) || accountChanged;
    const memo = b.memo ? String(b.memo).trim() : null;
    const newCount = Number(t.change_count || 0) + (changed ? 1 : 0);
    const planMemo = changed && memo
      ? ((t.plan_memo ? t.plan_memo + ' | ' : '') + `${new Date().toISOString().slice(0, 10)}(계획수정): ${memo}`)
      : t.plan_memo;
    // 예정 거래는 계획=현재값이므로 txn_date/amount와 plan_date/plan_amount를 함께 갱신
    await query(
      `UPDATE transactions SET txn_date=$1, amount=$2, fx_rate=$3, amount_mxn=$4, plan_amount=$2, plan_date=$1,
         change_count=$5, plan_memo=$6, account_id=$7,
         plan_account_manual = CASE WHEN $8::boolean THEN true ELSE plan_account_manual END,
         updated_by=$9 WHERE id=$10`,
      [newDate, newAmount, fx, amountMxn, newCount, planMemo, newAcc, accountChanged, req.ctx.perm.userId, id]);
    await logEvent({ userId: req.ctx.perm.userId, action: 'update', target: `transaction:${id}`,
      detail: { plan_edit: true, changed, account_changed: accountChanged,
        account_from: t.account_id == null ? null : Number(t.account_id), account_to: newAcc } });
    return { ok: true, changed, change_count: newCount, account_changed: accountChanged, account_id: newAcc };
  });

  // ===== 예정(계획) 라인 삭제 — 디렉터 전용 (2026-08-26) =====
  // 재무 > 거래등록 > 「예정 내역(실적 처리)」에서 경과된 건·앞으로 예정된 건을 라인 단위로 지운다.
  //  · **소프트 삭제**(deleted_at) — 데이터는 남고 현금흐름·거래목록·예정 내역·계획대비실적에서만 빠진다.
  //    (loadCashTxns / /api/transactions / pending-plans 전부 deleted_at IS NULL 기준이라 별도 처리 불필요)
  //  · **고정비 회차**: recurringProjections 의 기존 회차 조회(exRows)는 deleted_at 을 보지 않으므로
  //    지운 회차는 자동전개로도 되살아나지 않는다(삭제 의도 보존). 규칙 자체는 그대로 두므로
  //    다음 달 회차는 정상적으로 생성·전개된다 → "반복되는 고정비 중 이 한 줄만" 삭제가 정확히 성립.
  //  · **마케팅 라인**: marketing_spend_lines.txn_id 링크는 그대로 두고 거래만 지운다.
  //    마케팅 계획 저장/승인 로직이 txn_deleted 를 보고 건너뛰므로 재생성되지 않는다.
  //  · **매출(인보이스) 수금 예정**은 삭제 불가(sales_linked) — 반제·미수금 무결성. 매출에서 처리.
  //  · 실적(actual)은 절대 대상 아님(not_plan) — 집행 이력은 이 경로로 지울 수 없다.
  //  · 사유는 plan_memo 에 누적 기록 + 감사로그(action='delete', detail.plan_delete=true).
  app.post('/api/transactions/plans/delete', { preHandler: [authGuard, requireDirector] }, async (req, reply) => {
    const raw = Array.isArray(req.body && req.body.ids) ? req.body.ids : [];
    const ids = [...new Set(raw.map(Number).filter((n) => Number.isInteger(n) && n > 0))];
    if (!ids.length) return reply.code(400).send({ error: 'ids_required' });
    if (ids.length > 200) return reply.code(400).send({ error: 'too_many_ids' });
    const reason = req.body && req.body.reason ? String(req.body.reason).trim().slice(0, 300) : null;

    const rows = (await query(
      `SELECT id, status, kind, sales_invoice_id, recurring_rule_id, direction, amount, currency,
              category_code, memo, plan_memo, account_id,
              to_char(COALESCE(plan_date, txn_date),'YYYY-MM-DD') AS plan_date
         FROM transactions
        WHERE id = ANY($1) AND deleted_at IS NULL`, [ids])).rows;
    const byId = new Map(rows.map((r) => [Number(r.id), r]));

    const targets = []; const skipped = [];
    for (const id of ids) {
      const t = byId.get(id);
      if (!t) { skipped.push({ id, error: 'not_found' }); continue; }
      if (t.status !== 'plan') { skipped.push({ id, error: 'not_plan' }); continue; }
      if (t.sales_invoice_id != null) { skipped.push({ id, error: 'sales_linked' }); continue; }
      if (t.kind !== 'general') { skipped.push({ id, error: 'kind_not_deletable' }); continue; }
      if (await approvalLinkedPlan(id)) { skipped.push({ id, error: 'approval_linked' }); continue; }   // 0258 전자결재에서 회차 중단·문서 삭제
      targets.push(t);
    }

    if (targets.length) {
      const today = new Date().toISOString().slice(0, 10);
      await withTx(async (c) => {
        for (const t of targets) {
          const note = `${today}(계획삭제)${reason ? `: ${reason}` : ''}`;
          const planMemo = t.plan_memo ? `${t.plan_memo} | ${note}` : note;
          await c.query(
            `UPDATE transactions SET deleted_at=now(), plan_memo=$1, updated_by=$2 WHERE id=$3 AND deleted_at IS NULL`,
            [planMemo, req.ctx.perm.userId, t.id]);
        }
      });
      for (const t of targets) {
        await logEvent({ userId: req.ctx.perm.userId, action: 'delete', target: `transaction:${t.id}`,
          detail: { plan_delete: true, plan_date: t.plan_date, direction: t.direction,
            amount: Number(t.amount), currency: t.currency, category_code: t.category_code, memo: t.memo,
            recurring_rule_id: t.recurring_rule_id == null ? null : Number(t.recurring_rule_id),
            bulk: ids.length > 1, reason } });
      }
    }
    return { ok: true, deleted: targets.length, deleted_ids: targets.map((t) => Number(t.id)),
      skipped, requested: ids.length };
  });

  // ===== 잔액 보완 스트림 =====
  // 원칙: "현금흐름의 누적잔고 = 잔액을 볼 수 있는 계좌(viewIds)들의 실제 잔액 합".
  // 세부내역(일자 상세·계획대비실적 항목)은 기존대로 detail 권한 기준이지만,
  // 잔액 계산에는 '잔액만' 계좌·세부차단(현금·불공제) 계좌·비공개 고정비 거래까지 전부 포함해야
  // 재무/계좌 화면의 잔액 합과 현금흐름 잔고가 일치한다.
  // 이 헬퍼는 detail 스트림(loadCashTxns)에서 빠지지만 잔액에는 반영돼야 하는 거래(보완분)만 돌려준다.
  // 항목화 금지 — 메모·계정과목 없이 금액·날짜·방향만 조회하고, 합산에만 쓴다.
  async function loadHiddenBalanceTxns(perm) {
    const a = perm && perm.accountAccess;
    const args = []; const ors = [];
    let baseCond;
    if (!a || a.all) {
      // 디렉터/소시오(all): 세부차단 계좌 + (비디렉터인 소시오는) 비공개 거래가 보완분.
      baseCond = 't.deleted_at IS NULL AND t.account_id IS NOT NULL';
      const block = blockedDetailAccountIds(perm);
      // 세부차단 계좌 보완분: '실적'만 — 예정은 이제 detail 스트림에 항목으로 직접 나가므로(위 참조) 여기 담으면 이중계상.
      if (block.length) { args.push(block); ors.push(`(t.account_id = ANY($${args.length}) AND t.status='actual')`); }
      if (perm.role !== 'director') ors.push('t.is_private=true');
      if (!ors.length) return []; // 디렉터 무제한 — detail 스트림이 이미 전체라 보완분 없음
    } else {
      const view = allowedAccountIds(perm);
      if (!view || !view.length) return [];
      args.push(view);
      baseCond = `t.deleted_at IS NULL AND t.account_id = ANY($${args.length})`;
      const detail = allowedDetailAccountIds(perm);
      ors.push('t.is_private=true'); // 비공개 고정비 실적도 잔액엔 반영(잔액=현실)
      if (detail.length) { args.push(detail); ors.push(`t.account_id <> ALL($${args.length})`); }
      else { ors.length = 0; } // detail 계좌가 하나도 없으면 view 전체가 보완분
    }
    const cond = ors.length ? `${baseCond} AND (${ors.join(' OR ')})` : baseCond;
    return (await query(
      `SELECT t.account_id, t.direction, t.status, to_char(t.txn_date,'YYYY-MM-DD') AS txn_date,
              to_char(t.plan_date,'YYYY-MM-DD') AS plan_date, t.amount_mxn
         FROM transactions t
        WHERE ${cond}`, args)).rows;
  }

  // 모든 거래(현금흐름용) 로딩 헬퍼 — 권한 계좌로 필터(잔고·AP용).
  // AR(수금예정)은 account_id=NULL 인 plan·in 거래라 비디렉터에선 자동 제외되고, 별도(전사)로 계산한다.
  async function loadCashTxns(perm) {
    const allow = allowedDetailAccountIds(perm);   // null = 전체(디렉터). "잔액만" 계좌 제외.
    const args = [];
    let cond = 't.deleted_at IS NULL';
    if (allow !== null) {
      if (allow.length === 0) return [];
      // 계좌미지정(NULL) 거래 = 회사 공통 예정(마케팅 계획·계좌미지정 수동 예정) — 계좌 권한과 무관하게 포함.
      // (아래 세부차단 필터의 'NULL 유지' 의도와 대칭. 기존엔 NULL 예외가 빠져 비디렉터 현금흐름에서 마케팅 예정이 통째로 누락)
      args.push(allow); cond += ` AND (t.account_id IS NULL OR t.account_id = ANY($${args.length}))`;
    }
    // 현금·불공제 세부 차단(디렉터 포함): '과거 실집행(actual)'만 숨긴다. 예정(plan)=자금계획은 민감 이력이
    // 아니므로 항목으로 통과 — "어떤 계좌든 계획은 계획으로 반영" 원칙(2026-07-04 디렉터 확정).
    // (이중계상 방지: loadHiddenBalanceTxns가 정확히 대칭으로 '실적만' 보완)
    const block = blockedDetailAccountIds(perm);
    if (block.length) { args.push(block); cond += ` AND (t.account_id IS NULL OR t.account_id <> ALL($${args.length}) OR t.status='plan')`; }
    // 비공개 고정비 거래(예정·실적): 디렉터 외 현금흐름·계획대비실적에서 제외
    cond += privTxnCond(perm);
    // 비활성(active=false) 고정비의 '미실행(plan)' 회차는 자금계획에서 제외 (2026-08-14 디렉터 요청)
    //  — 고정비를 껐는데 이미 [생성]된 예정 회차가 남아 현금흐름 그래프·워터폴에 계속 지출로 잡히던 문제.
    //    자동전개(recurringProjections)는 이미 active=true 만 보므로 이걸로 두 경로의 기준이 일치한다.
    //    ⚠ 데이터는 그대로 두고 '표시에서만' 제외 → 규칙을 다시 켜면 회차가 즉시 되살아난다(삭제 아님).
    //    실적(actual)은 실제 집행 이력이므로 규칙 상태와 무관하게 항상 포함.
    cond += ` AND (t.recurring_rule_id IS NULL OR t.status='actual'
                   OR EXISTS (SELECT 1 FROM recurring_rules rr
                               WHERE rr.id=t.recurring_rule_id AND rr.active=true AND rr.deleted_at IS NULL))`;
    return (await query(
      `SELECT t.id, t.direction, t.status, to_char(t.txn_date,'YYYY-MM-DD') AS txn_date, t.amount, t.currency, t.fx_rate, t.amount_mxn,
              t.plan_amount, to_char(t.plan_date,'YYYY-MM-DD') AS plan_date, t.category_code, cat.name AS category_name,
              t.recurring_rule_id, rr.name AS rule_name, rr.active AS rule_active,
              t.sales_invoice_id, t.account_id, a.name AS account_name, t.memo, t.approved, t.report_excluded,
              (t.plan_amount * (CASE WHEN t.currency='USD' THEN t.fx_rate ELSE 1 END)) AS plan_amount_mxn
         FROM transactions t
         LEFT JOIN categories cat ON cat.code=t.category_code
         LEFT JOIN accounts a ON a.id=t.account_id
         LEFT JOIN recurring_rules rr ON rr.id=t.recurring_rule_id
        WHERE ${cond}`, args)).rows;
  }
  // 지난달 미처리 고정비 예정 제외 (2026-11-03 디렉터) — 같은 고정비가 이번 달에도 돌고 있으면
  // 지난달 이전의 미처리 예정은 이번 달 회차로 대체된 것으로 보고 자금계획(현금흐름·필요자금·이번 달 달력)에서 뺀다.
  // 「지난 예정은 오늘로 이월」과 겹쳐 같은 고정비가 한 달에 2~3건 잡히던 문제. 데이터 불변 · 실적 불변. recurring.js 참고.
  async function dropSupersededRecurring(txns, thisMonth) {
    if (!txns.some((t) => t.status === 'plan' && t.recurring_rule_id != null)) return 0;
    const rules = (await query(
      `SELECT id, active, deleted_at, to_char(start_date,'YYYY-MM-DD') AS start_date, end_month FROM recurring_rules`)).rows;
    const running = runningRuleIds(rules, thisMonth);
    let n = 0;
    for (let i = txns.length - 1; i >= 0; i--) {
      if (isSupersededRecurringPlan(txns[i], running, thisMonth)) { txns.splice(i, 1); n++; }
    }
    return n;
  }
  // 미생성 고정비 회차 자동전개 (월 예산 예측 · 은행계좌별 필요자금 공용).
  // months: ['YYYY-MM', ...]. 활성 규칙 → 각 달 전개 → 이미 회차 거래가 존재하는 (rule_id, period) 제외
  // — 삭제분 포함(삭제 의도 보존: 지운 회차는 예측에도 안 살림. deleted_at 조건 없이 조회).
  // 권한: 비공개(is_private) 규칙은 디렉터만(loadCashTxns의 비공개 고정비 정책과 동일),
  //       계좌미지정(NULL) 규칙 통과, 비디렉터는 detail 허용 계좌만("계획은 계획으로 반영" 원칙).
  // USD 규칙 환산: 오늘 환율(현금흐름·잔액과 동일 기준).
  async function recurringProjections(perm, months) {
    if (!months || !months.length) return [];
    const privCond = perm.role === 'director' ? '' : ' AND r.is_private=false';
    const rules = (await query(
      `SELECT r.id, r.name, r.category_code, cat.name AS category_name, r.amount, r.direction, r.currency,
              r.account_id, a.name AS account_name, r.freq, r.weekday, r.day_of_month, to_char(r.start_date,'YYYY-MM-DD') AS start_date, r.end_month
         FROM recurring_rules r
         LEFT JOIN categories cat ON cat.code=r.category_code
         LEFT JOIN accounts a ON a.id=r.account_id
        WHERE r.deleted_at IS NULL AND r.active=true${privCond}`)).rows;
    const allow = allowedDetailAccountIds(perm);
    const visRules = rules.filter((r) => allow === null || r.account_id == null || allow.includes(Number(r.account_id)));
    if (!visRules.length) return [];
    // 기존 회차 조회 — period 일치 "또는" 유효일(plan_date||txn_date)이 대상 달인 거래 전부.
    // period에만 의존하면 구버전 생성분·수정 흐름에서 period가 비거나 형식이 달라
    // 이미 생성된 회차가 자동전개로 이중 표시될 수 있다 → 유효일 기준을 함께 본다(occurrenceExists).
    const pOrs = months.map((_, i) => `recurring_period = $${i + 2} OR recurring_period LIKE 'W' || $${i + 2} || '%'`).join(' OR ');
    const mIn = months.map((_, i) => `$${i + 2}`).join(',');
    const exRows = (await query(
      `SELECT recurring_rule_id AS rid, recurring_period AS p,
              to_char(COALESCE(plan_date, txn_date),'YYYY-MM-DD') AS eff
         FROM transactions
        WHERE recurring_rule_id = ANY($1)
          AND (${pOrs} OR to_char(COALESCE(plan_date, txn_date),'YYYY-MM') IN (${mIn}))`,
      [visRules.map((r) => r.id), ...months])).rows;
    const sets = { periods: new Set(), months: new Set(), dates: new Set() };
    for (const r of exRows) {
      if (r.p != null) sets.periods.add(`${r.rid}|${r.p}`);
      if (r.eff) { sets.months.add(`${r.rid}|${r.eff.slice(0, 7)}`); sets.dates.add(`${r.rid}|${r.eff}`); }
    }
    // 시그니처 셋: 그 달들의 '살아있는' 모든 거래(규칙 연결 여부 무관) — 중복 규칙·수동 등록 이중 방지용.
    // 삭제분은 제외(지운 거래가 전개를 계속 막으면 안 됨). occurrenceDuplicated 참고.
    const sigRows = (await query(
      `SELECT direction, category_code, account_id, currency, amount,
              to_char(COALESCE(plan_date, txn_date),'YYYY-MM') AS m
         FROM transactions
        WHERE deleted_at IS NULL
          AND to_char(COALESCE(plan_date, txn_date),'YYYY-MM') IN (${months.map((_, i) => `$${i + 1}`).join(',')})`,
      months)).rows;
    const sigs = new Set(sigRows.map((t) => sigKey(t.direction, t.category_code, t.currency, t.amount, t.m, t.account_id)));
    const usd = (await getUsdMxnRate()).rate;
    const projections = [];
    for (const m of months) {
      const [my, mm] = m.split('-').map(Number);
      const mEnd = `${m}-${String(new Date(Date.UTC(my, mm, 0)).getUTCDate()).padStart(2, '0')}`;
      for (const r of visRules) {
        const occ = expandBetween({
          freq: r.freq, start_date: r.start_date,
          day_of_month: r.day_of_month == null ? null : Number(r.day_of_month),
          weekday: r.weekday == null ? null : Number(r.weekday), end_month: r.end_month,
        }, `${m}-01`, mEnd);
        for (const o of occ) {
          if (occurrenceExists(sets, r, o)) continue;          // 같은 규칙의 회차 존재(period/유효일)
          if (occurrenceDuplicated(sigs, r, o)) continue;      // 중복 규칙·수동 등록 등 같은 지출이 이미 있음
          projections.push({ direction: r.direction, category_code: r.category_code, category_name: r.category_name,
            account_id: r.account_id, account_name: r.account_name, rule_id: Number(r.id),
            date: o.date, amount_mxn: r2(Number(r.amount) * (r.currency === 'USD' ? usd : 1)), rule_name: r.name });
        }
      }
    }
    return projections;
  }
  // AR(인보이스 수금예정) 금액을 '미수 잔액' 기준으로 보정 (2026-08-06 디렉터 확정, 워터폴·필요자금 공용):
  // 수금예정 거래는 발행 시 인보이스 총액으로 생성되고 반제(입금) 후에도 금액이 줄지 않으므로,
  // 그대로 쓰면 기수금분까지 예정으로 이중 반영된다. → 수금/정산 화면과 동일한 잔액식
  // (총액 − Σ sales_payment_allocations, NC 비현금 반제 포함)으로 치환하고,
  // 완납·미발행(posted 아님)·삭제 인보이스의 예정은 제거. 「매출입금 예정」 = 수금/정산의 수금잔액과 일치.
  async function adjustArPlansToOutstanding(txnsAll) {
    const arPlan = (t) => t.status === 'plan' && t.direction === 'in' && t.sales_invoice_id != null;
    const invIds = [...new Set(txnsAll.filter(arPlan).map((t) => Number(t.sales_invoice_id)))];
    if (!invIds.length) return;
    const osRows = (await query(
      `SELECT si.id, CASE WHEN si.status='posted' AND si.deleted_at IS NULL
                          THEN (si.total_mxn - COALESCE(pa.paid,0)) ELSE 0 END AS outstanding
         FROM sales_invoices si
         LEFT JOIN (SELECT invoice_id, SUM(amount) AS paid FROM sales_payment_allocations GROUP BY invoice_id) pa ON pa.invoice_id=si.id
        WHERE si.id = ANY($1)`, [invIds])).rows;
    const osMap = new Map(osRows.map((r) => [Number(r.id), Number(r.outstanding)]));
    const seenInv = new Set();   // 같은 인보이스에 예정이 중복이면 첫 건에만 잔액 배정(이중 방지)
    for (let i = txnsAll.length - 1; i >= 0; i--) {
      const t = txnsAll[i];
      if (!arPlan(t)) continue;
      const invId = Number(t.sales_invoice_id);
      const rem = (!seenInv.has(invId) && osMap.has(invId)) ? osMap.get(invId) : 0;
      seenInv.add(invId);
      if (rem >= AR_PAID_EPS) t.amount_mxn = r2(rem);
      else txnsAll.splice(i, 1);
    }
  }
  // accountIds(선택): 지정 시 그 계좌들로만 기초잔고를 좁힌다(현금잔액 워터폴의 계좌별 세분화용).
  // 여전히 권한(allow)과의 교집합만 반영 — 권한 밖 계좌를 넘겨도 무시됨.
  async function openingBalanceMxn(perm, accountIds) {
    const usd = (await getUsdMxnRate()).rate;
    // 잔액 열람(viewIds) 기준 — '잔액만' 계좌·세부차단(현금·불공제) 계좌도 기초잔고에 포함.
    // (현금흐름 잔고 = 잔액 열람 가능 계좌들의 실제 잔액 합. 세부내역만 detail 기준으로 숨긴다.)
    const allow = allowedAccountIds(perm);
    const args = [];
    let cond = 'deleted_at IS NULL';
    if (allow !== null) {
      if (allow.length === 0) return 0;
      args.push(allow); cond += ` AND id = ANY($${args.length})`;
    }
    if (accountIds && accountIds.length) {
      args.push(accountIds); cond += ` AND id = ANY($${args.length})`;
    }
    const accs = (await query(`SELECT currency, open_balance FROM accounts WHERE ${cond}`, args)).rows;
    return accs.reduce((s, a) => s + Number(a.open_balance) * (a.currency === 'USD' ? usd : 1), 0);
  }

  // 현금흐름 집계: 기간별 유입/유출/순액/누적잔고
  // query: granularity=month|week|day, includePlan=0|1  (day = 현금잔액 워터폴용)
  //        accounts=1,3,5 (선택) — 지정 시 그 은행계좌들만 집계(계좌미지정 공용 예정 항목은 제외).
  //        미지정이면 기존과 동일하게 권한 내 전체 계좌 합산.
  app.get('/api/cashflow', { preHandler: [authGuard, requirePage('transactions')] }, async (req) => {
    const granularity = (req.query.granularity === 'week' || req.query.granularity === 'day') ? req.query.granularity : 'month';
    const includePlan = req.query.includePlan === '1' || req.query.includePlan === 'true';
    let selAccIds = null;
    if (req.query.accounts != null && String(req.query.accounts).trim() !== '') {
      selAccIds = String(req.query.accounts).split(',').map((s) => Number(s.trim())).filter((n) => Number.isInteger(n));
      if (!selAccIds.length) selAccIds = null;
    }
    const txnsAll = await loadCashTxns(req.ctx.perm);
    await adjustArPlansToOutstanding(txnsAll);
    await dropSupersededRecurring(txnsAll, new Date().toISOString().slice(0, 7));   // 2026-11-03 지난달 미처리 고정비 제외
    // 이월 규칙 기준일 — ⚠ 반드시 아래 hidden 루프보다 먼저 선언할 것.
    // (2026-08-06 수정: 기존엔 이 선언이 hidden 루프 뒤에 있어 TDZ ReferenceError →
    //  보완분에 예정(비공개 고정비 plan)이 있는 비디렉터(소시오·재무 등)에서만 /api/cashflow 가 500으로 죽었음.
    //  디렉터는 보완분이 항상 빈 배열이라 루프가 안 돌아 드러나지 않던 버그.)
    // (2026-08-14: 자동전개 블록에서도 쓰므로 선언을 더 위로 올림 — 아래 사용처보다 항상 먼저.)
    const todayStrCF = new Date().toISOString().slice(0, 10);
    // ===== 미생성 고정비 자동전개 합류 (2026-08-14 디렉터 요청) =====
    // 지금까지 현금흐름 그래프·현금잔액 워터폴은 transactions(=[생성]된 예정)만 봤다.
    // → 고정비를 새로 등록하고 [생성]을 누르지 않으면 달력 「월 예산 예측」·「은행계좌별 필요자금」에는
    //   보이는데 그래프·워터폴에는 전혀 안 나오는 불일치가 있었다. 두 화면이 쓰는 것과 '같은'
    //   recurringProjections 를 여기서도 합류시켜 기준을 일원화한다.
    // 규칙: ① 「예정 포함」 모드에서만(실적만 모드는 불변) ② 오늘이 속한 달부터 — 과거 달은 실적 확정이라 전개 금지
    //       ③ 지평 = 기존 거래의 최종 유효월까지(최대 24개월) → 그래프 x축이 자동전개 때문에 늘어나지 않음
    //       ④ proj=0 이면 제외 — 달력·필요자금의 「자동전개 포함/제외」 토글과 동일한 파라미터
    // 중복 방지는 recurringProjections 내부(occurrenceExists/occurrenceDuplicated)가 담당 — 이미 생성했거나
    // 삭제한 회차, 같은 지출의 수동 등록분은 전개되지 않는다.
    if (includePlan && String(req.query.proj == null ? '1' : req.query.proj) !== '0') {
      const thisMonth = todayStrCF.slice(0, 7);
      let maxM = thisMonth;
      for (const t of txnsAll) {
        const eff = String(t.status === 'actual' ? t.txn_date : (t.plan_date || t.txn_date) || '').slice(0, 7);
        if (eff && eff > maxM) maxM = eff;
      }
      // until=YYYY-MM (2026-08-14 v2): 화면이 보고 있는 종료월. 워터폴은 사용자가 미래 달(예: 12월)을
      // 직접 고를 수 있는데, 지평을 '기존 거래의 최종 유효월'로만 잡으면 그 이후 달에는 고정비가 통째로
      // 비어 「고정비 목록에는 있는데 현금흐름엔 없다」가 된다. 표시 종료월까지 전개한다(상한 24개월은 유지).
      const until = String(req.query.until || '').slice(0, 7);
      if (/^\d{4}-\d{2}$/.test(until) && until > maxM) maxM = until;
      const [y0, m0] = thisMonth.split('-').map(Number);
      const [y1, m1] = maxM.split('-').map(Number);
      const span = Math.max(0, Math.min(23, (y1 - y0) * 12 + (m1 - m0)));
      const months = [];
      for (let i = 0; i <= span; i++) months.push(new Date(Date.UTC(y0, m0 - 1 + i, 1)).toISOString().slice(0, 7));
      const projs = await recurringProjections(req.ctx.perm, months);
      for (const p of projs) {
        const amt = r2(Number(p.amount_mxn) || 0);
        // 합성 id: 실제 transactions.id(양수)와 절대 겹치지 않도록 음수. (규칙, 날짜)로 결정적 —
        // 워터폴 「예정 개별 선택」의 제외 집합(exIds)이 재조회 후에도 같은 항목을 가리킨다.
        const ymd = String(p.date);
        const dn = Number(ymd.slice(2, 4) + ymd.slice(5, 7) + ymd.slice(8, 10));   // YYMMDD
        txnsAll.push({
          id: -(Number(p.rule_id) * 1000000 + dn),
          direction: p.direction, status: 'plan',
          txn_date: ymd, plan_date: ymd,
          amount: amt, currency: 'MXN', fx_rate: 1, amount_mxn: amt,
          plan_amount: amt, plan_amount_mxn: amt,
          category_code: p.category_code, category_name: p.category_name,
          recurring_rule_id: Number(p.rule_id), rule_name: p.rule_name || null, rule_active: true,
          sales_invoice_id: null,
          account_id: p.account_id == null ? null : Number(p.account_id),
          account_name: p.account_name || null,
          memo: `자동전개 · ${p.rule_name || '고정비'}`,
          approved: true, report_excluded: false, projected: true,
        });
      }
    }
    // 계좌미지정 예정의 계좌 귀속 (2026-08-06 디렉터 확정): 수금예정(AR)뿐 아니라
    // 계좌미지정(NULL) '모든' 예정 거래(수동 예정 수입/지출·마케팅 계획 등)를
    // 「수금 기본계좌」(accounts.ar_default=true, 현재 BBVA)로 귀속한다 —
    // 계좌 칩으로 그 계좌를 선택하면 전부 포함, 다른 계좌에는 잡히지 않음(제외 대신 기본계좌 귀속).
    // 전체 계좌 보기는 기존과 동일(어차피 전부 합산). 원본 데이터 불변 — 표시 계산에서만 귀속.
    {
      const arAcc = (await query(`SELECT id, name FROM accounts WHERE ar_default=true AND deleted_at IS NULL LIMIT 1`)).rows[0];
      if (arAcc) {
        for (const t of txnsAll) {
          if (t.status === 'plan' && t.account_id == null) {
            t.account_id = Number(arAcc.id);
            t.account_name = arAcc.name;
          }
        }
      }
    }
    const txns = selAccIds ? txnsAll.filter((t) => t.account_id != null && selAccIds.includes(Number(t.account_id))) : txnsAll;
    const opening = await openingBalanceMxn(req.ctx.perm, selAccIds);
    const hiddenAll = await loadHiddenBalanceTxns(req.ctx.perm); // 잔액 보완분(항목 미노출, 누적잔고에만 합산)
    const hidden = selAccIds ? hiddenAll.filter((t) => t.account_id != null && selAccIds.includes(Number(t.account_id))) : hiddenAll;
    const mappedTx = txns.map((t) => ({
      direction: t.direction, status: t.status, amount_mxn: Number(t.amount_mxn) || 0,
      txn_date: String(t.txn_date).slice(0, 10), plan_date: t.plan_date ? String(t.plan_date).slice(0, 10) : null,
    }));
    for (const t of hidden) {
      if (t.status !== 'actual') {
        const eff = String(t.plan_date || t.txn_date).slice(0, 10);
        if (eff < todayStrCF) t.plan_date = todayStrCF; // 이월 규칙(보완분 예정)
      }
    }
    const mappedHidden = hidden.map((t) => ({
      direction: t.direction, status: t.status, amount_mxn: Number(t.amount_mxn) || 0,
      txn_date: String(t.txn_date).slice(0, 10), plan_date: t.plan_date ? String(t.plan_date).slice(0, 10) : null,
    }));
    // 이월 규칙: 예정(plan)의 유효일이 오늘보다 과거면 '오늘'로 귀속(집계·세부표 공통) — 데이터 불변, 계산만 이동
    for (const t of mappedTx) {
      if (t.status !== 'plan') continue;
      const eff = String(t.plan_date || t.txn_date).slice(0, 10);
      if (eff < todayStrCF) t.plan_date = todayStrCF;
    }
    // 출처 태그 (2026-08-14 v2) — 「고정비 목록과 현금흐름이 안 맞는다」를 화면이 스스로 설명하도록,
    // 모든 항목에 어디서 온 돈인지 붙인다. auto=미생성 고정비 자동전개 / fx=고정비가 [생성]한 회차 /
    // ar=매출 인보이스 수금예정 / man=수동 등록(고정비 아님).
    const srcOf = (t) => (t.projected ? 'auto' : t.recurring_rule_id != null ? 'fx' : t.sales_invoice_id != null ? 'ar' : 'man');
    const rows = aggregateCashflow(mappedTx, { granularity, includePlan, openingBalance: opening });
    // plans=1 (2026-08-13): 「예정 포함」 모드에서 개별 예정 거래 목록(전체 리스트업 + 중복선택 제외용).
    // 집계와 동일 스트림(txns = AR 미수잔액 보정·계좌귀속·계좌칩 필터 후) + 동일 이월 규칙이라
    // 프런트에서 항목 단위로 빼면 rows/breakdown과 수치가 정확히 맞는다.
    // memo는 breakdown txs와 동일하게 detail 권한으로 걸러진 스트림 — 추가 노출 없음. 240자 컷.
    let planItems = null;
    if (req.query.plans === '1' && includePlan) {
      planItems = txns
        .filter((t) => t.status !== 'actual')
        .map((t) => {
          const od = String(t.plan_date || t.txn_date).slice(0, 10);
          const d = od < todayStrCF ? todayStrCF : od;   // 이월 규칙 동일 적용(od=원래 계획일)
          return { id: Number(t.id), d, od, dir: t.direction, amt: r2(Number(t.amount_mxn) || 0),
            cat: t.category_name || t.category_code || '(계정없음)', acct: t.account_name || null,
            memo: String(t.memo == null ? '' : t.memo).trim().slice(0, 240),
            pj: t.projected ? 1 : 0,   // 1 = 아직 [생성] 안 한 고정비 자동전개분(2026-08-14)
            src: srcOf(t),             // auto | fx | ar | man  (2026-08-14 v2 — 고정비 대사용)
            rid: t.recurring_rule_id != null ? Number(t.recurring_rule_id) : null,
            rn: t.rule_name || null,
            inv: t.sales_invoice_id != null ? Number(t.sales_invoice_id) : null };
        })
        .sort((a, b) => (a.d < b.d ? -1 : a.d > b.d ? 1 : Math.abs(b.amt) - Math.abs(a.amt)));
    }
    // breakdown=1: 기간별 계정과목 유입/유출 합 (현금잔액 워터폴의 툴팁·세부 표용)
    // aggregateCashflow와 동일 규칙: 실적=거래일, 예정=계획일(includePlan일 때만 포함). 보완분(hidden) 제외 — 항목화 금지 원칙.
    let breakdown = null;
    if (req.query.breakdown === '1') {
      breakdown = {};
      for (const t of txns) {
        if (!includePlan && t.status !== 'actual') continue;
        let date = t.status === 'actual' ? String(t.txn_date).slice(0, 10) : String(t.plan_date || t.txn_date).slice(0, 10);
        if (t.status !== 'actual' && date < todayStrCF) date = todayStrCF; // 이월 규칙 동일 적용
        const key = bucketKey(date, granularity);
        const name = t.category_name || t.category_code || '(계정없음)';
        const arr = (breakdown[key] = breakdown[key] || {});
        const cell = (arr[name] = arr[name] || { name, in: 0, out: 0, plan_in: 0, plan_out: 0, txs: [] });
        const amt = Number(t.amount_mxn) || 0;
        const f = t.status === 'actual' ? (t.direction === 'in' ? 'in' : 'out') : (t.direction === 'in' ? 'plan_in' : 'plan_out');
        cell[f] = r2(cell[f] + amt);
        // 개별 거래 목록 (2026-08-12): 구간별 세부내역 표 금액 hover 시 집행 메모·실적/예정 구분 표시용.
        // d=집계에 쓴 유효일(실적=거래일, 예정=계획일·이월 반영), st: a=집행(actual)/p=예정(plan).
        // memo는 240자 컷(툴팁용) — 전문은 거래목록에서. loadCashTxns가 이미 세부열람 권한으로 걸러진 스트림이라 추가 노출 없음.
        // od = 원래 계획일(이월 전). d 와 다르면 「이월」 — 같은 규칙의 서로 다른 달 미지급분이 오늘로 몰린 것이라
        // 툴팁에서 똑같아 보이던 문제(2026-08-14 운영 보고)를 od 표시로 구분한다.
        const od = t.status === 'actual' ? String(t.txn_date).slice(0, 10) : String(t.plan_date || t.txn_date).slice(0, 10);
        cell.txs.push({ id: Number(t.id), d: date, od, st: t.status === 'actual' ? 'a' : 'p', dir: t.direction, amt: r2(amt),
          pj: t.projected ? 1 : 0, src: srcOf(t),
          rid: t.recurring_rule_id != null ? Number(t.recurring_rule_id) : null, rn: t.rule_name || null,
          memo: String(t.memo == null ? '' : t.memo).trim().slice(0, 240), acct: t.account_name || null });
      }
      for (const k of Object.keys(breakdown)) {
        breakdown[k] = Object.values(breakdown[k])
          .map((c) => {
            // 날짜순 → 같은 날짜는 금액 큰 순. 셀당 40건 컷(payload 보호) — 잘린 건수는 txs_more로 전달.
            c.txs.sort((a, b) => (a.d < b.d ? -1 : a.d > b.d ? 1 : Math.abs(b.amt) - Math.abs(a.amt)));
            if (c.txs.length > 40) { c.txs_more = c.txs.length - 40; c.txs = c.txs.slice(0, 40); }
            return { ...c, net: r2(c.in + c.plan_in - c.out - c.plan_out) };
          })
          .sort((a, b) => Math.abs(b.net) - Math.abs(a.net));
      }
    }
    // 실적 기준 누적잔고: 토글과 무관하게 실제 거래만 누적(= 실제 현금잔고). 표시 구간별로 정렬해 산출.
    // 잔액 보완분(hidden)도 포함해 재무/계좌 잔액 합과 일치시킨다.
    const actualNetByPeriod = new Map();
    for (const t of [...mappedTx, ...mappedHidden]) {
      if (t.status !== 'actual') continue;
      const key = bucketKey(t.txn_date, granularity);
      actualNetByPeriod.set(key, (actualNetByPeriod.get(key) || 0) + (t.direction === 'in' ? 1 : -1) * t.amount_mxn);
    }
    // 계획 포함 누적(cumulative) 보정: aggregateCashflow는 보이는 거래만 누적하므로,
    // 보완분의 순액을 기간 순서대로 더해 실제 잔고 궤적으로 맞춘다.
    const hiddenNetByPeriod = new Map();
    for (const t of mappedHidden) {
      if (!includePlan && t.status !== 'actual') continue;
      const date = t.status === 'actual' ? t.txn_date : (t.plan_date || t.txn_date);
      const key = bucketKey(date, granularity);
      hiddenNetByPeriod.set(key, (hiddenNetByPeriod.get(key) || 0) + (t.direction === 'in' ? 1 : -1) * t.amount_mxn);
    }
    const allKeys = [...new Set([...rows.map((r) => r.period), ...actualNetByPeriod.keys(), ...hiddenNetByPeriod.keys()])].sort();
    let runA = opening; let runH = 0;
    const cumActualByPeriod = {}; const cumHiddenByPeriod = {};
    for (const k of allKeys) {
      runA += (actualNetByPeriod.get(k) || 0); cumActualByPeriod[k] = r2(runA);
      runH += (hiddenNetByPeriod.get(k) || 0); cumHiddenByPeriod[k] = runH;
    }
    for (const r of rows) {
      r.cumulative_actual = cumActualByPeriod[r.period];
      r.cumulative = r2(r.cumulative + (cumHiddenByPeriod[r.period] || 0));
    }
    return { granularity, includePlan, opening_balance: r2(opening), rows, accounts_filter: selAccIds,
      ...(breakdown ? { breakdown } : {}), ...(planItems ? { plan_items: planItems } : {}) };
  });

  // 계획 대비 실적(수입/지출 분리): query granularity, filter=all|recurring|other
  app.get('/api/plan-vs-actual', { preHandler: [authGuard, requirePage('transactions')] }, async (req) => {
    const granularity = req.query.granularity === 'week' ? 'week' : 'month';
    const filter = ['all', 'recurring', 'other'].includes(req.query.filter) ? req.query.filter : 'all';
    const txns = await loadCashTxns(req.ctx.perm);
    const res = planVsActual(txns.map((t) => ({
      direction: t.direction, status: t.status, amount_mxn: Number(t.amount_mxn) || 0,
      txn_date: String(t.txn_date).slice(0, 10), plan_date: t.plan_date ? String(t.plan_date).slice(0, 10) : null,
      plan_amount_mxn: t.plan_amount_mxn != null ? Number(t.plan_amount_mxn) : null, recurring_rule_id: t.recurring_rule_id,
    })), { granularity, filter });
    return { granularity, filter, ...res };
  });

  // 연체: 현재 진행 중 연체 + 과거 늦은 입금 이력
  app.get('/api/overdue', { preHandler: [authGuard, requirePage('transactions')] }, async () => {
    const today = new Date().toISOString().slice(0, 10);
    const invoices = (await query(
      `SELECT si.id, si.customer_id, c.code AS customer_code, c.name AS customer_name,
              to_char(si.due_date,'YYYY-MM-DD') AS due_date, to_char(si.inv_date,'YYYY-MM-DD') AS inv_date, si.sat_no,
              si.total_mxn AS total, COALESCE(SUM(spa.amount),0) AS paid
         FROM sales_invoices si
         JOIN customers c ON c.id=si.customer_id
         LEFT JOIN sales_payment_allocations spa ON spa.invoice_id=si.id
        WHERE si.status='posted' AND si.deleted_at IS NULL
        GROUP BY si.id, c.code, c.name`)).rows;
    const current = computeOverdue(invoices.map((i) => ({
      id: i.id, customer_id: i.customer_id, customer_code: i.customer_code, customer_name: i.customer_name,
      due_date: i.due_date, sat_no: i.sat_no, total: Number(i.total), paid: Number(i.paid),
    })), today);
    const pays = (await query(
      `SELECT spa.invoice_id, sp.customer_id, c.code AS customer_code, c.name AS customer_name,
              to_char(si.due_date,'YYYY-MM-DD') AS due_date, to_char(sp.pay_date,'YYYY-MM-DD') AS pay_date, spa.amount, si.sat_no
         FROM sales_payment_allocations spa
         JOIN sales_payments sp ON sp.id=spa.payment_id
         JOIN sales_invoices si ON si.id=spa.invoice_id
         JOIN customers c ON c.id=sp.customer_id`)).rows;
    const lateHist = latePaymentHistory(pays.map((p) => ({
      invoice_id: p.invoice_id, customer_id: p.customer_id, customer_code: p.customer_code, customer_name: p.customer_name,
      due_date: p.due_date, pay_date: p.pay_date, amount: Number(p.amount), sat_no: p.sat_no,
    })));
    // 고객별 연체 요약
    const byCustomer = {};
    for (const o of current) {
      const k = o.customer_id;
      if (!byCustomer[k]) byCustomer[k] = { customer_id: k, customer_code: o.customer_code, customer_name: o.customer_name, overdue_amount: 0, count: 0, max_days: 0 };
      byCustomer[k].overdue_amount = r2(byCustomer[k].overdue_amount + o.outstanding);
      byCustomer[k].count += 1;
      byCustomer[k].max_days = Math.max(byCustomer[k].max_days, o.overdue_days);
    }
    const totalOverdue = r2(current.reduce((s, o) => s + o.outstanding, 0));
    return { today, total_overdue: totalOverdue, count: current.length,
      current, by_customer: Object.values(byCustomer).sort((a, b) => b.max_days - a.max_days), late_history: lateHist };
  });

  // 월별 상세: 일자별 집계(달력용) + 실적/예정 섹션
  // query: month=YYYY-MM
  app.get('/api/cashflow/month', { preHandler: [authGuard, requirePage('transactions')] }, async (req) => {
    const month = /^\d{4}-\d{2}$/.test(req.query.month) ? req.query.month : new Date().toISOString().slice(0, 7);
    const today = new Date().toISOString().slice(0, 10);
    const txns = await loadCashTxns(req.ctx.perm);
    // 2026-11-03 이번 달 조회일 때만 지난달 미처리 고정비 제외(과거 달 조회는 이력 그대로)
    if (month === today.slice(0, 7)) await dropSupersededRecurring(txns, month);
    const mapped = txns.map((t) => ({
      id: t.id, direction: t.direction, status: t.status,
      txn_date: String(t.txn_date).slice(0, 10), amount_mxn: Number(t.amount_mxn) || 0,
      plan_date: t.plan_date ? String(t.plan_date).slice(0, 10) : null,
      plan_amount_mxn: t.plan_amount_mxn != null ? Number(t.plan_amount_mxn) : null,
      currency: t.currency, amount: Number(t.amount), category_code: t.category_code, category_name: t.category_name,
      memo: t.memo, sales_invoice_id: t.sales_invoice_id, recurring_rule_id: t.recurring_rule_id,
      account_id: t.account_id, account_name: t.account_name,
    }));
    // AR(수금예정): 전사 미수 인보이스(만기 due_date 기준) — 권한 계좌와 무관(재무 열람자는 전 팀 고객의 수금계획을 봄).
    const invRows = (await query(
      `SELECT si.id, c.name AS customer_name, si.sat_no,
              to_char(si.due_date,'YYYY-MM-DD') AS due_date,
              si.total_mxn AS total,
              COALESCE(SUM(spa.amount),0) AS collected,
              (si.total_mxn - COALESCE(SUM(spa.amount),0)) AS outstanding
         FROM sales_invoices si
         JOIN customers c ON c.id=si.customer_id
         LEFT JOIN sales_payment_allocations spa ON spa.invoice_id=si.id
        WHERE si.status='posted' AND si.deleted_at IS NULL
          AND (to_char(si.due_date,'YYYY-MM')=$1 OR ($1=$2 AND si.due_date < CURRENT_DATE))
        GROUP BY si.id, c.name`, [month, new Date().toISOString().slice(0, 7)])).rows
      .map((r) => ({ ...r, outstanding: Number(r.outstanding), total: Number(r.total), collected: Number(r.collected) }));
    // AP(지급예정): 권한 계좌의 예정(plan)·지출(out) 거래(plan_date 기준).
    const planOut = mapped.filter((t) => t.status === 'plan' && t.direction === 'out');
    // 수동 예정 수입(인보이스 미연결): AR 쪽에 합류시켜 달력·예상잔고에 반영 (인보이스 AR과 이중계상 없음)
    const planIn = mapped.filter((t) => t.status === 'plan' && t.direction === 'in' && !t.sales_invoice_id);
    // 실적화된(지급완료) 예정지출: 계획이 있었고 실제로 전환된 지출 — AP 자리에 회색+배지로 표시(잔고엔 실적으로만 반영, sum 미포함).
    const realizedOut = mapped.filter((t) => t.status === 'actual' && t.direction === 'out' && t.plan_amount_mxn != null);
    const { ar: arByDay, ap: apByDay, carry } = calendarArApByDay(invRows, planOut, month, realizedOut, planIn, today);
    // 일자별 집계 + 누적잔고(기초잔고부터 그 달 시작 직전까지 누적 후 일자별)
    const opening = await openingBalanceMxn(req.ctx.perm);
    // 잔액 보완분(항목 미노출): '잔액만'·세부차단 계좌 거래 + 비공개 고정비 거래 — 잔고 계산에만 합산.
    const hidden = (await loadHiddenBalanceTxns(req.ctx.perm)).map((t) => ({
      direction: t.direction, status: t.status, amount_mxn: Number(t.amount_mxn) || 0,
      txn_date: String(t.txn_date).slice(0, 10), plan_date: t.plan_date ? String(t.plan_date).slice(0, 10) : null,
    }));
    // 그 달 1일 직전까지의 모든 실적 순액 합 = 기초 + 과거 실적 (보완분 포함)
    const monthStart = month + '-01';
    let runBefore = opening;
    for (const t of [...mapped, ...hidden]) {
      if (t.status !== 'actual') continue;
      if (t.txn_date < monthStart) runBefore += (t.direction === 'in' ? 1 : -1) * t.amount_mxn;
    }
    // 예상 월초(2026-07-08): '미래 달' 조회 시 예상잔고는 전월 '예상' 말잔고에서 출발해야 달이 이어진다.
    // = runBefore(실적) + monthStart 이전 만기 미수 인보이스 잔액 + monthStart 이전 미실현 예정 순액(수동AR·AP·보완분).
    // 이번 달 조회는 종전 그대로(달 안 carry가 처리) / 과거 달 조회도 그대로(이력 보존). 연 경계 로직 없음 — 12월→1월 자동 연속.
    let runBeforeProj = runBefore;
    if (monthStart > today) {
      const prevAr = Number((await query(
        `SELECT COALESCE(SUM(si.total_mxn - COALESCE(p.paid,0)),0) AS a
           FROM sales_invoices si
           LEFT JOIN (SELECT invoice_id, SUM(amount) AS paid FROM sales_payment_allocations GROUP BY invoice_id) p
                  ON p.invoice_id = si.id
          WHERE si.status='posted' AND si.deleted_at IS NULL
            AND si.due_date < $1
            AND (si.total_mxn - COALESCE(p.paid,0)) > 0`, [monthStart])).rows[0]?.a) || 0;
      runBeforeProj = r2(runBefore + prevAr + planNetBefore(planIn, planOut, hidden, monthStart));
    }
    // 보완분의 일자별 순액: 실적(잔고용) / 예정(예상잔고용, apByDay에 없으므로 이중계상 없음)
    const hiddenActualByDay = {}; const hiddenPlanByDay = {};
    for (const t of hidden) {
      const sign = t.direction === 'in' ? 1 : -1;
      if (t.status === 'actual') {
        if (String(t.txn_date).slice(0, 7) === month) hiddenActualByDay[t.txn_date] = (hiddenActualByDay[t.txn_date] || 0) + sign * t.amount_mxn;
      } else {
        let pd = t.plan_date || t.txn_date;
        // 이월 규칙: 오늘이 속한 달 조회 시, 과거 미실현 보완분(예정)도 오늘로 귀속(예상잔고 정확성)
        if (String(today).slice(0, 7) === month && pd < today) pd = today;
        if (String(pd).slice(0, 7) === month) hiddenPlanByDay[pd] = (hiddenPlanByDay[pd] || 0) + sign * t.amount_mxn;
      }
    }
    // 그 달 일자별
    const [yy, mm] = month.split('-').map(Number);
    const daysIn = new Date(Date.UTC(yy, mm, 0)).getUTCDate();
    const byDay = {};
    for (let d = 1; d <= daysIn; d++) byDay[`${month}-${String(d).padStart(2, '0')}`] = { in: 0, out: 0, items: [] };
    for (const t of mapped) {
      const date = t.status === 'actual' ? t.txn_date : (t.plan_date || t.txn_date);
      if (String(date).slice(0, 7) !== month) continue;
      const cell = byDay[String(date).slice(0, 10)];
      if (!cell) continue;
      if (t.direction === 'in') cell.in += t.amount_mxn; else cell.out += t.amount_mxn;
      cell.items.push(t);
    }
    // 누적잔고 2종:
    //  balance      = 실적만 누적 (오늘 기준 실제 실행분만) — '실제' 모드
    //  balance_proj = 실적 + 그날 AR(수금예정) - AP(지급예정) 누적 (예상잔고) — '예정' 모드
    // 둘 다 그 달 시작 직전 실적잔고(runBefore)에서 출발.
    // 이월 규칙(2026-07-05): 오늘보다 과거인 미실현 AR/AP(과거 달 포함)는 원래 날짜가 아니라 '오늘' 발생으로
    // 취급해 carry 버킷에 합산 — 날짜 데이터는 불변, 예상잔고·표시만 이동. 과거 달 조회 시엔 원래 자리.
    // 잔액 보완분(hidden)은 두 잔고 모두에 합산 — 항목(items/ap_items)에는 나타나지 않는다.
    let cumActual = runBefore;
    let cumProj = runBeforeProj;
    const days = Object.keys(byDay).sort().map((ds) => {
      const c = byDay[ds];
      const actualNet = c.items.filter((x) => x.status === 'actual').reduce((s, x) => s + (x.direction === 'in' ? 1 : -1) * x.amount_mxn, 0)
        + (hiddenActualByDay[ds] || 0);
      cumActual += actualNet;
      const arc = arByDay[ds] || { sum: 0, items: [] };
      const apc = apByDay[ds] || { sum: 0, items: [] };
      cumProj += actualNet + arc.sum - apc.sum + (hiddenPlanByDay[ds] || 0)
        + (carry && ds === carry.date ? carry.net : 0);
      return { date: ds, in: r2(c.in), out: r2(c.out), net: r2(c.in - c.out), cumulative: r2(cumActual), items: c.items,
        ar: r2(arc.sum), ap: r2(apc.sum), ar_items: arc.items, ap_items: apc.items,
        balance: r2(cumActual), balance_proj: r2(cumProj) };
    });
    // ===== 계좌별 일자 잔고 부족 경보 (2026-07-09 도입, 2026-08-04 복원) =====
    // 예상 잔고 = 그 계좌 개설잔액 + 그 계좌 실적 순액 + 그 계좌 수동 예정수입 − 그 계좌 예정지출(AP).
    //   인보이스 AR(수금예정)은 계좌 귀속이 없으므로 제외 → "약속된 지출만으로 언제 바닥나는가"의 선제 경보.
    // 대상 계좌: 세부내역 열람 가능 계좌(loadCashTxns와 동일 스코프 → 잔고가 표시 항목과 일치). USD는 MXN 환산.
    // 판정: 잔고 ≤ 0 → 'neg'(빨강) / 0 < 잔고 ≤ ACCT_ALERT_LOW → 'low'(파랑). 위험 우선(0은 neg).
    // days[]에 acct_alerts(예상 기준)·acct_alerts_real(실적 기준) 둘 다 부착 → 프런트가 [실적/예상] 토글 따라 사용.
    const ACCT_ALERT_LOW = 10000;
    {
      const detailAllow = allowedDetailAccountIds(req.ctx.perm);   // null = 전체(디렉터)
      const blockSet = new Set((blockedDetailAccountIds(req.ctx.perm) || []).map(Number));
      let acctRows = [];
      if (!(detailAllow !== null && detailAllow.length === 0)) {
        const aargs = []; let acond = 'deleted_at IS NULL AND disabled IS NOT TRUE';   // 안씀(disabled) 계좌는 경보 제외
        if (detailAllow !== null) { aargs.push(detailAllow); acond += ` AND id = ANY($${aargs.length})`; }
        acctRows = (await query(`SELECT id, name, currency, open_balance FROM accounts WHERE ${acond}`, aargs)).rows
          .filter((a) => !blockSet.has(Number(a.id)));
      }
      const usdRate = (await getUsdMxnRate()).rate;
      const acctMeta = new Map(); // id -> { name, openMxn }
      for (const a of acctRows) acctMeta.set(Number(a.id), { name: a.name, openMxn: Number(a.open_balance) * (a.currency === 'USD' ? usdRate : 1) });

      // 계좌별 '월초 직전' 실적 순액(= 실적 기준 시작잔고)
      const actualBefore = new Map();
      for (const [id, m] of acctMeta) actualBefore.set(id, m.openMxn);
      for (const t of mapped) {
        if (t.status !== 'actual' || t.account_id == null) continue;
        const id = Number(t.account_id); if (!acctMeta.has(id)) continue;
        if (t.txn_date < monthStart) actualBefore.set(id, actualBefore.get(id) + (t.direction === 'in' ? 1 : -1) * t.amount_mxn);
      }
      // 예상 기준 시작잔고: 미래 달 조회 시 월초 이전 '미실현 예정'(AP·수동수입, AR 제외)도 반영 → 달 연속.
      const projBefore = new Map(actualBefore);
      if (monthStart > today) {
        for (const t of planOut) { if (t.account_id == null) continue; const id = Number(t.account_id); if (!acctMeta.has(id)) continue; const d = String(t.plan_date || t.txn_date).slice(0, 10); if (d < monthStart) projBefore.set(id, projBefore.get(id) - t.amount_mxn); }
        for (const t of planIn)  { if (t.account_id == null) continue; const id = Number(t.account_id); if (!acctMeta.has(id)) continue; const d = String(t.plan_date || t.txn_date).slice(0, 10); if (d < monthStart) projBefore.set(id, projBefore.get(id) + t.amount_mxn); }
      }
      // 계좌별 '그 달' 일자 순액: 실적(양 모드 공통)·예정(예상 모드만, 이월 규칙 동일)
      const aActualDay = {}; const aPlanDay = {};
      const bump = (bag, day, id, v) => { (bag[day] || (bag[day] = new Map())).set(id, ((bag[day].get(id)) || 0) + v); };
      for (const t of mapped) {
        if (t.status !== 'actual' || t.account_id == null) continue;
        const id = Number(t.account_id); if (!acctMeta.has(id)) continue;
        if (String(t.txn_date).slice(0, 7) !== month) continue;
        bump(aActualDay, t.txn_date, id, (t.direction === 'in' ? 1 : -1) * t.amount_mxn);
      }
      const carryDay = (String(today).slice(0, 7) === month) ? today : null; // 오늘 달이면 과거 미실현 예정은 오늘로 이월(예상 정확도)
      for (const t of planOut) {
        if (t.account_id == null) continue; const id = Number(t.account_id); if (!acctMeta.has(id)) continue;
        let d = String(t.plan_date || t.txn_date).slice(0, 10); if (carryDay && d < today) d = carryDay;
        if (String(d).slice(0, 7) !== month) continue;
        bump(aPlanDay, d, id, -t.amount_mxn);
      }
      for (const t of planIn) {
        if (t.account_id == null) continue; const id = Number(t.account_id); if (!acctMeta.has(id)) continue;
        let d = String(t.plan_date || t.txn_date).slice(0, 10); if (carryDay && d < today) d = carryDay;
        if (String(d).slice(0, 7) !== month) continue;
        bump(aPlanDay, d, id, t.amount_mxn);
      }
      // 일자별 누적 → 경보(정렬: 잔고 낮은 순)
      const runReal = new Map(actualBefore);
      const runProj = new Map(projBefore);
      const alertsOf = (runMap) => {
        const out = [];
        for (const [id, bal] of runMap) {
          const b = r2(bal); const meta = acctMeta.get(id); if (!meta) continue;
          if (b <= 0) out.push({ account_id: id, name: meta.name, balance: b, level: 'neg' });
          else if (b <= ACCT_ALERT_LOW) out.push({ account_id: id, name: meta.name, balance: b, level: 'low' });
        }
        return out.sort((a, b) => a.balance - b.balance);
      };
      for (const dobj of days) {
        const ds = dobj.date;
        const av = aActualDay[ds]; if (av) for (const [id, v] of av) { runReal.set(id, (runReal.get(id) || 0) + v); runProj.set(id, (runProj.get(id) || 0) + v); }
        const pv = aPlanDay[ds]; if (pv) for (const [id, v] of pv) { runProj.set(id, (runProj.get(id) || 0) + v); }
        dobj.acct_alerts = alertsOf(runProj);
        dobj.acct_alerts_real = alertsOf(runReal);
      }
    }
    const breakdown = monthBreakdown(mapped, month, today);
    // ===== 계정별 월 예산 예측 (forecast=1일 때만 — 월간달력 전용. 주간달력 호출은 비용 절약을 위해 미계산) =====
    // 근거: ① 등록된 예정(plan) 거래(권한 필터 = mapped) ② 아직 [생성]하지 않은 고정비 회차 자동전개
    //       ③ 미수 인보이스(invRows — 그 달 만기 + 이번 달 조회 시 지난 만기 이월). 집계는 순수 함수.
    let forecast = null;
    if (String(req.query.forecast || '') === '1') {
      // proj=0 → 자동전개(미생성 고정비 전개) 제외 — 등록된 예정만 집계 (프런트 토글)
      const projections = String(req.query.proj || '1') !== '0' ? await recurringProjections(req.ctx.perm, [month]) : [];
      forecast = monthForecastByCategory(mapped, projections, invRows, month, today);
    }
    return { month, today, opening_before_month: r2(runBefore), opening_before_month_proj: r2(runBeforeProj), days, carry: carry || null, forecast, acct_alert_low_threshold: ACCT_ALERT_LOW, ...breakdown };
  });

  // ===== 은행계좌별 필요자금 (이번 달 잔여 + 익월) =====
  // "각 은행계좌별로 익월까지 자금이 얼마나 필요한가/남는가" — 오늘 기준 고정(달력 월 이동과 무관).
  // 지출 반영 후 = 현재 잔고(MXN 환산, /api/accounts와 동일 산식) − 이번 달 남은 지출(경과 이월 포함)
  //               − 익월 지출 예정(등록 예정 + 미생성 고정비 자동전개). 음수면 그만큼 이체/충전 필요.
  // 수입은 참고(불확실): 계좌지정 예정수입만 표에, AR(입금계좌 미정)은 별도 참고 합계.
  app.get('/api/cashflow/funding', { preHandler: [authGuard, requirePage('transactions')] }, async (req) => {
    const today = new Date().toISOString().slice(0, 10);
    const thisMonth = today.slice(0, 7);
    const [ty, tmm] = thisMonth.split('-').map(Number);
    const ymAt = (n) => new Date(Date.UTC(ty, tmm - 1 + n, 1)).toISOString().slice(0, 7);   // thisMonth 기준 +n개월
    const nextMonth = ymAt(1);
    // months=2026-09,2026-11 (선택, 2026-08-06): 보고 싶은 미래 월들 — 지평 = 최대 선택 월.
    // 누적 정확성을 위해 익월~지평까지 '연속' 월 리스트로 계산(건너뛴 월의 지출도 잔액에는 반영). 최대 12개월 앞.
    // 미지정 시 [익월]만 — 기존 동작·응답과 100% 동일(하위호환).
    let monthsList = [nextMonth];
    if (req.query.months != null && String(req.query.months).trim() !== '') {
      const sel = String(req.query.months).split(',').map((s) => s.trim()).filter((s) => /^\d{4}-\d{2}$/.test(s) && s > thisMonth);
      if (sel.length) {
        const maxSel = sel.sort()[sel.length - 1];
        monthsList = [];
        for (let n = 1; n <= 12; n++) { const m = ymAt(n); monthsList.push(m); if (m >= maxSel) break; }
      }
    }
    const horizonMonth = monthsList[monthsList.length - 1];
    const [hy, hmm] = horizonMonth.split('-').map(Number);
    const horizonEnd = `${horizonMonth}-${String(new Date(Date.UTC(hy, hmm, 0)).getUTCDate()).padStart(2, '0')}`;
    const usd = (await getUsdMxnRate()).rate;
    // 계좌 + MXN 환산 잔액 — 잔액 열람 가능 계좌(viewIds), 비활성 제외. 산식은 /api/accounts와 동일.
    const allowAcc = allowedAccountIds(req.ctx.perm);
    const args = []; let acccond = '';
    if (allowAcc !== null) {
      if (allowAcc.length === 0) return { rows: [], unassigned: null, total: null, today, this_month: thisMonth, next_month: nextMonth, fx_rate: usd, ar_reference: { n: 0, total: 0 } };
      args.push(allowAcc); acccond = ` AND a.id = ANY($${args.length})`;
    }
    const accRows = (await query(
      `SELECT a.id, a.name, a.currency, a.open_balance,
              COALESCE((SELECT SUM(CASE WHEN t.direction='in' THEN t.amount_mxn ELSE -t.amount_mxn END)
                 FROM transactions t WHERE t.account_id=a.id AND t.status='actual' AND t.approved=true AND t.deleted_at IS NULL),0) AS mxn_txn_sum
         FROM accounts a WHERE a.deleted_at IS NULL AND a.disabled IS NOT TRUE${acccond} ORDER BY a.id`, args)).rows;
    const accounts = accRows.map((a) => ({
      id: a.id, name: a.name, currency: a.currency,
      can_detail: canViewDetail(req.ctx.perm, a.id),
      balance_mxn: r2(Number(a.open_balance) * (a.currency === 'USD' ? usd : 1) + Number(a.mxn_txn_sum)),
    }));
    const txns = await loadCashTxns(req.ctx.perm);
    await dropSupersededRecurring(txns, thisMonth);   // 2026-11-03 지난달 미처리 고정비 제외
    // (2026-08-06) 입금예정 반영: AR(인보이스 수금예정)을 미수잔액 기준으로 보정해 포함하고,
    // 계좌미지정 '수입' 예정(AR 포함)은 수금 기본계좌(ar_default, 현재 BBVA)로 귀속한다.
    // 계좌미지정 '지출' 예정은 종전대로 「(계좌 미지정 예정)」 행 유지.
    // 수입 반영 여부/그룹(매출입금·차입금·기타) 선택은 프런트 칩에서 — 백엔드는 그룹별 금액(in_g)만 내려준다.
    await adjustArPlansToOutstanding(txns);
    {
      const arAcc = (await query(`SELECT id, name FROM accounts WHERE ar_default=true AND deleted_at IS NULL LIMIT 1`)).rows[0];
      if (arAcc) for (const t of txns) {
        if (t.status === 'plan' && t.direction === 'in' && t.account_id == null) { t.account_id = Number(arAcc.id); t.account_name = arAcc.name; }
      }
    }
    // proj=0 → 자동전개(미생성 고정비 전개) 제외 — 등록된 예정만 집계 (프런트 토글)
    const projections = String(req.query.proj || '1') !== '0' ? await recurringProjections(req.ctx.perm, [thisMonth, ...monthsList]) : [];
    const funding = accountFundingPlan(accounts, txns, projections, thisMonth, monthsList, today);
    // 참고: AR(미수 인보이스, 입금계좌 미정) — 지평 말까지 만기(경과 포함) 잔액 합
    const arRef = (await query(
      `SELECT COUNT(*) AS n, COALESCE(SUM(si.total_mxn - COALESCE(p.paid,0)),0) AS total
         FROM sales_invoices si
         LEFT JOIN (SELECT invoice_id, SUM(amount) AS paid FROM sales_payment_allocations GROUP BY invoice_id) p ON p.invoice_id = si.id
        WHERE si.status='posted' AND si.deleted_at IS NULL AND si.due_date <= $1
          AND (si.total_mxn - COALESCE(p.paid,0)) > 0`, [horizonEnd])).rows[0];
    return { ...funding, today, fx_rate: usd, ar_reference: { n: Number(arRef.n), total: r2(Number(arRef.total)) } };
  });

  // ===== 월 자금 리포트 (디렉터 전용) =====
  // 잔액(기초·기말)은 실제 장부(제외 무관, 보완분 포함). 분석치(요약 증감·계획대비·MoM·Top)는
  // report_excluded=true 인 실적 지출을 제외한다. 지출 중심(수입은 요약 총액만).
  app.get('/api/monthly-report', { preHandler: [authGuard, requireDirector] }, async (req) => {
    const month = /^\d{4}-\d{2}$/.test(req.query.month || '') ? req.query.month : new Date().toISOString().slice(0, 7);
    const ymAdd = (ym, n) => { const [y, m] = ym.split('-').map(Number); const d = new Date(Date.UTC(y, m - 1 + n, 1)); return d.toISOString().slice(0, 7); };
    const prevMonth = ymAdd(month, -1);
    const moms = [];                                 // 오래된 → 최신 6개월
    for (let i = 5; i >= 0; i--) moms.push(ymAdd(month, -i));
    const momStart = moms[0] + '-01';
    const monthStart = month + '-01';
    const nextStart = ymAdd(month, 1) + '-01';

    // 디렉터 전용 전체 스트림: loadCashTxns의 세부차단(현금·불공제) 제외 정책은 공유 화면(현금흐름)용.
    // 월 리포트는 디렉터만 보므로 전 계좌·비공개 포함 전체를 직접 조회 — 지출 요약에 현금 계좌가 빠지던 문제 수정.
    // (전체 스트림이므로 잔액 보완분(hidden) 별도 합산 불필요 — 이중계상 방지 차원에서 제거)
    const txns = (await query(
      `SELECT t.id, t.direction, t.status, to_char(t.txn_date,'YYYY-MM-DD') AS txn_date,
              to_char(t.plan_date,'YYYY-MM-DD') AS plan_date, t.amount, t.currency, t.fx_rate, t.amount_mxn,
              (t.plan_amount * (CASE WHEN t.currency='USD' THEN t.fx_rate ELSE 1 END)) AS plan_amount_mxn,
              t.category_code, cat.name AS category_name, t.memo, t.recurring_rule_id, t.report_excluded
         FROM transactions t
         LEFT JOIN categories cat ON cat.code=t.category_code
        WHERE t.deleted_at IS NULL`)).rows;
    const hidden = [];                               // 전체 스트림 사용 — 보완분 없음
    const opening0 = await openingBalanceMxn(req.ctx.perm);

    const mxn = (t) => Number(t.amount_mxn) || 0;
    const pMxn = (t) => t.plan_amount_mxn != null ? Number(t.plan_amount_mxn) : 0;
    const ymOf = (d) => String(d).slice(0, 7);
    const planDate = (t) => String(t.plan_date || t.txn_date).slice(0, 10);
    const catKey = (t) => t.category_code || '';
    const catName = (t) => t.category_name || t.category_code || '(계정없음)';
    const excl = (t) => t.report_excluded === true;

    // --- 잔액(실제): 기초 = 개설잔액 + 월시작 전 실적 순액(보완분 포함), 기말 = 기초 + 당월 실적 순액 ---
    let opening = opening0, monthNetReal = 0;
    for (const t of txns) {
      if (t.status !== 'actual') continue;
      const d = String(t.txn_date).slice(0, 10);
      const sgn = t.direction === 'in' ? 1 : -1;
      if (d < monthStart) opening += sgn * mxn(t);
      else if (d < nextStart) monthNetReal += sgn * mxn(t);
    }
    for (const t of hidden) {
      if (t.status !== 'actual') continue;
      const d = String(t.txn_date).slice(0, 10);
      const sgn = t.direction === 'in' ? 1 : -1;
      const v = Number(t.amount_mxn) || 0;
      if (d < monthStart) opening += sgn * v;
      else if (d < nextStart) monthNetReal += sgn * v;
    }
    const closing = opening + monthNetReal;

    // --- 분석용 월 수입/지출(제외 반영) — 당월·전월 ---
    const sums = { in_month: 0, out_month: 0, in_prev: 0, out_prev: 0 };
    for (const t of txns) {
      if (t.status !== 'actual' || excl(t)) continue;
      const ym = ymOf(t.txn_date);
      if (ym === month) { t.direction === 'in' ? sums.in_month += mxn(t) : sums.out_month += mxn(t); }
      else if (ym === prevMonth) { t.direction === 'in' ? sums.in_prev += mxn(t) : sums.out_prev += mxn(t); }
    }

    // --- ② 계획 vs 실적 (지출, 계정과목별) + 전월비 ---
    const pvaMap = new Map();
    const pvaRow = (t) => {
      const k = catKey(t);
      if (!pvaMap.has(k)) pvaMap.set(k, { code: k, name: catName(t), plan: 0, actual: 0, prev_actual: 0, recurring: false, items: [] });
      return pvaMap.get(k);
    };
    for (const t of txns) {
      if (t.direction !== 'out') continue;
      const pd = planDate(t), pym = pd.slice(0, 7);
      const isPlanSide = pMxn(t) > 0 || t.status === 'plan';
      if (isPlanSide && pym === month) {                     // 당월 계획(예정 + 실적화된 계획분)
        const row = pvaRow(t);
        row.plan = r2(row.plan + (pMxn(t) || (t.status === 'plan' ? mxn(t) : 0)));
        if (t.recurring_rule_id) row.recurring = true;
      }
      if (t.status === 'actual') {
        const ym = ymOf(t.txn_date);
        if (ym === month && !excl(t)) { const row = pvaRow(t); row.actual = r2(row.actual + mxn(t)); }
        if (ym === prevMonth && !excl(t)) { const row = pvaRow(t); row.prev_actual = r2(row.prev_actual + mxn(t)); }
      }
      // 드릴다운 항목: 당월에 걸린 지출(계획일 또는 실행일 기준) 전부 — 제외건 포함(복원용)
      const touch = (t.status === 'actual' ? ymOf(t.txn_date) : pym) === month;
      if (touch) {
        pvaRow(t).items.push({ id: t.id, date: t.status === 'actual' ? String(t.txn_date).slice(0, 10) : pd,
          status: t.status, memo: t.memo || '', amount_mxn: r2(t.status === 'actual' ? mxn(t) : (pMxn(t) || mxn(t))),
          recurring: !!t.recurring_rule_id, excluded: excl(t) });
      }
    }
    const memoOf = (m) => String(m || '').replace(/^\[고정비\]\s*/, '').replace(/^\[마케팅\]\s*/, '').trim();
    const pvaRows = [...pvaMap.values()].filter((r) => r.plan !== 0 || r.actual !== 0 || r.prev_actual !== 0 || r.items.length)
      .map((r) => ({ ...r,
        memos: [...new Set(r.items.map((x) => memoOf(x.memo)).filter(Boolean))], // 행 요약용 — 자르지 않음
        plan: r2(r.plan), actual: r2(r.actual), diff: r2(r.actual - r.plan),
        rate: r.plan > 0 ? Math.round((r.actual / r.plan) * 100) : null,
        mom_pct: r.prev_actual > 0 ? Math.round(((r.actual - r.prev_actual) / r.prev_actual) * 1000) / 10 : (r.actual > 0 ? null : 0),
        items: r.items.sort((a, b) => b.amount_mxn - a.amount_mxn) }))
      .sort((a, b) => b.plan - a.plan || b.actual - a.actual);
    const pvaTotal = { plan: r2(pvaRows.reduce((s, r) => s + r.plan, 0)), actual: r2(pvaRows.reduce((s, r) => s + r.actual, 0)) };
    pvaTotal.diff = r2(pvaTotal.actual - pvaTotal.plan);
    pvaTotal.rate = pvaTotal.plan > 0 ? Math.round((pvaTotal.actual / pvaTotal.plan) * 100) : null;

    // --- ③ 월간 지출 비교(최근 6개월, 실적·제외 반영) + 셀 드릴다운 ---
    const momMap = new Map(); const momItems = {};
    for (const t of txns) {
      if (t.direction !== 'out' || t.status !== 'actual') continue;
      const d = String(t.txn_date).slice(0, 10);
      if (d < momStart || d >= nextStart) continue;
      const ym = ymOf(d), k = catKey(t);
      if (!momMap.has(k)) momMap.set(k, { code: k, name: catName(t), vals: Object.fromEntries(moms.map((m) => [m, 0])), total: 0 });
      const row = momMap.get(k);
      if (!excl(t)) { row.vals[ym] = r2(row.vals[ym] + mxn(t)); row.total = r2(row.total + mxn(t)); }
      const ck = ym + '|' + k;
      (momItems[ck] = momItems[ck] || []).push({ id: t.id, date: d, memo: t.memo || '', amount_mxn: r2(mxn(t)), recurring: !!t.recurring_rule_id, excluded: excl(t) });
    }
    const momRows = [...momMap.values()].filter((r) => r.total > 0 || Object.values(r.vals).some((v) => v > 0))
      .sort((a, b) => b.total - a.total);
    Object.values(momItems).forEach((arr) => arr.sort((a, b) => b.amount_mxn - a.amount_mxn));
    const momTotals = moms.map((m) => r2(momRows.reduce((s, r) => s + (r.vals[m] || 0), 0)));

    // --- ④ Top 지출(당월 실적, 제외 반영) ---
    const top = txns.filter((t) => t.direction === 'out' && t.status === 'actual' && !excl(t) && ymOf(t.txn_date) === month)
      .sort((a, b) => mxn(b) - mxn(a)).slice(0, 10)
      .map((t) => ({ id: t.id, date: String(t.txn_date).slice(0, 10), memo: t.memo || '', category: catName(t), amount_mxn: r2(mxn(t)) }));

    // --- ⑤ 미집행 계획(당월 계획일의 예정 지출) ---
    const unexecuted = txns.filter((t) => t.direction === 'out' && t.status === 'plan' && planDate(t).slice(0, 7) === month)
      .sort((a, b) => (planDate(a) < planDate(b) ? -1 : 1))
      .map((t) => ({ id: t.id, plan_date: planDate(t), memo: t.memo || '', category: catName(t), amount_mxn: r2(pMxn(t) || mxn(t)), recurring: !!t.recurring_rule_id }));

    // --- 분석 제외 목록(당월에 걸린 제외건 — 복원용) ---
    const excluded_items = txns.filter((t) => excl(t) && t.status === 'actual' && ymOf(t.txn_date) === month)
      .map((t) => ({ id: t.id, date: String(t.txn_date).slice(0, 10), memo: t.memo || '', category: catName(t),
        direction: t.direction, amount_mxn: r2(mxn(t)) }));

    return { month, prev_month: prevMonth, months: moms,
      summary: { opening: r2(opening), closing: r2(closing),
        in_month: r2(sums.in_month), out_month: r2(sums.out_month), in_prev: r2(sums.in_prev), out_prev: r2(sums.out_prev) },
      pva: { rows: pvaRows, total: pvaTotal }, mom: { rows: momRows, totals: momTotals, items: momItems },
      top, unexecuted, excluded_items };
  });

  // 분석 제외 토글(디렉터) — 리포트 전용 플래그, 장부·잔액 무관
  app.patch('/api/transactions/:id/report-exclude', { preHandler: [authGuard, requireDirector] }, async (req, reply) => {
    const id = Number(req.params.id);
    const excluded = req.body && req.body.excluded === true;
    const r = await query(`UPDATE transactions SET report_excluded=$1, updated_by=$2 WHERE id=$3 AND deleted_at IS NULL RETURNING id`,
      [excluded, req.ctx.perm.userId, id]);
    if (!r.rows[0]) return reply.code(404).send({ error: 'not_found' });
    await logEvent({ userId: req.ctx.perm.userId, action: 'update', target: `transaction:${id}`, detail: { report_excluded: excluded } });
    return { ok: true };
  });

  // 계정과목별 계획 vs 실적(막대 비교): query filter=all|recurring|other, from, to (YYYY-MM-DD)
  app.get('/api/plan-vs-actual/by-category', { preHandler: [authGuard, requirePage('transactions')] }, async (req) => {
    const filter = ['all', 'recurring', 'other'].includes(req.query.filter) ? req.query.filter : 'all';
    const from = /^\d{4}-\d{2}-\d{2}$/.test(req.query.from || '') ? req.query.from : null;
    const to = /^\d{4}-\d{2}-\d{2}$/.test(req.query.to || '') ? req.query.to : null;
    const txns = await loadCashTxns(req.ctx.perm);
    const res = planVsActualByCategory(txns.map((t) => ({
      direction: t.direction, status: t.status, amount_mxn: Number(t.amount_mxn) || 0,
      txn_date: t.txn_date, plan_date: t.plan_date || t.txn_date,
      plan_amount_mxn: t.plan_amount_mxn != null ? Number(t.plan_amount_mxn) : null,
      category_code: t.category_code, category_name: t.category_name, recurring_rule_id: t.recurring_rule_id, memo: t.memo,
    })), { filter, from, to });
    return res;
  });

  // 환율 요약: 지정 기간 추이 + 통계 + USD 거래 요약.
  // query: from, to (YYYY-MM-DD), pair=usdmxn|mxnkrw (기본 usdmxn)
  app.get('/api/fx/summary', { preHandler: [authGuard, requirePage('transactions')] }, async (req) => {
    let from = /^\d{4}-\d{2}-\d{2}$/.test(req.query.from || '') ? req.query.from : null;
    const to = /^\d{4}-\d{2}-\d{2}$/.test(req.query.to || '') ? req.query.to : null;
    const pair = req.query.pair === 'mxnkrw' ? 'mxnkrw' : 'usdmxn';
    // fx5y: 최대 과거 5년까지. 시작일이 없거나 5년보다 이전이면 5년 전으로 맞춤.
    const minDate = fxMinDate();
    if (!from || from < minDate) from = minDate;
    // 기록이 빈 구간은 과거 환율(ECB)로 채운 뒤 조회 — 실패해도 있는 데이터로 응답
    let backfilled = 0;
    try { backfilled = await ensureFxHistory(from, to); } catch (e) { req.log?.warn?.({ err: e }, 'fx backfill failed'); }

    let series, todayMeta;
    if (pair === 'mxnkrw') {
      // USD→MXN, USD→KRW 두 시리즈를 날짜로 조인 → MXN→KRW = USD→KRW ÷ USD→MXN (둘 다 있는 날만)
      const mxnSeries = await getFxRange(from, to, 'MXN');
      const krwSeries = await getFxRange(from, to, 'KRW');
      const mxnMap = new Map(mxnSeries.map((r) => [r.rate_date, r.rate]));
      series = [];
      for (const k of krwSeries) {
        const m = mxnMap.get(k.rate_date);
        if (m && m > 0) series.push({ rate_date: k.rate_date, rate: Math.round((k.rate / m) * 10000) / 10000, source: k.source });
      }
      const tMxn = await getUsdMxnRate();
      const tKrw = await getUsdKrwRate();
      const tRate = (tMxn.rate > 0) ? Math.round((tKrw.rate / tMxn.rate) * 10000) / 10000 : null;
      todayMeta = { rate: tRate, asOf: tKrw.asOf, source: 'USD→KRW ÷ USD→MXN', stale: tKrw.stale || tMxn.stale };
    } else {
      series = await getFxRange(from, to, 'MXN');
      const today = await getUsdMxnRate();
      todayMeta = { rate: today.rate, asOf: today.asOf, source: today.source, stale: today.stale };
    }

    let stats = null;
    if (series.length) {
      const rates = series.map((s) => s.rate);
      const first = series[0], last = series[series.length - 1];
      const min = series.reduce((a, b) => (b.rate < a.rate ? b : a));
      const max = series.reduce((a, b) => (b.rate > a.rate ? b : a));
      const avg = rates.reduce((s, r) => s + r, 0) / rates.length;
      const change = r2(last.rate - first.rate);
      stats = {
        first: { date: first.rate_date, rate: first.rate }, last: { date: last.rate_date, rate: last.rate },
        min: { date: min.rate_date, rate: min.rate }, max: { date: max.rate_date, rate: max.rate },
        avg: Math.round(avg * 10000) / 10000, change, change_pct: first.rate ? Math.round((change / first.rate) * 10000) / 100 : 0,
        count: series.length,
      };
    }
    // USD 거래 요약(예정/실제) — USD→MXN 모드에서만(거래가 USD라 KRW 모드엔 비표시)
    let usd = null;
    if (pair === 'usdmxn') {
      const usdRows = (await query(
        `SELECT status, COUNT(*) AS cnt, COALESCE(SUM(amount),0) AS usd, COALESCE(SUM(amount_mxn),0) AS mxn,
                CASE WHEN SUM(amount)>0 THEN SUM(amount_mxn)/SUM(amount) ELSE NULL END AS avg_rate
           FROM transactions WHERE currency='USD' AND deleted_at IS NULL GROUP BY status`)).rows;
      usd = { plan: { cnt: 0, usd: 0, mxn: 0, avg_rate: null }, actual: { cnt: 0, usd: 0, mxn: 0, avg_rate: null } };
      for (const r of usdRows) {
        const k = r.status === 'actual' ? 'actual' : 'plan';
        usd[k] = { cnt: Number(r.cnt), usd: r2(r.usd), mxn: r2(r.mxn), avg_rate: r.avg_rate == null ? null : Math.round(Number(r.avg_rate) * 10000) / 10000 };
      }
    }
    return { from, to, pair, today: todayMeta, series, stats, usd, min_date: minDate, backfilled };
  });

  // 환전 비교(fxcmp): 오늘 vs 특정 과거일의 USD→MXN·USD→KRW. 교차환율(KRW↔MXN)은 프런트에서 계산.
  // query: date=YYYY-MM-DD (5년 전 ~ 어제)
  app.get('/api/fx/compare', { preHandler: [authGuard, requirePage('transactions')] }, async (req) => {
    const d = String(req.query.date || '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return { error: 'bad_date' };
    const minDate = fxMinDate();
    const date = d < minDate ? minDate : d;
    const [tMxn, tKrw, past] = await Promise.all([getUsdMxnRate(), getUsdKrwRate(), getUsdRatesOn(date)]);
    return {
      date, min_date: minDate,
      today: { MXN: { rate: tMxn.rate, date: tMxn.asOf, stale: tMxn.stale }, KRW: { rate: tKrw.rate, date: tKrw.asOf, stale: tKrw.stale } },
      past,
    };
  });

  // 처리 대기 예정 목록: 이번 달(또는 지정 월) 예정 + 과거에 예정됐으나 미처리(경과)인 것 전부.
  // query: month=YYYY-MM (기본 이번 달)
  app.get('/api/transactions/pending-plans', { preHandler: [authGuard, requirePage('transactions')] }, async (req) => {
    // all=1 → 모든 예정 반환(연·월 필터·검색은 프런트에서 처리). 미지정 시 기존처럼 month 기준.
    const wantAll = req.query.all === '1' || req.query.all === 'true';
    const month = /^\d{4}-\d{2}$/.test(req.query.month) ? req.query.month : new Date().toISOString().slice(0, 7);
    const today = new Date().toISOString().slice(0, 10);
    let dateCond = '';
    let params = [];
    if (!wantAll) {
      const monthStart = month + '-01';
      const [yy, mm] = month.split('-').map(Number);
      const monthEnd = new Date(Date.UTC(yy, mm, 0)).toISOString().slice(0, 10);
      dateCond = `
          AND (
            (COALESCE(t.plan_date,t.txn_date) BETWEEN $1 AND $2)   -- 이번 달 예정
            OR (COALESCE(t.plan_date,t.txn_date) < $3)              -- 과거 미처리(경과) 전부
          )`;
      params = [monthStart, monthEnd, today];
    }
    const rows = (await query(
      `SELECT t.id, t.account_id, a.name AS account_name, to_char(t.txn_date,'YYYY-MM-DD') AS txn_date, t.direction,
              t.amount, t.currency, t.fx_rate, t.amount_mxn, t.category_code, cat.name AS category_name,
              to_char(t.plan_date,'YYYY-MM-DD') AS plan_date, t.plan_amount, t.memo, t.sales_invoice_id, t.recurring_rule_id,
              t.kind, rr.name AS rule_name,
              si.sat_no AS sat_no, c.name AS customer_name
         FROM transactions t
         LEFT JOIN accounts a ON a.id=t.account_id
         LEFT JOIN categories cat ON cat.code=t.category_code
         LEFT JOIN sales_invoices si ON si.id=t.sales_invoice_id
         LEFT JOIN customers c ON c.id=si.customer_id
         LEFT JOIN recurring_rules rr ON rr.id=t.recurring_rule_id
        WHERE t.status='plan' AND t.deleted_at IS NULL${privTxnCond(req.ctx.perm)}${dateCond}
        ORDER BY COALESCE(t.plan_date,t.txn_date) ASC, t.id ASC`,
      params)).rows;
    const apLinks = await approvalLinksForTxns(query, rows.map((t) => t.id));   // 0258 전자결재 예정
    const items = rows.map((t) => {
      const pdate = t.plan_date || t.txn_date;
      const overdue = pdate < today;
      const ap = apLinks[Number(t.id)] || null;
      return { ...t, amount: Number(t.amount), amount_mxn: Number(t.amount_mxn), fx_rate: Number(t.fx_rate),
        plan_amount: t.plan_amount == null ? null : Number(t.plan_amount), plan_date: pdate, overdue,
        source: t.sales_invoice_id ? 'sales' : (t.recurring_rule_id ? 'recurring' : (ap ? 'approval' : 'manual')),
        approval: ap,
        // 계획 삭제 가능 여부(디렉터 전용 UI 판단용) — 매출 연계·특수 kind·전자결재(회차 중단·문서 삭제로 정리) 는 불가
        can_delete: t.sales_invoice_id == null && t.kind === 'general' && !ap };
    });
    return { month, all: wantAll, today, count: items.length, items };
  });

  // 계정과목 목록(드롭다운용)
  app.get('/api/categories', { preHandler: [authGuard, requirePage('transactions')] }, async () => {
    const rows = (await query(`SELECT code, name, group_name FROM categories ORDER BY sort_order, code`)).rows;
    return { items: rows };
  });
}
