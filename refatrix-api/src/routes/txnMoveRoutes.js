// 거래 「구분」 API (0383 · 2026-12-11 mvt)
//   POST /api/transactions/transfer        계좌간 이체·환전 (출금+입금 2행 묶음)
//   POST /api/transactions/sat             SAT 납부 (세목별 행 묶음)
//   POST /api/transactions/loan            차입·대여·자본 (상대방)
//   GET  /api/transactions/transfer-candidates   기존 거래 중 이체 후보 (디렉터)
//   POST /api/transactions/link-transfer   두 거래를 이체/환전으로 묶기 (디렉터)
//   POST /api/transactions/unlink-transfer 묶기 되돌리기 (디렉터)
//   POST /api/transactions/transfer-dismiss 후보에서 「아님」 (디렉터)
//   GET  /api/fx/rate?date=                거래일 환율 + 출처 (화면 MXN 자동 표시)
import { query, withTx } from '../db.js';
import { authGuard, requirePage } from '../middleware/authGuard.js';
import { canOperateAccount } from '../accountScope.js';
import { logEvent } from '../audit.js';
import { getRateForDate, getUsdMxnRateOn } from '../fx.js';
import { planTransfer, planSat, matchTransferCandidates, LOAN_KINDS, TRANSFER_CAT } from '../txnMove.js';

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const YM = /^\d{4}-(0[1-9]|1[0-2])$/;
const r2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const validDate = (s) => { if (!DATE.test(String(s || ''))) return false; const d = new Date(s + 'T00:00:00Z'); return !isNaN(d) && d.toISOString().slice(0, 10) === s; };

// 0383 적용 여부 — 백엔드만 먼저 올라가도 다른 화면이 깨지지 않게(30초 캐시, 한 번 생기면 고정)
let _ready = { at: 0, ok: false };
export async function moveReady(q = query) {
  if (_ready.ok) return true;
  const now = Date.now();
  if (_ready.at && now - _ready.at < 30000) return false;
  try {
    const r = await q(`SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='transactions' AND column_name='move_group_id') AS ok`);
    _ready = { at: now, ok: !!(r.rows[0] && r.rows[0].ok) };
  } catch (_) { _ready = { at: now, ok: false }; }
  return _ready.ok;
}
export function _resetMoveReady() { _ready = { at: 0, ok: false }; }

const MIG = { error: 'migration_required', note: '0383_txn_move_type 마이그레이션이 필요합니다. Railway 콘솔에서 npm run migrate 를 실행하세요.' };

async function loadAccounts(ids) {
  const rows = (await query(`SELECT id, name, currency FROM accounts WHERE id = ANY($1::bigint[]) AND deleted_at IS NULL`, [ids])).rows;
  return new Map(rows.map((a) => [Number(a.id), { id: Number(a.id), name: a.name, currency: a.currency }]));
}

const INS = `INSERT INTO transactions
  (account_id, txn_date, direction, amount, currency, fx_rate, amount_mxn, category_code, status, kind, approved, owner_id, created_by,
   memo, receipt_no, move_type, move_group_id, move_meta, report_excluded)
  VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'actual','general',$9,$10,$10,$11,$12,$13,$14,$15,$16) RETURNING id`;

