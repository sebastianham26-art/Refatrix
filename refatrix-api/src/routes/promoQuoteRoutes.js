// =====================================================================
// Refatrix ERP · promoQuoteRoutes.js  (0414 · 2026-12-31)
//   판촉물(비매출) 견적의 끝 단계 — 매출 전환의 자리에 「판촉 출고 확정」이 선다.
//
//   POST /api/quotes/:id/promo-issue    출고 확정: 재고·랙 차감 + 고객별 출고 기록. 인보이스·입금예정·SAT 없음.
//   POST /api/quotes/:id/promo-cancel   출고 취소(디렉터 · 사유 필수): 재고·랙 복원, 견적은 확정으로 되돌아간다.
//   GET  /api/promo-issues              출고 내역(고객 · 품목 · 월) — 일반 매출에 0원으로 같이 나간 PRO 줄도 함께.
//   GET  /api/promo-issues/legacy       과거에 0원 매출로 처리된 「PRO 만」 인보이스 목록(디렉터)
//   POST /api/promo-issues/legacy/:invoiceId/move   그 건을 판촉 출고로 옮김(디렉터 · 재고 수량은 그대로)
// =====================================================================
import { query, withTx } from '../db.js';
import { authGuard, requireDirector, requirePageAny, requirePageEditAny } from '../middleware/authGuard.js';
import { teamArr } from '../teams.js';
import { logEvent } from '../audit.js';
import { rackSafe, deductForSale, reverseByRef } from '../rackStock.js';
import { isPromoCode } from '../noPrice.js';
import { isClosedMonth } from '../importCost.js';
import { ymd } from '../sales.js';
import { recomputeCustomer } from '../exclusivity.js';
import { invoiceCfdiGuard } from '../cfdiService.js';
import { promoReady, PROMO_MIGRATION_NOTE, PROMO_ONLY_NOTE } from '../quotePromo.js';
import { mxToday } from '../quoteShortage.js';
import { canSeeCost } from './purchaseRoutes.js';

const r3 = (n) => Math.round((Number(n) + Number.EPSILON) * 1000) / 1000;
const r2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const promoRef = (quoteId) => `promo_issue:${quoteId}`;
const isYmd = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || '')) && !Number.isNaN(new Date(`${s}T00:00:00Z`).getTime())
  && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;

