// =====================================================================
// Refatrix ERP · salesAnalysisRoutes.js (2026-12-31 · 영업 › 판매분석)
//   GET /api/sales-analysis — 판매 줄(인보이스 × 제품) · 제품(적용차종 · 가용재고) · 고객 · 못 판/견적만 이력.
//   순수 읽기(쓰기 없음 · 마이그레이션 없음). 범위 · 권한은 src/salesAnalysis.js.
//   매출 = 발행(posted) · 미삭제 인보이스 줄 금액(IVA 제외) — 매출총이익 화면과 같은 기준.
//   가용재고 = 현재고 − 살아 있는 견적 예약 — 견적 화면 Disponible 과 같은 기준.
// =====================================================================
import { gzipSync } from 'node:zlib';
import { query } from '../db.js';
import { authGuard } from '../middleware/authGuard.js';
import { mxToday } from '../priceMaster.js';
import { monthKeys, pairCode } from '../salesTrend.js';
import { ACTIVE_RESERVATION_SQL } from '../reservations.js';
import { ANALYSIS_MONTHS, QUOTE_MONTHS, REBUY_MONTHS, ANA_CATS, anaCat, canOpen, analysisTeams, canMargin, buildVehicles } from '../salesAnalysis.js';

const r2 = (v) => Math.round((Number(v || 0) + Number.EPSILON) * 100) / 100;