export default async function txnMoveRoutes(app) {
  const page = { preHandler: [authGuard, requirePage('transactions')] };
  const dirOnly = (req, reply) => { if (req.ctx.perm.role !== 'director') { reply.code(403).send({ error: 'director_only' }); return false; } return true; };

  // ---- 거래일 환율 + 출처 ----
  app.get('/api/fx/rate', { preHandler: [authGuard] }, async (req) => {
    const d = String((req.query || {}).date || '');
    return await getUsdMxnRateOn(validDate(d) ? d : null);
  });

  // ---- 계좌간 이체 · 환전 ----
  // body { from_account_id, to_account_id, txn_date, amount_from, amount_to?, memo?, receipt_no? }
  app.post('/api/transactions/transfer', page, async (req, reply) => {
    if (!(await moveReady())) return reply.code(503).send(MIG);
    const b = req.body || {};
    if (!validDate(b.txn_date)) return reply.code(400).send({ error: 'bad_date' });
    const fromId = Number(b.from_account_id), toId = Number(b.to_account_id);
    if (!Number.isInteger(fromId) || !Number.isInteger(toId)) return reply.code(400).send({ error: 'account_required' });
    const accs = await loadAccounts([fromId, toId]);
    const from = accs.get(fromId), to = accs.get(toId);
    if (!from || !to) return reply.code(400).send({ error: 'account_not_found' });
    if (!canOperateAccount(req.ctx.perm, fromId) || !canOperateAccount(req.ctx.perm, toId)) return reply.code(403).send({ error: 'account_not_operable' });
    const needRate = from.currency === 'USD' || to.currency === 'USD';
    const erpRate = needRate ? await getRateForDate(b.txn_date) : 1;
    const p = planTransfer({ fromAcc: from, toAcc: to, amountFrom: b.amount_from, amountTo: b.amount_to, erpRate });
    if (p.error) return reply.code(400).send({ error: p.error });
    const approved = req.ctx.perm.role === 'director';
    const label = p.fx ? '환전' : '이체';
    const memo = (b.memo && String(b.memo).trim()) ? String(b.memo).trim().slice(0, 300) : `${label} ${from.name} → ${to.name}`;
    const rcpt = (b.receipt_no && String(b.receipt_no).trim()) ? String(b.receipt_no).trim().slice(0, 60) : null;
    const uid = req.ctx.perm.userId;
    const out = await withTx(async (c) => {
      const g = Number((await c.query(`SELECT nextval('txn_move_group_seq') AS g`)).rows[0].g);
      const ids = [];
      for (const row of [p.outRow, p.inRow]) {
        const r = await c.query(INS, [row.account_id, b.txn_date, row.direction, row.amount, row.currency, row.fx_rate, row.amount_mxn,
          TRANSFER_CAT, approved, uid, memo, rcpt, 'transfer', g, JSON.stringify(p.meta), true]);
        ids.push(Number(r.rows[0].id));
      }
      return { ids, g };
    });
    await logEvent({ userId: uid, action: 'create', target: `transaction:${out.ids.join(',')}`, detail: { move: 'transfer', fx: p.fx, group: out.g, approved } });
    return { ok: true, ids: out.ids, group_id: out.g, approved, fx: p.fx, amount_mxn: p.outRow.amount_mxn,
      bank_rate: p.meta.bank_rate || null, erp_rate: p.meta.erp_rate || (needRate ? erpRate : null), diff_mxn: p.meta.diff_mxn ?? null };
  });

  // ---- SAT 납부 ----
  // body { account_id, txn_date, period?('YYYY-MM'), lines:[{tax_type, amount}], total?, memo?, receipt_no? }
  app.post('/api/transactions/sat', page, async (req, reply) => {
    if (!(await moveReady())) return reply.code(503).send(MIG);
    const b = req.body || {};
    if (!validDate(b.txn_date)) return reply.code(400).send({ error: 'bad_date' });
    const accId = Number(b.account_id);
    const acc = (await loadAccounts([accId])).get(accId);
    if (!acc) return reply.code(400).send({ error: 'account_not_found' });
    if (acc.currency !== 'MXN') return reply.code(400).send({ error: 'sat_mxn_only' });
    if (!canOperateAccount(req.ctx.perm, accId)) return reply.code(403).send({ error: 'account_not_operable' });
    const period = b.period ? String(b.period) : null;
    if (period && !YM.test(period)) return reply.code(400).send({ error: 'bad_period' });
    const p = planSat(b.lines, b.total);
    if (p.error) return reply.code(400).send(p);
    const approved = req.ctx.perm.role === 'director';
    const uid = req.ctx.perm.userId;
    const rcpt = (b.receipt_no && String(b.receipt_no).trim()) ? String(b.receipt_no).trim().slice(0, 60) : null;
    const extra = (b.memo && String(b.memo).trim()) ? ' · ' + String(b.memo).trim().slice(0, 200) : '';
    const out = await withTx(async (c) => {
      const g = Number((await c.query(`SELECT nextval('txn_move_group_seq') AS g`)).rows[0].g);
      const ids = [];
      for (const row of p.rows) {
        const meta = { tax_type: row.tax_type, period, total: p.sum };
        const r = await c.query(INS, [accId, b.txn_date, 'out', row.amount, 'MXN', 1, row.amount, row.cat, approved, uid,
          `SAT ${row.label}${period ? ' ' + period : ''}${extra}`, rcpt, 'sat', g, JSON.stringify(meta), !row.pl]);
        ids.push(Number(r.rows[0].id));
      }
      return { ids, g };
    });
    await logEvent({ userId: uid, action: 'create', target: `transaction:${out.ids.join(',')}`, detail: { move: 'sat', group: out.g, total: p.sum, approved } });
    const plAmt = r2(p.rows.filter((r) => r.pl).reduce((s, r) => s + r.amount, 0));
    return { ok: true, ids: out.ids, group_id: out.g, approved, total: p.sum, pl_amount: plAmt, non_pl_amount: r2(p.sum - plAmt) };
  });

  // ---- 차입·대여·자본 ----
  // body { loan_kind, counterparty, account_id, txn_date, amount, fx_rate?, memo?, receipt_no? }
  app.post('/api/transactions/loan', page, async (req, reply) => {
    if (!(await moveReady())) return reply.code(503).send(MIG);
    const b = req.body || {};
    const k = LOAN_KINDS[b.loan_kind];
    if (!k) return reply.code(400).send({ error: 'bad_loan_kind' });
    const cp = String(b.counterparty || '').replace(/\s+/g, ' ').trim().slice(0, 80);
    if (!cp) return reply.code(400).send({ error: 'counterparty_required' });
    if (!validDate(b.txn_date)) return reply.code(400).send({ error: 'bad_date' });
    const amount = r2(b.amount);
    if (!(amount > 0)) return reply.code(400).send({ error: 'bad_amount' });
    const accId = Number(b.account_id);
    const acc = (await loadAccounts([accId])).get(accId);
    if (!acc) return reply.code(400).send({ error: 'account_not_found' });
    if (!canOperateAccount(req.ctx.perm, accId)) return reply.code(403).send({ error: 'account_not_operable' });
    const fx = acc.currency === 'USD' ? (Number(b.fx_rate) > 0 ? Number(b.fx_rate) : await getRateForDate(b.txn_date)) : 1;
    const amountMxn = r2(amount * fx);
    const approved = !(k.dir === 'out' && req.ctx.perm.role !== 'director');
    const uid = req.ctx.perm.userId;
    const memo = `${k.label.replace(/ \(.*\)$/, '')} · ${cp}` + ((b.memo && String(b.memo).trim()) ? ' · ' + String(b.memo).trim().slice(0, 200) : '');
    const rcpt = (b.receipt_no && String(b.receipt_no).trim()) ? String(b.receipt_no).trim().slice(0, 60) : null;
    const r = await query(INS, [accId, b.txn_date, k.dir, amount, acc.currency, fx, amountMxn, k.cat, approved, uid, memo, rcpt,
      'loan', null, JSON.stringify({ loan_kind: b.loan_kind, counterparty: cp }), true]);
    const id = Number(r.rows[0].id);
    await logEvent({ userId: uid, action: 'create', target: `transaction:${id}`, detail: { move: 'loan', kind: b.loan_kind, approved } });
    return { ok: true, id, approved, amount_mxn: amountMxn, fx_rate: fx, direction: k.dir, category_code: k.cat };
  });

  // ---- 이체 후보 (디렉터) ----
  // query: from (기본 120일 전), to
  app.get('/api/transactions/transfer-candidates', page, async (req, reply) => {
    if (!dirOnly(req, reply)) return;
    if (!(await moveReady())) return reply.code(503).send(MIG);
    const q = req.query || {};
    const from = validDate(q.from) ? q.from : new Date(Date.now() - 120 * 86400000).toISOString().slice(0, 10);
    const to = validDate(q.to) ? q.to : '9999-12-31';
    const items = (await query(
      `SELECT t.id, t.account_id, a.name AS account_name, to_char(t.txn_date,'YYYY-MM-DD') AS txn_date, t.direction, t.amount, t.currency,
              t.amount_mxn, t.category_code, cat.name AS category_name, t.memo
         FROM transactions t
         JOIN accounts a ON a.id=t.account_id
         LEFT JOIN categories cat ON cat.code=t.category_code
        WHERE t.deleted_at IS NULL AND t.status='actual' AND t.approved=true AND t.kind='general'
          AND t.sales_invoice_id IS NULL AND t.move_type='general' AND t.move_group_id IS NULL
          AND t.txn_date BETWEEN $1 AND $2
        ORDER BY t.txn_date, t.id`, [from, to])).rows.map((t) => ({ ...t, id: Number(t.id), account_id: Number(t.account_id), amount: Number(t.amount), amount_mxn: Number(t.amount_mxn) }));
    const dis = new Set((await query(`SELECT out_id, in_id FROM txn_transfer_dismissed`)).rows.map((d) => `${d.out_id}|${d.in_id}`));
    const pairs = matchTransferCandidates(items, dis);
    const slim = (t) => ({ id: t.id, txn_date: t.txn_date, account_name: t.account_name, amount: t.amount, currency: t.currency, amount_mxn: t.amount_mxn,
      category_code: t.category_code, category_name: t.category_name, memo: t.memo });
    return { from, items: pairs.map((p) => ({ out: slim(p.o), in: slim(p.i), gap_days: p.gap })) };
  });

  // ---- 두 거래를 이체/환전으로 묶기 (디렉터) ---- body { out_id, in_id }
  app.post('/api/transactions/link-transfer', page, async (req, reply) => {
    if (!dirOnly(req, reply)) return;
    if (!(await moveReady())) return reply.code(503).send(MIG);
    const oid = Number((req.body || {}).out_id), iid = Number((req.body || {}).in_id);
    if (!Number.isInteger(oid) || !Number.isInteger(iid) || oid === iid) return reply.code(400).send({ error: 'bad_ids' });
    const uid = req.ctx.perm.userId;
    const res = await withTx(async (c) => {
      const rows = (await c.query(`SELECT * FROM transactions WHERE id = ANY($1::bigint[]) AND deleted_at IS NULL FOR UPDATE`, [[oid, iid]])).rows;
      const o = rows.find((r) => Number(r.id) === oid), i = rows.find((r) => Number(r.id) === iid);
      if (!o || !i) return { error: 'not_found' };
      if (o.direction !== 'out' || i.direction !== 'in') return { error: 'need_out_and_in' };
      for (const t of [o, i]) {
        if (t.status !== 'actual' || t.kind !== 'general' || t.sales_invoice_id || t.move_group_id || t.move_type !== 'general' || !t.account_id) return { error: 'not_linkable', id: Number(t.id) };
        if (t.change_status) return { error: 'change_in_progress', id: Number(t.id) };
      }
      if (Number(o.account_id) === Number(i.account_id)) return { error: 'same_account' };
      const fx = o.currency !== i.currency;
      if (!fx && Math.abs(Number(o.amount) - Number(i.amount)) > 0.005) return { error: 'amount_mismatch' };
      const g = Number((await c.query(`SELECT nextval('txn_move_group_seq') AS g`)).rows[0].g);
      // 환전이면 두 행 MXN 을 은행 실제 MXN(= MXN 쪽 금액)으로 맞춘다(회계사무소 기장과 동일). 원래 값은 meta 에 보관.
      const mxnSide = fx ? (o.currency === 'MXN' ? o : i) : null;
      const usdSide = fx ? (o.currency === 'USD' ? o : i) : null;
      for (const t of [o, i]) {
        const meta = { fx, linked: true, prev_category: t.category_code || null, prev_report_excluded: !!t.report_excluded,
          from_account_id: Number(o.account_id), to_account_id: Number(i.account_id) };
        let fxRate = Number(t.fx_rate), amtMxn = Number(t.amount_mxn);
        if (fx && t === usdSide) {
          meta.prev_fx_rate = fxRate; meta.prev_amount_mxn = amtMxn;
          amtMxn = r2(Number(mxnSide.amount)); fxRate = Math.round((amtMxn / Number(t.amount)) * 1e6) / 1e6;
          meta.bank_rate = fxRate;
        }
        await c.query(
          `UPDATE transactions SET category_code=$1, move_type='transfer', move_group_id=$2, move_meta=$3, report_excluded=true,
             fx_rate=$4, amount_mxn=$5, updated_by=$6 WHERE id=$7`,
          [TRANSFER_CAT, g, JSON.stringify(meta), fxRate, amtMxn, uid, t.id]);
      }
      return { ok: true, group_id: g, fx };
    });
    if (res.error) return reply.code(409).send(res);
    await logEvent({ userId: uid, action: 'update', target: `transaction:${oid},${iid}`, detail: { link_transfer: res.group_id, fx: res.fx } });
    return res;
  });

  // ---- 묶기 되돌리기 (재분류로 묶은 것만) ---- body { group_id }
  app.post('/api/transactions/unlink-transfer', page, async (req, reply) => {
    if (!dirOnly(req, reply)) return;
    if (!(await moveReady())) return reply.code(503).send(MIG);
    const g = Number((req.body || {}).group_id);
    if (!Number.isInteger(g)) return reply.code(400).send({ error: 'bad_group' });
    const uid = req.ctx.perm.userId;
    const res = await withTx(async (c) => {
      const rows = (await c.query(`SELECT * FROM transactions WHERE move_group_id=$1 AND deleted_at IS NULL FOR UPDATE`, [g])).rows;
      if (!rows.length) return { error: 'not_found' };
      if (rows.some((r) => !(r.move_meta && r.move_meta.linked))) return { error: 'not_linked_group', note: '등록할 때 이체로 만든 거래는 삭제 후 다시 등록하세요.' };
      for (const t of rows) {
        const m = t.move_meta || {};
        await c.query(
          `UPDATE transactions SET category_code=$1, move_type='general', move_group_id=NULL, move_meta=NULL, report_excluded=$2,
             fx_rate=$3, amount_mxn=$4, updated_by=$5 WHERE id=$6`,
          [m.prev_category || null, !!m.prev_report_excluded, m.prev_fx_rate != null ? m.prev_fx_rate : t.fx_rate,
           m.prev_amount_mxn != null ? m.prev_amount_mxn : t.amount_mxn, uid, t.id]);
      }
      return { ok: true, n: rows.length };
    });
    if (res.error) return reply.code(409).send(res);
    await logEvent({ userId: uid, action: 'update', target: `transaction_group:${g}`, detail: { unlink_transfer: true } });
    return res;
  });

  // ---- 후보 「아님」 ---- body { out_id, in_id }
  app.post('/api/transactions/transfer-dismiss', page, async (req, reply) => {
    if (!dirOnly(req, reply)) return;
    if (!(await moveReady())) return reply.code(503).send(MIG);
    const oid = Number((req.body || {}).out_id), iid = Number((req.body || {}).in_id);
    if (!Number.isInteger(oid) || !Number.isInteger(iid)) return reply.code(400).send({ error: 'bad_ids' });
    await query(`INSERT INTO txn_transfer_dismissed (out_id, in_id, dismissed_by) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`, [oid, iid, req.ctx.perm.userId]);
    return { ok: true };
  });
}