export default async function promoQuoteRoutes(app) {
  const EDIT = requirePageEditAny(['quote', 'sales']);
  const VIEW = requirePageAny(['quote', 'sales']);
  const needReady = async (req, reply) => {
    if (!(await promoReady())) return reply.code(503).send({ error: 'migration_required', migration: '0414', note: PROMO_MIGRATION_NOTE });
  };
  const fail = (reply, out) => { const { http, ...body } = out; return reply.code(http || 409).send(body); };

  // ── 판촉 출고 확정 ────────────────────────────────────────────────
  app.post('/api/quotes/:id/promo-issue', { preHandler: [authGuard, EDIT, needReady] }, async (req, reply) => {
    const id = Number(req.params.id);
    if (!id) return reply.code(400).send({ error: 'bad_id' });
    const today = mxToday();
    const date = req.body?.issue_date ? String(req.body.issue_date) : today;
    if (!isYmd(date) || date > today) return reply.code(400).send({ error: 'bad_date', note: '출고일이 올바르지 않습니다(오늘 이후 날짜는 쓸 수 없습니다).' });
    const uid = req.ctx.perm.userId;
    const out = await withTx(async (c) => {
      // 견적 행을 잠근다 — 두 사람이 동시에 눌러도 재고는 한 번만 빠진다
      const q = (await c.query(`SELECT * FROM quotes WHERE id=$1 AND deleted_at IS NULL FOR UPDATE`, [id])).rows[0];
      if (!q) return { http: 404, error: 'not_found' };
      if (!q.is_promo) return { error: 'not_promo_quote', note: '판촉물 견적이 아닙니다. 매출 전환을 사용하세요.' };
      if (q.status === 'promo_issued') return { error: 'already_issued', note: '이미 판촉 출고가 확정된 견적입니다.' };
      if (!q.packing_printed_at && (q.status === 'expired' || (q.reserve_expires_at && new Date(q.reserve_expires_at) <= new Date())))
        return { error: 'quote_expired', note: '재고 예약이 만료된 견적입니다. 견적을 복제해 새로 진행하세요.' };
      if (!['draft', 'confirmed', 'expired'].includes(q.status)) return { error: 'bad_status', note: '취소·삭제 대기 견적은 출고 확정할 수 없습니다.' };
      if (!q.customer_id) return { error: 'customer_required', note: '고객이 지정된 견적만 출고 확정할 수 있습니다.' };

      const pids = (await c.query(`SELECT DISTINCT product_id FROM quote_lines WHERE quote_id=$1 AND product_id IS NOT NULL ORDER BY product_id`, [id])).rows.map((r) => Number(r.product_id));
      const prods = new Map();
      for (const pid of pids) {   // id 오름차순 잠금(교착 방지)
        const p = (await c.query(`SELECT id, code, name, stock_qty, avg_cost FROM products WHERE id=$1 FOR UPDATE`, [pid])).rows[0];
        if (p) prods.set(pid, p);
      }
      const lines = (await c.query(`SELECT product_id, input_code, ctr_code, qty, reserved_qty FROM quote_lines WHERE quote_id=$1 ORDER BY line_no, id`, [id])).rows;
      const bad = lines.filter((l) => !l.product_id || !prods.has(Number(l.product_id)) || !isPromoCode(prods.get(Number(l.product_id)).code)).map((l) => l.ctr_code || l.input_code);
      if (bad.length) return { error: 'promo_only_pro', codes: bad, note: `${PROMO_ONLY_NOTE} [ ${bad.join(', ')} ]` };

      // 매출 전환과 같은 규칙: 예약 확보분(현재고로 캡)만 나간다
      const want = new Map();
      for (const l of lines) {
        const pid = Number(l.product_id); const w = want.get(pid) || { req: 0, resv: 0 };
        w.req = r3(w.req + (Number(l.qty) || 0)); w.resv = r3(w.resv + Math.min(Number(l.reserved_qty) || 0, Number(l.qty) || 0));
        want.set(pid, w);
      }
      const ship = []; const missing = [];
      for (const [pid, w] of want) {
        const p = prods.get(pid);
        const qty = r3(Math.max(0, Math.min(w.resv, Number(p.stock_qty) || 0)));
        if (qty > 0) ship.push({ product_id: pid, code: p.code, name: p.name, qty, cost: p.avg_cost == null || Number(p.avg_cost) <= 0 ? null : Number(p.avg_cost) });
        if (w.req > qty) missing.push({ code: p.code, name: p.name, requested: w.req, issued: qty, missing: r3(w.req - qty) });
      }
      if (!ship.length) return { error: 'no_stock', note: '출고할 재고가 없습니다. 재고를 확인하고 「재고 재검증」 뒤 다시 시도하세요.' };
      const doc = (await c.query(`SELECT 1 FROM quote_packing_docs WHERE quote_id=$1`, [id])).rows[0];
      if (!doc) return { error: 'packing_doc_required', note: '포장작업지시서 서명 스캔본을 먼저 업로드해야 출고를 확정할 수 있습니다.' };

      const cust = (await c.query(`SELECT name FROM customers WHERE id=$1`, [q.customer_id])).rows[0] || {};
      const ref = promoRef(id);
      for (const s of ship) {
        await c.query(`UPDATE products SET stock_qty = stock_qty - $1, updated_by=$2 WHERE id=$3`, [s.qty, uid, s.product_id]);
        await c.query(
          `INSERT INTO stock_movements (product_id, move_type, qty, unit_cost_mxn, ref, note, source, moved_at, created_by)
           VALUES ($1,'out',$2,$3,$4,$5,'promo',$6,$7)`,
          [s.product_id, s.qty, s.cost, ref, `판촉 출고 · ${q.quote_no} · ${cust.name || ''}`.trim(), date, uid]);
        await c.query(
          `INSERT INTO promo_issue_lines (quote_id, customer_id, product_id, qty, unit_cost_mxn, issued_on, created_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7)`, [id, q.customer_id, s.product_id, s.qty, s.cost, date, uid]);
      }
      // 랙별 재고 — 포장작업지시서(또는 창고가 기록한 피킹 랙) 위치에서 차감
      await rackSafe(c, 'promo', (run) => deductForSale(run, { quoteId: id, userId: uid, lines: ship, promoRef: ref }));
      await c.query(
        `UPDATE quotes SET status='promo_issued', promo_issued_at=now(), promo_issued_by=$1, promo_issue_date=$2, updated_by=$1, updated_at=now() WHERE id=$3`,
        [uid, date, id]);
      return { ok: true, quote_no: q.quote_no, issue_date: date, issued: ship.map(({ cost, ...x }) => x), missing,
        total_qty: r3(ship.reduce((a, s) => a + s.qty, 0)) };
    });
    if (out.error) return fail(reply, out);
    await logEvent({ userId: uid, action: 'update', target: `quote:${id}`, detail: { promo_issued: true, qty: out.total_qty, sku: out.issued.length } });
    return out;
  });

  // ── 출고 취소 ─────────────────────────────────────────────────────
  app.post('/api/quotes/:id/promo-cancel', { preHandler: [authGuard, requireDirector, needReady] }, async (req, reply) => {
    const id = Number(req.params.id);
    const reason = String(req.body?.reason || '').trim().slice(0, 300);
    if (!reason) return reply.code(400).send({ error: 'reason_required', note: '취소 사유를 입력하세요.' });
    const uid = req.ctx.perm.userId;
    const out = await withTx(async (c) => {
      const q = (await c.query(`SELECT * FROM quotes WHERE id=$1 AND deleted_at IS NULL FOR UPDATE`, [id])).rows[0];
      if (!q) return { http: 404, error: 'not_found' };
      if (q.status !== 'promo_issued') return { error: 'not_issued', note: '판촉 출고가 확정된 견적이 아닙니다.' };
      const rows = (await c.query(
        `SELECT id, product_id, qty, unit_cost_mxn FROM promo_issue_lines WHERE quote_id=$1 AND reversed_at IS NULL ORDER BY product_id, id FOR UPDATE`, [id])).rows;
      for (const l of rows) {
        await c.query(`UPDATE products SET stock_qty = stock_qty + $1, updated_by=$2 WHERE id=$3`, [l.qty, uid, l.product_id]);
        await c.query(
          `INSERT INTO stock_movements (product_id, move_type, qty, unit_cost_mxn, ref, note, source, created_by)
           VALUES ($1,'in',$2,$3,$4,$5,'promo',$6)`,
          [l.product_id, l.qty, l.unit_cost_mxn, `promo_reverse:${id}`, `판촉 출고 취소 · ${q.quote_no} · ${reason}`, uid]);
      }
      await rackSafe(c, 'promo_rev', (run) => reverseByRef(run, promoRef(id), 'promo_reverse', uid));
      await c.query(`UPDATE promo_issue_lines SET reversed_at=now(), reversed_by=$1, reverse_reason=$2 WHERE quote_id=$3 AND reversed_at IS NULL`, [uid, reason, id]);
      await c.query(
        `UPDATE quotes SET status='confirmed', promo_issued_at=NULL, promo_issued_by=NULL, promo_issue_date=NULL,
                shipped_at=NULL, shipped_by=NULL, updated_by=$1, updated_at=now() WHERE id=$2`, [uid, id]);
      return { ok: true, quote_no: q.quote_no, restored: rows.length };
    });
    if (out.error) return fail(reply, out);
    await logEvent({ userId: uid, action: 'update', target: `quote:${id}`, detail: { promo_cancelled: true, reason, restored: out.restored } });
    return out;
  });

  // ── 출고 내역 ─────────────────────────────────────────────────────
  app.get('/api/promo-issues', { preHandler: [authGuard, VIEW, needReady] }, async (req, reply) => {
    const { from, to } = req.query || {};
    if ((from && !isYmd(from)) || (to && !isYmd(to))) return reply.code(400).send({ error: 'bad_date' });
    const args = []; const cond = (col, cAlias) => {
      const w = [];
      if (from) { args.push(from); w.push(`${col} >= $${args.length}`); }
      if (to) { args.push(to); w.push(`${col} <= $${args.length}`); }
      const ta = teamArr(req.ctx.perm);
      if (ta) { args.push(ta); w.push(`${cAlias}.team_id = ANY($${args.length})`); }
      return w.length ? ' AND ' + w.join(' AND ') : '';
    };
    const LIMIT = 5000;
    const rows = (await query(
      `SELECT * FROM (
         SELECT l.source AS kind, l.issued_on::text AS date, l.quote_id, q.quote_no, l.customer_id, c.name AS customer_name,
                p.code, p.name AS product_name, l.qty, l.unit_cost_mxn, (l.reversed_at IS NOT NULL) AS cancelled, l.reverse_reason,
                u.name AS by_name, l.id
           FROM promo_issue_lines l JOIN products p ON p.id=l.product_id
           LEFT JOIN quotes q ON q.id=l.quote_id LEFT JOIN customers c ON c.id=l.customer_id LEFT JOIN users u ON u.id=l.created_by
          WHERE TRUE${cond('l.issued_on', 'c')}
         UNION ALL
         SELECT 'sale', si.inv_date::text, qt.id, qt.quote_no, si.customer_id, c.name,
                p.code, p.name, sl.qty, NULLIF(sl.applied_unit_cost,0), false, NULL, u.name, sl.id
           FROM sales_invoice_lines sl JOIN sales_invoices si ON si.id=sl.invoice_id JOIN products p ON p.id=sl.product_id
           LEFT JOIN customers c ON c.id=si.customer_id LEFT JOIN users u ON u.id=si.created_by
           LEFT JOIN LATERAL (SELECT id, quote_no FROM quotes WHERE invoice_id=si.id AND deleted_at IS NULL ORDER BY id DESC LIMIT 1) qt ON TRUE
          WHERE si.deleted_at IS NULL AND si.status <> 'deleted' AND upper(btrim(p.code)) LIKE 'PRO%' AND COALESCE(sl.line_amount_mxn,0) = 0${cond('si.inv_date', 'c')}
       ) x ORDER BY date DESC, quote_id DESC NULLS LAST, id DESC LIMIT ${LIMIT + 1}`, args)).rows;
    const seeCost = canSeeCost(req.ctx.perm);
    return {
      can_cost: seeCost, capped: rows.length > LIMIT,
      items: rows.slice(0, LIMIT).map((r) => ({
        kind: r.kind,   // issue 판촉 출고 · moved 과거 매출에서 옮김 · sale 일반 매출에 0원으로 동봉
        date: r.date, quote_id: r.quote_id == null ? null : Number(r.quote_id), quote_no: r.quote_no || null,
        customer_id: r.customer_id == null ? null : Number(r.customer_id), customer_name: r.customer_name || '—',
        code: r.code, product_name: r.product_name, qty: Number(r.qty), cancelled: !!r.cancelled, reverse_reason: r.reverse_reason || null,
        by_name: r.by_name || null,
        ...(seeCost ? { unit_cost: r.unit_cost_mxn == null ? null : Number(r.unit_cost_mxn), cost: r.unit_cost_mxn == null ? null : r2(Number(r.unit_cost_mxn) * Number(r.qty)) } : {}),
      })),
    };
  });

  // ── 과거 정리: 0원 · PRO 만 있는 매출 ─────────────────────────────
  //   movable=false 인 이유를 함께 준다. 자동으로 옮기지 않는다 — 디렉터가 보고 한 건씩 누른다.
  const LEGACY_WHERE = `si.deleted_at IS NULL AND si.status='posted' AND COALESCE(si.total_mxn,0)=0
      AND EXISTS (SELECT 1 FROM sales_invoice_lines l WHERE l.invoice_id=si.id)
      AND NOT EXISTS (SELECT 1 FROM sales_invoice_lines l JOIN products p ON p.id=l.product_id
                       WHERE l.invoice_id=si.id AND (upper(btrim(p.code)) NOT LIKE 'PRO%' OR COALESCE(l.line_amount_mxn,0) <> 0))`;
  async function blockReason(exec, inv) {
    if (inv.sat_no && !String(inv.sat_no).startsWith('TMP-')) return `실제 SAT 번호(${inv.sat_no})가 등록돼 있습니다.`;
    const g = await invoiceCfdiGuard(exec, Number(inv.id)); if (g) return g.note || 'CFDI 와 연결돼 있습니다.';
    if ((await exec(`SELECT 1 FROM sales_payment_allocations WHERE invoice_id=$1 LIMIT 1`, [inv.id])).rows.length) return '수금(반제) 기록이 있습니다.';
    const cogs = Number((await exec(`SELECT COALESCE(SUM(cogs_mxn),0) AS s FROM sales_invoice_lines WHERE invoice_id=$1`, [inv.id])).rows[0].s) || 0;
    if (cogs !== 0) {
      const closed = (await exec(`SELECT period FROM period_closings`)).rows.map((r) => r.period);
      if (isClosedMonth(ymd(inv.inv_date), closed)) return '마감된 달의 매출원가에 들어 있어 옮기면 마감 숫자가 바뀝니다.';
    }
    return null;
  }

  app.get('/api/promo-issues/legacy', { preHandler: [authGuard, requireDirector, needReady] }, async () => {
    const rows = (await query(
      `SELECT si.id, si.sat_no, si.inv_date, si.inv_date::text AS date, c.name AS customer_name, qt.quote_no,
              (SELECT string_agg(p.code || ' ×' || trim_scale(l.qty)::text, ', ' ORDER BY p.code) FROM sales_invoice_lines l JOIN products p ON p.id=l.product_id WHERE l.invoice_id=si.id) AS lines
         FROM sales_invoices si LEFT JOIN customers c ON c.id=si.customer_id
         LEFT JOIN LATERAL (SELECT quote_no FROM quotes WHERE invoice_id=si.id AND deleted_at IS NULL ORDER BY id DESC LIMIT 1) qt ON TRUE
        WHERE ${LEGACY_WHERE} ORDER BY si.inv_date DESC, si.id DESC LIMIT 500`)).rows;
    const items = [];
    for (const r of rows) {
      const why = await blockReason(query, r);
      items.push({ invoice_id: Number(r.id), date: r.date, sat_no: r.sat_no || null, customer_name: r.customer_name || '—', quote_no: r.quote_no || null, lines: r.lines, movable: !why, reason: why });
    }
    return { items };
  });

  app.post('/api/promo-issues/legacy/:invoiceId/move', { preHandler: [authGuard, requireDirector, needReady] }, async (req, reply) => {
    const invId = Number(req.params.invoiceId);
    if (!invId) return reply.code(400).send({ error: 'bad_id' });
    const uid = req.ctx.perm.userId;
    const out = await withTx(async (c) => {
      const exec = c.query.bind(c);
      const inv = (await exec(`SELECT si.* FROM sales_invoices si WHERE si.id=$1 AND ${LEGACY_WHERE} FOR UPDATE OF si`, [invId])).rows[0];
      if (!inv) return { http: 404, error: 'not_eligible', note: '총액 0원이고 PRO 품목만 있는 매출이 아닙니다(이미 옮겼거나 삭제된 건일 수 있습니다).' };
      const why = await blockReason(exec, inv);
      if (why) return { error: 'blocked', note: why };
      const q = (await exec(`SELECT id, quote_no FROM quotes WHERE invoice_id=$1 AND status='converted' AND deleted_at IS NULL ORDER BY id DESC LIMIT 1 FOR UPDATE`, [invId])).rows[0] || null;
      const ref = q ? promoRef(q.id) : `promo_moved:${invId}`;
      const date = ymd(inv.inv_date);
      const lines = (await exec(`SELECT product_id, SUM(qty) AS qty, MAX(applied_unit_cost) AS cost FROM sales_invoice_lines WHERE invoice_id=$1 GROUP BY product_id ORDER BY product_id`, [invId])).rows;
      for (const l of lines) {
        await exec(
          `INSERT INTO promo_issue_lines (quote_id, customer_id, product_id, qty, unit_cost_mxn, issued_on, source, from_invoice_id, created_by)
           VALUES ($1,$2,$3,$4,$5,$6,'moved',$7,$8)`,
          [q ? q.id : null, inv.customer_id, l.product_id, l.qty, Number(l.cost) > 0 ? l.cost : null, date, invId, uid]);
      }
      // 재고는 이미 빠져 있다 — 수량은 건드리지 않고 이동 기록의 「매출」 꼬리표만 「판촉」으로 바꾼다
      const tag = `판촉 출고 · ${q ? q.quote_no : `인보이스 #${invId}`} (매출에서 옮김)`;
      await exec(`UPDATE stock_movements SET source='promo', ref=$2, note=$3, sales_invoice_id=NULL, sales_invoice_line_id=NULL WHERE sales_invoice_id=$1`, [invId, ref, tag]);
      await rackSafe(c, 'promo_mv', async (run) => {
        await run(`UPDATE product_rack_moves SET reason='promo', ref=$2, sales_invoice_id=NULL WHERE sales_invoice_id=$1`, [invId, ref]);
        await run(`UPDATE quote_pick_alloc SET consumed_invoice_id=NULL WHERE consumed_invoice_id=$1`, [invId]);
      });
      if (inv.txn_id) await exec(`UPDATE transactions SET deleted_at=now(), updated_by=$1 WHERE id=$2`, [uid, inv.txn_id]);
      await exec(`DELETE FROM commission_payouts WHERE invoice_id=$1 AND paid=false`, [invId]);
      await exec(`UPDATE stock_shortages SET status='cancelled', note=COALESCE(note,'') || ' · 판촉 출고로 옮김(기록 보존)'
                   WHERE status='open' AND (sales_invoice_id=$1 OR source_quote_id=$2)`, [invId, q ? q.id : null]);
      if (q) {
        await exec(`UPDATE quote_lines SET list_price=0, discount_rate=0, final_price=0, line_subtotal=0, line_iva=0, line_total=0 WHERE quote_id=$1`, [q.id]);
        await exec(`UPDATE quotes SET is_promo=true, status='promo_issued', invoice_id=NULL, discount_rate=0, subtotal_mxn=0, iva_mxn=0, total_mxn=0,
                           promo_issued_at=now(), promo_issued_by=$1, promo_issue_date=$2, updated_by=$1, updated_at=now() WHERE id=$3`, [uid, date, q.id]);
      }
      await exec(`UPDATE sales_invoices SET status='deleted', deleted_at=now(), updated_by=$1 WHERE id=$2`, [uid, invId]);
      return { ok: true, invoice_id: invId, quote_no: q ? q.quote_no : null, lines: lines.length, customer_id: Number(inv.customer_id) };
    });
    if (out.error) return fail(reply, out);
    await logEvent({ userId: uid, action: 'update', target: `sales_invoice:${invId}`, detail: { moved_to_promo: true, quote_no: out.quote_no } });
    try { await recomputeCustomer(out.customer_id); } catch (e) { req.log.warn({ err: e }, 'exclusivity recompute'); }
    return out;
  });
}