export default async function salesAnalysisRoutes(app) {
  const gate = { preHandler: [authGuard, async (req, reply) => {
    if (!canOpen(req.ctx.perm, req.ctx.isRegistered)) return reply.code(403).send({ error: 'forbidden', page: 'sales' });
  }] };

  app.get('/api/sales-analysis', gate, async (req, reply) => {
    const { perm, isRegistered } = req.ctx;
    const teams = analysisTeams(perm), margin = canMargin(perm, isRegistered);
    const today = mxToday(), months = monthKeys(today.slice(0, 7), ANALYSIS_MONTHS);
    const from = months[0] + '-01', qFrom = months[ANALYSIS_MONTHS - QUOTE_MONTHS] + '-01';
    const team = (n) => (teams === null ? '' : ` AND c.team_id = ANY($${n}::bigint[])`);
    const args = (...a) => (teams === null ? a : [...a, teams]);

    const [sales, lost, quoted, prods] = await Promise.all([
      query(`SELECT si.id AS inv_id, to_char(si.inv_date,'YYYY-MM-DD') AS d, COALESCE(si.folio_no, si.sat_no) AS no,
                    si.customer_id, sil.product_id, SUM(sil.qty) AS qty, SUM(sil.line_amount_mxn) AS amt,
                    SUM(COALESCE(sil.cogs_mxn, sil.qty * sil.applied_unit_cost, 0)) AS cost
               FROM sales_invoice_lines sil
               JOIN sales_invoices si ON si.id = sil.invoice_id
               JOIN customers c ON c.id = si.customer_id
              WHERE si.status = 'posted' AND si.deleted_at IS NULL
                AND si.inv_date >= $1::date AND si.inv_date <= $2::date${team(3)}
              GROUP BY si.id, si.inv_date, si.folio_no, si.sat_no, si.customer_id, sil.product_id
              ORDER BY si.inv_date, si.id`, args(from, today)),
      // 못 판 수량 = 미해소 부족분(취소 제외)
      query(`SELECT sh.customer_id, sh.product_id, SUM(sh.shortage_qty - sh.resolved_qty) AS qty,
                    to_char(MAX(sh.occurred_at),'YYYY-MM-DD') AS d
               FROM stock_shortages sh JOIN customers c ON c.id = sh.customer_id
              WHERE sh.status = 'open' AND sh.shortage_qty > sh.resolved_qty
                AND sh.occurred_at >= $1::date${team(2)}
              GROUP BY sh.customer_id, sh.product_id`, args(from)),
      // 매출로 이어지지 않은 견적(작성중 · 확정 · 만료). live = 지금 예약이 살아 있는 견적
      query(`SELECT q.customer_id, ql.product_id, SUM(ql.qty) AS qty, to_char(MAX(q.quote_date),'YYYY-MM-DD') AS d,
                    MAX(CASE WHEN ${ACTIVE_RESERVATION_SQL} THEN 1 ELSE 0 END) AS live
               FROM quote_lines ql JOIN quotes q ON q.id = ql.quote_id JOIN customers c ON c.id = q.customer_id
              WHERE q.deleted_at IS NULL AND q.invoice_id IS NULL AND q.status IN ('draft','confirmed','expired')
                AND ql.product_id IS NOT NULL AND ql.qty > 0 AND q.quote_date >= $1::date${team(2)}
              GROUP BY q.customer_id, ql.product_id`, args(qFrom)),
      query(`SELECT p.id, p.code, p.name, p.is_active, (p.deleted_at IS NOT NULL) AS deleted, COALESCE(p.stock_qty,0) AS stock,
                    COALESCE(rs.qty,0) AS reserved, COALESCE(inc.incoming_qty,0) AS incoming, inc.incoming_eta::text AS eta,
                    (SELECT string_agg(sc.syd_code, ' · ' ORDER BY sc.syd_code) FROM product_syd_codes sc WHERE sc.product_id = p.id) AS syd
               FROM products p
               LEFT JOIN (SELECT ql.product_id, SUM(ql.reserved_qty) AS qty
                            FROM quote_lines ql JOIN quotes q ON q.id = ql.quote_id
                           WHERE ql.product_id IS NOT NULL AND ${ACTIVE_RESERVATION_SQL}
                           GROUP BY ql.product_id) rs ON rs.product_id = p.id
               LEFT JOIN v_incoming_stock inc ON inc.product_id = p.id
              ORDER BY p.code`),
    ]);

    // 제품 — 판매 · 재고 · 운송중 · 못 판/견적 이력 중 하나라도 있는 것만(전 카탈로그 1만+ 를 다 보내지 않는다)
    const used = new Set([...sales.rows, ...lost.rows, ...quoted.rows].map((r) => Number(r.product_id)));
    const plist = prods.rows.filter((p) => used.has(Number(p.id)) || (!p.deleted && (Number(p.stock) > 0 || Number(p.incoming) > 0)));
    const ids = plist.map((p) => Number(p.id));
    const { vehicles, apps } = buildVehicles(ids.length ? (await query(
      `SELECT product_id, maker, model, year_from, year_to FROM product_applications
        WHERE product_id = ANY($1::bigint[]) AND model IS NOT NULL AND model <> '' ORDER BY id`, [ids])).rows : []);
    const pix = new Map(ids.map((id, i) => [id, i]));
    const codeIx = new Map(plist.map((p, i) => [String(p.code || '').trim().toUpperCase(), i]));
    const products = plist.map((p) => {
      const pc = pairCode(p.code);
      return { code: p.code, name: p.name || '', syd: p.syd || '', cat: anaCat(p.name, p.code),
        off: p.deleted || p.is_active === false ? 1 : 0,
        av: Math.max(0, r2(Number(p.stock) - Number(p.reserved))), inc: r2(p.incoming), eta: p.eta || null,
        pair: pc && codeIx.has(pc) ? codeIx.get(pc) : -1, apps: apps.get(Number(p.id)) || [] };
    });

    // 고객 — 판매 · 부족 · 견적에 나온 고객만
    const cids = [...new Set([...sales.rows, ...lost.rows, ...quoted.rows].map((r) => Number(r.customer_id)))];
    const crow = cids.length ? (await query(
      `SELECT c.id, c.name, u.name AS rep, (c.deleted_at IS NOT NULL) AS deleted
         FROM customers c LEFT JOIN users u ON u.id = c.owner_id WHERE c.id = ANY($1::bigint[]) ORDER BY c.name, c.id`, [cids])).rows : [];
    const cix = new Map(crow.map((c, i) => [Number(c.id), i]));
    const customers = crow.map((c) => ({ id: Number(c.id), name: c.name, rep: c.rep || '', off: c.deleted ? 1 : 0 }));

    const invoices = [], iix = new Map(), lines = [];
    for (const r of sales.rows) {
      const k = Number(r.inv_id);
      if (!iix.has(k)) { iix.set(k, invoices.length); invoices.push([r.d, cix.get(Number(r.customer_id)), r.no || '']); }
      const l = [iix.get(k), pix.get(Number(r.product_id)), Number(r.qty) || 0, r2(r.amt)];
      if (margin) l.push(r2(r.cost));                       // 권한 없으면 원가를 아예 보내지 않는다
      lines.push(l);
    }
    const dem = (rows, live) => rows.map((r) => [cix.get(Number(r.customer_id)), pix.get(Number(r.product_id)), Number(r.qty) || 0, r.d, ...(live ? [Number(r.live) || 0] : [])]);

    const body = { today, months, rebuy_months: REBUY_MONTHS, quote_months: QUOTE_MONTHS, scope: teams === null ? 'all' : 'team', margin,
      cats: ANA_CATS, vehicles, products, customers, invoices, lines, lost: dem(lost.rows), quoted: dem(quoted.rows, true) };
    if (/\bgzip\b/.test(String(req.headers['accept-encoding'] || ''))) {
      return reply.header('Content-Encoding', 'gzip').header('Vary', 'Accept-Encoding')
        .type('application/json; charset=utf-8').send(gzipSync(Buffer.from(JSON.stringify(body)), { level: 6 }));
    }
    return body;
  });
}
