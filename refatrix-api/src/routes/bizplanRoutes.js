// =====================================================================
// Refatrix ERP · bizplanRoutes.js (2026-12-19 · 일정 › 사업계획)
//   연도별 매출계획: 영업사원 × 고객 × 품목 × 월 수량 + 품목 외 추가판매, 디렉터 목표·할당률·가정값.
//   권한(디렉터 결정 2026-12-19):
//     - 디렉터: 전체 읽기·쓰기 (영업사원 대신 입력 가능, 목표·할당률·가정값·확정)
//     - 영업사원(bizplan_reps 에 등록된 사용자): 본인 고객 행만 쓰기 · 모든 영업사원 계획 읽기
//     - 그 외 직원: 읽기만
//     - 직원에게 디렉터 가정값(params)·시나리오·월 할당률 원본·남의 할당률은 내려주지 않는다.
//   계획 할인율·외상일은 customers 마스터에 반영하지 않는다(계획용 값).
//   디렉터 의지치(0405, kind='will'): 디렉터만 입력 · 고객 + 월별 금액(extra) · 영업사원 할당 목표와 별개.
//     직원에게는 will_flags.staff 가 켜졌을 때만 금액을 내려주고, 꺼져 있으면 고객 id 만(중복 선택 방지용).
// =====================================================================
import { query, withTx } from '../db.js';
import { authGuard } from '../middleware/authGuard.js';
import { partKind } from '../salesTrend.js';
import { buildMemoPrompt, parseMemoSummary, callMemoAi, MEMO_MAX_TOTAL, buildMemoTranslatePrompt, buildActionsTranslatePrompt, parseActionsTranslation, buildDaySummaryPrompt, parseDaySummary, DAY_MAX_TOTAL } from '../bizplanMemoAi.js';

const LEVELS = new Set(['', 'Platino', 'Oro', 'Plata', 'Bronce', 'Otro']);
const MAX_ITEMS = 300;
const isDir = (req) => req.ctx?.perm?.role === 'director';
// 1221u: socio(파트너)는 디렉터 화면을 그대로 본다 — 읽기 전용(쓰기는 여전히 디렉터만)
const isSocio = (req) => req.ctx?.perm?.role === 'socio';
const canViewAll = (req) => isDir(req) || isSocio(req);
const me = (req) => Number(req.user?.sub);

// 배포 확인용: GET /api/bizplan/2027/version 응답의 build 값
const BIZPLAN_API_BUILD = 'bizplan-api-1228f-fac';
class Bad extends Error { constructor(msg, code = 400, extra = {}) { super(msg); this.code = code; this.extra = extra; } }

export function parseYear(v) {
  const y = Number(v);
  if (!Number.isInteger(y) || y < 2026 || y > 2035) throw new Bad('bad_year');
  return y;
}
export function num12(a, { int = false, max = 1e10, dp = 2 } = {}) {
  if (!Array.isArray(a) || a.length !== 12) throw new Bad('bad_months');
  return a.map((v) => {
    const x = Number(v === '' || v == null ? 0 : v);
    if (!Number.isFinite(x) || x < 0 || x > max) throw new Bad('bad_number');
    const f = 10 ** dp;
    return int ? Math.round(x) : Math.round(x * f) / f;
  });
}
export function cleanItems(a) {
  if (!Array.isArray(a)) throw new Bad('bad_items');
  if (a.length > MAX_ITEMS) throw new Bad('too_many_items');
  return a.map((it) => {
    const code = String(it?.code ?? '').trim().toUpperCase().slice(0, 60);
    const out = { code, qty: num12(it?.qty ?? Array(12).fill(0), { int: true, max: 1e7 }) };
    if (it && it.list != null && it.list !== '') {
      const l = Number(it.list);
      if (!Number.isFinite(l) || l < 0 || l > 1e8) throw new Bad('bad_list');
      out.list = Math.round(l * 100) / 100;
    }
    // 1227m: 품목 × 월 메모 (빈 것만이면 저장하지 않음)
    if (Array.isArray(it?.notes)) {
      const n = Array.from({ length: 12 }, (_, i) => String(it.notes[i] ?? '').replace(/\r/g, '').slice(0, 300).trim());
      if (n.some(Boolean)) out.notes = n;
    }
    return out;
  });
}
function clampNum(v, lo, hi, def) {
  const x = Number(v);
  return Number.isFinite(x) ? Math.min(hi, Math.max(lo, x)) : def;
}

// 앱 문자열 "NISSAN March 2011-2025 // NISSAN V-Drive 2020-2025" → [{t, y1, y2}]
export function parseApps(app) {
  return String(app || '').split('//').map((s) => s.trim()).filter(Boolean).map((t) => {
    const m = t.match(/(\d{4})\s*-\s*(\d{4})/);
    return { t, y1: m ? +m[1] : 0, y2: m ? +m[2] : 9999 };
  });
}
const norm = (t) => String(t || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[-_,]/g, ' ');
export function splitQuery(q) {
  const tk = norm(q).split(/\s+/).filter(Boolean);
  let yr = null; const tx = [];
  for (const t of tk) {
    if (/^\d{4}$/.test(t) && +t > 1950 && +t < 2040) yr = +t;
    else if (/^\d{2}$/.test(t) && tx.length) yr = +t > 40 ? 1900 + +t : 2000 + +t;
    else tx.push(t);
  }
  return { tx, yr };
}
const CAT_ORDER = ['horquilla', 'rotula', 'terminal exterior', 'terminal interior', 'barra', 'tornillo estabilizador', 'stabilizer', 'base de amortiguador', 'buje'];
const catRank = (name) => { const n = norm(name); const i = CAT_ORDER.findIndex((c) => n.startsWith(c)); return i < 0 ? 99 : i; };

const UNACC = (col) => `translate(lower(COALESCE(${col},'')), 'áéíóúüñ-_,', 'aeiouun   ')`;
const PRODUCT_COLS = `p.id, p.code, p.name, p.app, p.list_price, p.stock_qty, p.avg_cost,
  COALESCE(inc.incoming_qty,0) AS incoming_qty, inc.incoming_eta::text AS incoming_eta,
  (SELECT string_agg(sc.syd_code, ' · ' ORDER BY sc.syd_code) FROM product_syd_codes sc WHERE sc.product_id = p.id) AS syd,
  GREATEST(COALESCE(bo.backorder,0) - COALESCE(inc.incoming_qty,0), 0) AS ordered_qty, bo.first_order::text AS first_order`;
// 구매 등록(발주) 중 아직 선적에 안 담긴 잔량 = backorder − 운송 중 (구매 › 입고 예정 화면과 같은 계산)
const BO_JOIN = `LEFT JOIN (SELECT l.product_id, SUM(l.qty - l.received_qty) AS backorder, MIN(po.order_date) AS first_order
    FROM purchase_order_lines l JOIN purchase_orders po ON po.id = l.po_id
   WHERE po.deleted_at IS NULL AND po.status <> 'cancelled' AND l.product_id IS NOT NULL AND (l.qty - l.received_qty) > 0
   GROUP BY l.product_id) bo ON bo.product_id = p.id`;
function productOut(r, via) {
  return {
    code: r.code, name: r.name || '', app: r.app || '', syd: r.syd || '',
    list: Number(r.list_price) || 0, stock: Number(r.stock_qty) || 0, cost: Number(r.avg_cost) || 0,
    incoming: Number(r.incoming_qty) || 0, eta: r.incoming_eta || null, via: via || 'CTR',
    ordered: Number(r.ordered_qty) || 0, first_order: r.first_order || null,
  };
}

async function planRow(year) {
  const r = (await query(`SELECT * FROM bizplan_plans WHERE year = $1`, [year])).rows[0];
  return r || { year, dir_total: 0, dir_pct: [], rep_alloc: {}, params: {}, scenario: {}, will_flags: {}, confirmed_at: null, updated_at: null };
}
async function repIds(year) {
  return new Set((await query(`SELECT user_id FROM bizplan_reps WHERE year = $1`, [year])).rows.map((r) => Number(r.user_id)));
}
export function willFlags(v) {
  const o = v && typeof v === 'object' ? v : {};
  return { staff: o.staff === true, scen: o.scen !== false, purchase: o.purchase !== false };
}
function custOut(r) {
  return {
    id: Number(r.id), kind: r.kind || 'rep', rep_id: Number(r.rep_id), customer_id: r.customer_id == null ? null : Number(r.customer_id),
    tmp_no: r.tmp_no == null ? null : Number(r.tmp_no), note: r.note || '', level: r.level || '',
    discount: Number(r.discount) || 0, pay_days: Number(r.pay_days) || 0,
    items: Array.isArray(r.items) ? r.items : [], extra: Array.isArray(r.extra) ? r.extra : Array(12).fill(0),
    extra_notes: notes12(r.extra_notes),
    actions: actions12(r.actions),
    extra_notes_meta: notesMeta12(r.extra_notes_meta),
    updated_at: r.updated_at,
  };
}
// 0408: 월별 액션 플랜 — 12칸, 칸마다 최대 8개 {m: 메뉴ID, n: 메모 200자}
export function actions12(v) {
  const a = Array.isArray(v) ? v : [];
  return Array.from({ length: 12 }, (_, i) => {
    const c = Array.isArray(a[i]) ? a[i] : [];
    const out = [], seen = new Set();
    for (const x of c) {
      const m = String((x && x.m) ?? '').trim().slice(0, 40);
      if (!/^[A-Za-z0-9_-]{1,40}$/.test(m) || seen.has(m)) continue;
      seen.add(m);
      const o = { m, n: String((x && x.n) ?? '').replace(/\r\n?/g, '\n').trim().slice(0, 200) };
      const by = Number(x && x.by);
      if (Number.isInteger(by) && by > 0) { o.by = by; o.by_name = String(x.by_name ?? '').slice(0, 60); o.at = String(x.at ?? '').slice(0, 40); }
      out.push(o);
      if (out.length >= 8) break;
    }
    return out;
  });
}
// 1226a: 작성자·시각 도장 — 바뀐 칸·항목에만 새 도장, 그대로인 것은 이전 도장 유지(클라이언트가 보낸 도장은 믿지 않음)
export function notesMeta12(v) {
  const a = Array.isArray(v) ? v : [];
  return Array.from({ length: 12 }, (_, i) => {
    const x = a[i];
    const by = Number(x && x.by);
    return Number.isInteger(by) && by > 0 ? { by, by_name: String(x.by_name ?? '').slice(0, 60), at: String(x.at ?? '').slice(0, 40) } : null;
  });
}
export function stampNotes(oldNotes, oldMeta, newNotes, who) {
  const o = Array.isArray(oldNotes) ? oldNotes : [], om = notesMeta12(oldMeta);
  return newNotes.map((t, i) => (String(t || '') === String(o[i] ?? '') ? om[i] : (String(t || '').trim() ? { ...who } : null)));
}
export function stampActions(oldActs, newActs, who) {
  const o = Array.isArray(oldActs) ? oldActs : [];
  return newActs.map((cell, i) => cell.map((x) => {
    const prev = (Array.isArray(o[i]) ? o[i] : []).find((p) => p && p.m === x.m);
    const base = { m: x.m, n: x.n };
    if (prev && String(prev.n ?? '') === x.n && Number(prev.by) > 0) return { ...base, by: Number(prev.by), by_name: String(prev.by_name ?? ''), at: String(prev.at ?? '') };
    return { ...base, ...who };
  }));
}
// 0408: 디렉터의 메뉴 설정 — 기본 메뉴 수정(같은 id로 덮어씀)·삭제({id,del:true})·추가, 최대 120개
export function cleanMenu(v) {
  const a = Array.isArray(v) ? v : [], out = [], seen = new Set();
  for (const x of a) {
    if (!x || typeof x !== 'object') continue;
    const id = String(x.id ?? '').trim().slice(0, 40), t = ['def', 'kit', 'new'].includes(x.t) ? x.t : null;
    const es = String(x.es ?? '').trim().slice(0, 160), ko = String(x.ko ?? '').trim().slice(0, 160);
    if (!/^[A-Za-z0-9_-]{1,40}$/.test(id) || seen.has(id)) continue;
    // 기본 메뉴 삭제 표시: {id, del:true}
    if (x.del === true) { seen.add(id); out.push({ id, del: true }); if (out.length >= 120) break; continue; }
    if (!t || (!es && !ko)) continue;
    seen.add(id); const res = String(x.res ?? '').trim().slice(0, 160), rko = String(x.rko ?? '').trim().slice(0, 160);
    const o = { id, t, es: es || ko, ko: ko || es, res: res || rko, rko: rko || res };
    const by = Number(x.by);
    if (Number.isInteger(by) && by > 0) { o.by = by; o.by_name = String(x.by_name ?? '').trim().slice(0, 60); }
    out.push(o);
    if (out.length >= 120) break;
  }
  return out;
}
// 0407: 「Venta adicional」 월별 활동 — 12칸 문자열, 칸당 300자
export function notes12(v) {
  const a = Array.isArray(v) ? v : [];
  return Array.from({ length: 12 }, (_, i) => String(a[i] ?? '').replace(/\r\n?/g, '\n').trim().slice(0, 300));
}
// 금액이 있는데 활동이 빈 달 [{id, rep_id, month}]
export function missingActivities(rows) {
  const out = [];
  for (const r of rows) {
    if ((r.kind || 'rep') !== 'rep') continue;
    const ex = Array.isArray(r.extra) ? r.extra : [], nt = notes12(r.extra_notes);
    for (let i = 0; i < 12; i++) if ((Number(ex[i]) || 0) > 0 && !nt[i]) out.push({ id: Number(r.id), rep_id: Number(r.rep_id), month: i + 1 });
  }
  return out;
}
// 1221h: 전년도 월별 실제 매출(인보이스 발행 월, IVA 제외 · 매출총이익 화면과 같은 기준)
export function prevSalesFrom(rows, year) {
  const monthly = Array(12).fill(0);
  for (const r of rows) {
    const [y, m] = String(r.ym || '').split('-').map(Number);
    if (y === year && m >= 1 && m <= 12) monthly[m - 1] = Math.round((Number(r.revenue) || 0) * 100) / 100;
  }
  return monthly;
}
async function prevSales(year) {
  try {
    const r = await query(`SELECT to_char(si.inv_date,'YYYY-MM') AS ym, SUM(sil.line_amount_mxn) AS revenue, max(si.inv_date) AS last
                             FROM sales_invoice_lines sil JOIN sales_invoices si ON si.id = sil.invoice_id
                            WHERE si.status = 'posted' AND si.deleted_at IS NULL
                              AND si.inv_date >= make_date($1,1,1) AND si.inv_date < make_date($1 + 1,1,1)
                            GROUP BY 1`, [year]);
    const last = r.rows.reduce((a, x) => (x.last && (!a || new Date(x.last) > a) ? new Date(x.last) : a), null);
    return { year, monthly: prevSalesFrom(r.rows, year), through: last ? last.toISOString().slice(0, 10) : null };
  } catch (e) {
    return { year, monthly: Array(12).fill(0), through: null, error: 'unavailable' };
  }
}
// 1221j: 재고 vs 계획 — 6대 카테고리별 재고 수량 상위 N (재고 + 운송 중)
export const STOCK_CATS = [
  { key: 'HORQUILLA', es: 'Horquilla' }, { key: 'RÓTULA', es: 'Rótula' },
  { key: 'TERMINAL EXTERIOR', es: 'Terminal exterior' }, { key: 'TERMINAL INTERIOR', es: 'Terminal interior' },
  { key: 'TORNILLO ESTABILIZADOR', es: 'Tornillo estabilizador' }, { key: 'BUJE', es: 'Buje' },
];
export function topByCat(rows, per = 10) {
  const out = STOCK_CATS.map((c) => ({ ...c, items: [] }));
  const at = new Map(out.map((c) => [c.key, c]));
  for (const r of rows) {
    const k = partKind(r.name, r.code); const c = at.get(k);
    if (c) c.items.push(r);
  }
  for (const c of out) {
    c.items.sort((a, b) => (Number(b.stock_qty) || 0) - (Number(a.stock_qty) || 0) || String(a.code).localeCompare(String(b.code)));
    c.items = c.items.slice(0, per).map((r) => productOut(r));
  }
  return out;
}
// 1221t: PSI 입고 일정 — 운송 중은 ETA 월, 구매 등록(선적 전)은 참조번호 규칙에 따른 월
//   기본: 도착일이 없는 구매 등록분은 3월 / 참조번호 100RA26L… 은 4월 (생산 일정)
//   운송 중 수량은 발주(PO) 라인을 오래된 순서로 먼저 채운 것으로 보고(FIFO), 남은 수량만 선적 전으로 본다.
export const PO_NO_ETA_MONTH = 4;   // 1222g: 도착일 없는 구매 등록분 → 4월 (디렉터 지시 2026-12-22)
export const PO_REF_RULES = [{ re: /^100RA26L/i, month: 3, label: '100RA26L' }];   // 1222g: 100RA26L 생산 2건 → 3월
export function scheduleArrivals({ shipments = [], poLines = [], year }) {
  const out = {};
  const push = (code, e) => { (out[code] = out[code] || []).push(e); };
  const ym = (m) => `${year}-${String(m).padStart(2, '0')}`;
  const inc = {};
  for (const r of shipments) {
    const q = Number(r.qty) || 0; if (!q) continue;
    inc[r.product_id] = (inc[r.product_id] || 0) + q;
    let when = ym(1);
    if (r.eta) { const [y, m] = String(r.eta).slice(0, 10).split('-').map(Number); if (y > year || (y === year && m > 1)) when = `${y}-${String(m).padStart(2, '0')}`; }
    push(r.code, { ym: when, qty: q, src: 'transit', eta: r.eta ? String(r.eta).slice(0, 10) : null });
  }
  const byProd = {};
  for (const l of poLines) (byProd[l.product_id] = byProd[l.product_id] || []).push(l);
  for (const [pid, lines] of Object.entries(byProd)) {
    lines.sort((a, b) => String(a.order_date || '').localeCompare(String(b.order_date || '')) || String(a.ref || '').localeCompare(String(b.ref || '')));
    let rem = inc[pid] || 0;
    for (const l of lines) {
      const open = Number(l.open) || 0; const take = Math.min(open, rem); rem -= take; const left = open - take;
      if (left <= 0) continue;
      const rule = PO_REF_RULES.find((x) => x.re.test(String(l.ref || '')));
      push(l.code, { ym: ym(rule ? rule.month : PO_NO_ETA_MONTH), qty: left, src: 'po', ref: l.ref || null, rule: rule ? rule.label : 'sin_fecha' });
    }
  }
  for (const k of Object.keys(out)) {
    const m = new Map();
    for (const e of out[k]) { const key = e.ym + '|' + e.src + '|' + (e.ref || e.eta || ''); const cur = m.get(key); if (cur) cur.qty += e.qty; else m.set(key, { ...e }); }
    out[k] = [...m.values()].sort((a, b) => a.ym.localeCompare(b.ym));
  }
  return out;
}
function noteOut(r) {
  return { id: Number(r.id), month: Number(r.month), body: r.body, author_id: Number(r.created_by), author: r.author || '',
    created_at: r.created_at, updated_at: r.updated_at };
}
export function cleanNote(v) {
  const t = String(v ?? '').replace(/\r\n?/g, '\n').trim();
  if (!t) throw new Bad('empty_note');
  if (t.length > 500) throw new Bad('note_too_long');
  return t;
}
async function touchPlan(client, year, uid) {
  await client.query(`INSERT INTO bizplan_plans (year, updated_by) VALUES ($1,$2)
    ON CONFLICT (year) DO UPDATE SET updated_at = now(), updated_by = EXCLUDED.updated_by`, [year, uid]);
}

export default async function bizplanRoutes(app) {
  const gate = { preHandler: [authGuard] };
  const wrap = (fn) => async (req, reply) => {
    try { return await fn(req, reply); }
    catch (e) {
      if (e instanceof Bad) return reply.code(e.code).send({ error: e.message, ...e.extra });
      if (e && e.code === '23505') return reply.code(409).send({ error: 'customer_taken' });
      throw e;
    }
  };
  const dirOnly = (req) => { if (!isDir(req)) throw new Bad('director_only', 403); };
  // 1228f: 회의 진행자(디렉터가 지정) — 전체 보기 + 모든 고객의 메모·활동·액션 쓰기
  const facOf = async (year) => new Set(((await query(`SELECT facilitators FROM bizplan_plans WHERE year=$1`, [year])).rows[0]?.facilitators || []).map(Number));
  const isFac = async (req, year) => !isDir(req) && (await facOf(year)).has(me(req));
  const viewAll = async (req, year) => canViewAll(req) || (await isFac(req, year));

  // 전체 상태 — 계획 · 영업사원 · 고객 행 (직원은 디렉터 가정값 제외)
  // 1227d: 계획 진단(세부) — 그해 실제 매출(ERP 게시 송장, IVA 제외 소계)을 월별로: 회사 · 고객별 · 판매자별 · 판매자별 계획 밖 고객.
  //   판매자 = 송장의 seller_id, 없으면 owner_id. 디렉터·socio만 전부, 영업사원은 자기 것만.
  app.get('/api/bizplan/:year/actuals', gate, wrap(async (req) => {
    const year = Number(req.params.year); if (!Number.isInteger(year) || year < 2020 || year > 2100) throw new Bad('bad_year');
    const all = await viewAll(req, year), uid = me(req);
    const planned = new Set((await query(`SELECT DISTINCT customer_id FROM bizplan_customers WHERE year=$1 AND deleted_at IS NULL AND customer_id IS NOT NULL`, [year])).rows.map((r) => Number(r.customer_id)));
    const rows = (await query(`SELECT i.customer_id, COALESCE(i.seller_id, i.owner_id) AS seller, EXTRACT(MONTH FROM i.inv_date)::int AS m, SUM(i.subtotal_mxn) AS a
                                 FROM sales_invoices i JOIN customers c ON c.id=i.customer_id
                                WHERE i.status='posted' AND c.deleted_at IS NULL AND i.inv_date >= make_date($1,1,1) AND i.inv_date < make_date($1+1,1,1)
                                GROUP BY 1,2,3`, [year])).rows;
    const z = () => Array(12).fill(0), add = (o, k, m, v) => { (o[k] = o[k] || z())[m] += v; };
    const monthly = z(), byCust = {}, bySeller = {}, unplanned = {};
    for (const r of rows) {
      const m = Number(r.m) - 1, v = Number(r.a) || 0, cid = Number(r.customer_id), sl = r.seller == null ? 'none' : Number(r.seller);
      if (m < 0 || m > 11) continue;
      monthly[m] += v; add(byCust, cid, m, v); add(bySeller, sl, m, v);
      if (!planned.has(cid)) add(unplanned, sl, m, v);
    }
    const rd = (o) => Object.fromEntries(Object.entries(o).map(([k, a]) => [k, a.map((v) => Math.round(v * 100) / 100)]));
    const teams = {};
    for (const u of (await query(`SELECT u.id, u.team_id, t.name FROM users u LEFT JOIN sales_teams t ON t.id=u.team_id WHERE u.team_id IS NOT NULL`)).rows) teams[Number(u.id)] = { id: Number(u.team_id), name: u.name };
    const now = (await query(`SELECT to_char(now() AT TIME ZONE 'America/Monterrey','YYYY-MM-DD HH24:MI') AS t`)).rows[0].t;
    if (!all) {
      const mineCust = new Set((await query(`SELECT customer_id FROM bizplan_customers WHERE year=$1 AND rep_id=$2 AND deleted_at IS NULL AND customer_id IS NOT NULL`, [year, uid])).rows.map((r) => Number(r.customer_id)));
      return { year, as_of: now, scope: 'mine', by_customer: rd(Object.fromEntries(Object.entries(byCust).filter(([k]) => mineCust.has(Number(k))))),
        by_seller: rd(bySeller[uid] ? { [uid]: bySeller[uid] } : {}), unplanned: rd(unplanned[uid] ? { [uid]: unplanned[uid] } : {}), teams: teams[uid] ? { [uid]: teams[uid] } : {} };
    }
    return { year, as_of: now, scope: 'all', monthly: monthly.map((v) => Math.round(v * 100) / 100), by_customer: rd(byCust), by_seller: rd(bySeller), unplanned: rd(unplanned), teams };
  }));

  // 1226i: ERP 인트로(1월 1~14일) — 확정된 사업계획 대비 이번 달 매출 진척도. 로그인한 모두가 본다.
  app.get('/api/bizplan/:year/intro', gate, wrap(async (req) => {
    const year = Number(req.params.year); if (!Number.isInteger(year) || year < 2020 || year > 2100) throw new Bad('bad_year');
    const plan = (await query(`SELECT * FROM bizplan_plans WHERE year=$1`, [year])).rows[0] || {};
    const base = { build: BIZPLAN_API_BUILD, year, me: { id: me(req) }, confirmed: !!plan.confirmed_at, confirmed_at: plan.confirmed_at || null };
    if (!plan.confirmed_at) return base;
    const t = (await query(`SELECT to_char((now() AT TIME ZONE 'America/Monterrey')::date,'YYYY-MM-DD') AS d`)).rows[0].d;
    const [ty, tm, td] = t.split('-').map(Number);
    const inYear = ty === year, m = inYear ? tm - 1 : 0, ym = `${year}-${String(m + 1).padStart(2, '0')}`;
    const days = new Date(Date.UTC(year, m + 1, 0)).getUTCDate();
    // 지난 날 = 어제까지(오늘 송장은 아직 들어오는 중) — 1일에는 0
    const day = inYear ? td - 1 : (ty > year ? days : 0);
    let reps = Array.isArray(plan.targets_sync?.reps) ? plan.targets_sync.reps : null;
    if (!reps) {
      const rows = (await query(`SELECT id, rep_id, kind, customer_id, discount, items, extra FROM bizplan_customers WHERE year=$1 AND deleted_at IS NULL AND COALESCE(kind,'rep')='rep'`, [year])).rows;
      const mo = await rowMonthsFn({ query: (q, p) => query(q, p) }, rows, null), by = {};
      for (const r of rows) { const u = Number(r.rep_id); by[u] = (by[u] || Array(12).fill(0)).map((v, i) => v + mo(r)[i]); }
      reps = Object.entries(by).map(([u, months]) => ({ uid: Number(u), months }));
    }
    const ids = reps.map((r) => Number(r.uid));
    const names = {};
    if (ids.length) for (const u of (await query(`SELECT id, name FROM users WHERE id=ANY($1)`, [ids])).rows) names[Number(u.id)] = u.name;
    const act = {};
    for (const a of (await query(`SELECT COALESCE(i.seller_id, i.owner_id) AS uid, COALESCE(SUM(i.subtotal_mxn),0) AS a FROM sales_invoices i JOIN customers c ON c.id=i.customer_id
                                    WHERE i.status='posted' AND to_char(i.inv_date,'YYYY-MM')=$1 AND c.deleted_at IS NULL GROUP BY 1`, [ym])).rows) act[a.uid == null ? 'none' : Number(a.uid)] = Number(a.a);
    const companyActual = Object.values(act).reduce((x, y) => x + y, 0);
    let target = Number((await query(`SELECT COALESCE(amount,0) AS a FROM monthly_targets WHERE ym=$1`, [ym])).rows[0]?.a || 0);
    const repOut = reps.map((r) => ({ uid: Number(r.uid), name: names[Number(r.uid)] || r.name || '', plan: Math.round(Number(r.months?.[m]) || 0), actual: Math.round(act[Number(r.uid)] || 0) }))
      .filter((r) => r.plan > 0 || r.actual > 0).sort((a, b) => b.plan - a.plan);
    const teamPlan = repOut.reduce((x, r) => x + r.plan, 0), teamActual = repOut.reduce((x, r) => x + r.actual, 0);
    if (!target) target = teamPlan;
    return { ...base, as_of: t, ym, month: m + 1, day, days, elapsed_pct: Math.round(day / days * 100),
      company: { target: Math.round(target), actual: Math.round(companyActual) }, team: { plan: teamPlan, actual: teamActual }, reps: repOut };
  }));

  app.get('/api/bizplan/:year', gate, wrap(async (req) => {
    const year = parseYear(req.params.year);
    const [plan, reps, custs, notes, prev] = await Promise.all([
      planRow(year),
      query(`SELECT r.user_id, r.color, r.sort, u.name FROM bizplan_reps r JOIN users u ON u.id = r.user_id
              WHERE r.year = $1 ORDER BY r.sort, u.name`, [year]),
      query(`SELECT * FROM bizplan_customers WHERE year = $1 AND deleted_at IS NULL ORDER BY id`, [year]),
      query(`SELECT n.id, n.month, n.body, n.created_by, n.created_at, n.updated_at, u.name AS author
               FROM bizplan_notes n JOIN users u ON u.id = n.created_by
              WHERE n.year = $1 AND n.deleted_at IS NULL ORDER BY n.month, n.created_at, n.id`, [year]),
      prevSales(year - 1),
    ]);
    const uid = me(req), fac = await isFac(req, year), dir = canViewAll(req) || fac;
    const repList = reps.rows.map((r) => ({ user_id: Number(r.user_id), name: r.name, color: r.color || null }));
    const pct = Array.isArray(plan.dir_pct) && plan.dir_pct.length === 12 ? plan.dir_pct.map(Number) : Array(12).fill(100 / 12);
    const total = Number(plan.dir_total) || 0;
    const company = pct.map((p) => Math.round(total * p) / 100);
    const alloc = plan.rep_alloc || {};
    const wf = willFlags(plan.will_flags);
    const planOut = dir
      ? { year, dir_total: total, dir_pct: pct, rep_alloc: alloc, params: plan.params || {}, scenario: plan.scenario || {}, will_flags: wf, confirmed_at: plan.confirmed_at, company_monthly: company, action_menu: cleanMenu(plan.action_menu), targets_sync: plan.targets_sync || null, facilitators: (plan.facilitators || []).map(Number) }
      : { year, company_monthly: company, my_pct: alloc[String(uid)] != null ? Number(alloc[String(uid)]) : null, will_flags: { staff: wf.staff }, confirmed_at: plan.confirmed_at, action_menu: cleanMenu(plan.action_menu) };
    const all = custs.rows.map(custOut);
    const showWill = dir || wf.staff;
    const customers = showWill ? all : all.filter((c) => c.kind !== 'will');
    const will_taken = showWill ? [] : all.filter((c) => c.kind === 'will' && c.customer_id).map((c) => c.customer_id);
    return {
      me: { user_id: uid, role: req.ctx.perm.role, is_director: isDir(req), is_socio: isSocio(req), is_facilitator: fac, view_all: dir, is_rep: repList.some((r) => r.user_id === uid) },
      plan: planOut, reps: repList, customers, will_taken, notes: notes.rows.map(noteOut), prev_sales: prev,
      version: await versionOf(year),
    };
  }));

  async function versionOf(year) {
    const r = (await query(`SELECT
        (SELECT max(updated_at) FROM bizplan_customers WHERE year = $1) AS c,
        (SELECT count(*) FROM bizplan_customers WHERE year = $1) AS n,
        (SELECT updated_at FROM bizplan_plans WHERE year = $1) AS p,
        (SELECT max(updated_at) FROM bizplan_notes WHERE year = $1) AS nm,
        (SELECT count(*) FROM bizplan_notes WHERE year = $1) AS nn`, [year])).rows[0];
    return [r.c ? new Date(r.c).getTime() : 0, Number(r.n) || 0, r.p ? new Date(r.p).getTime() : 0,
      r.nm ? new Date(r.nm).getTime() : 0, Number(r.nn) || 0].join('-');
  }
  app.get('/api/bizplan/:year/version', gate, wrap(async (req) => ({ version: await versionOf(parseYear(req.params.year)), build: BIZPLAN_API_BUILD })));

  // ERP 고객 마스터(할인율·외상일) — 계획 입력용 목록
  app.get('/api/bizplan/meta/customers', gate, wrap(async () => {
    // 할인율·외상일 = 약정값(discount_agreed·credit_days_agreed) 우선 — 실효값(discount·credit_days)은 서류 관문으로 0 이 될 수 있음
    const r = await query(`SELECT id, code, name, COALESCE(discount_agreed, discount) AS discount, COALESCE(credit_days_agreed, credit_days) AS credit_days, customer_type
                             FROM customers WHERE deleted_at IS NULL AND COALESCE(approval_status,'approved') <> 'rejected'
                            ORDER BY name LIMIT 5000`);
    return { customers: r.rows.map((c) => ({ id: Number(c.id), code: c.code, name: c.name, discount: Number(c.discount) || 0, credit_days: Number(c.credit_days) || 0, type: c.customer_type || '' })) };
  }));

  // 영업사원 후보(디렉터)
  app.get('/api/bizplan/meta/users', gate, wrap(async (req) => {
    dirOnly(req);
    const r = await query(`SELECT id, name, role, login_id FROM users WHERE deleted_at IS NULL ORDER BY name`);
    return { users: r.rows.map((u) => ({ id: Number(u.id), name: u.name, role: u.role, login_id: u.login_id || '' })) };
  }));

  // 제품 찾기: 코드 · SYD · 차종 + 연식 (예: "versa 2016", "jetta horquilla")
  app.get('/api/bizplan/:year/arrivals', gate, wrap(async (req) => {
    const year = parseYear(req.params.year);
    const [sh, po] = await Promise.all([
      query(`SELECT pi.product_id, upper(p.code) AS code, s.eta::text AS eta, SUM(pi.qty) AS qty
               FROM inbound_pallet_items pi JOIN inbound_shipments s ON s.id = pi.shipment_id JOIN products p ON p.id = pi.product_id
              WHERE s.deleted_at IS NULL AND s.status = ANY (ARRAY['incoming','receiving']) AND pi.product_id IS NOT NULL
              GROUP BY 1,2,3`),
      query(`SELECT l.product_id, upper(p.code) AS code, po.ref_no AS ref, po.order_date::text AS order_date, (l.qty - l.received_qty) AS open
               FROM purchase_order_lines l JOIN purchase_orders po ON po.id = l.po_id JOIN products p ON p.id = l.product_id
              WHERE po.deleted_at IS NULL AND po.status <> 'cancelled' AND (l.qty - l.received_qty) > 0`),
    ]);
    return { year, rules: { no_eta_month: PO_NO_ETA_MONTH, refs: PO_REF_RULES.map((r) => ({ prefix: r.label, month: r.month })) },
      items: scheduleArrivals({ shipments: sh.rows, poLines: po.rows, year }) };
  }));
  app.get('/api/bizplan/stock/top', gate, wrap(async (req) => {
    const per = Math.min(30, Math.max(1, Math.round(Number(req.query?.per) || 10)));
    const r = await query(`SELECT ${PRODUCT_COLS} FROM products p LEFT JOIN v_incoming_stock inc ON inc.product_id = p.id ${BO_JOIN}
        WHERE p.deleted_at IS NULL AND COALESCE(p.is_active, true)
          AND (COALESCE(p.stock_qty,0) > 0 OR COALESCE(inc.incoming_qty,0) > 0 OR COALESCE(bo.backorder,0) > 0)`);
    return { per, categories: topByCat(r.rows, per) };
  }));
  app.get('/api/bizplan/products/search', gate, wrap(async (req) => {
    const { tx, yr } = splitQuery(req.query.q || '');
    if (!tx.length && !yr) return { items: [] };
    const params = []; const conds = ['p.deleted_at IS NULL'];
    for (const t of tx.slice(0, 6)) {
      params.push('%' + t + '%'); const k = '$' + params.length;
      conds.push(`(${UNACC('p.app')} LIKE ${k} OR ${UNACC('p.name')} LIKE ${k} OR p.code ILIKE ${k}
                   OR EXISTS (SELECT 1 FROM product_syd_codes sc WHERE sc.product_id = p.id AND sc.syd_code ILIKE ${k}))`);
    }
    const sql = `SELECT ${PRODUCT_COLS} FROM products p LEFT JOIN v_incoming_stock inc ON inc.product_id = p.id ${BO_JOIN}
                  WHERE ${conds.join(' AND ')}
                  ORDER BY (p.stock_qty > 0) DESC, p.stock_qty DESC LIMIT 400`;
    const rows = (await query(sql, params)).rows;
    const out = [];
    for (const r of rows) {
      const head = norm(r.name + ' ' + r.code + ' ' + (r.syd || ''));
      const apps = parseApps(r.app);
      const hit = (apps.length ? apps : [{ t: '', y1: 0, y2: 9999 }]).find((a) => {
        const hay = head + ' ' + norm(a.t);
        return tx.every((t) => hay.includes(t)) && (!yr || (yr >= a.y1 && yr <= a.y2));
      });
      if (hit) out.push({ ...productOut(r), match_app: hit.t });
    }
    out.sort((a, b) => catRank(a.name) - catRank(b.name) || b.stock - a.stock);
    return { items: out.slice(0, 40) };
  }));

  // 코드 확인: CTR 또는 SYD 코드 → 제품(리스트가·재고·운송중·원가·적용차종)
  app.post('/api/bizplan/products/resolve', gate, wrap(async (req) => {
    const codes = [...new Set((Array.isArray(req.body?.codes) ? req.body.codes : []).map((c) => String(c || '').trim().toUpperCase()).filter(Boolean))].slice(0, 1000);
    if (!codes.length) return { items: {} };
    const [byCode, bySyd] = await Promise.all([
      query(`SELECT ${PRODUCT_COLS} FROM products p LEFT JOIN v_incoming_stock inc ON inc.product_id = p.id ${BO_JOIN}
              WHERE p.deleted_at IS NULL AND upper(p.code) = ANY($1)`, [codes]),
      query(`SELECT upper(sc.syd_code) AS q, ${PRODUCT_COLS} FROM product_syd_codes sc JOIN products p ON p.id = sc.product_id
              LEFT JOIN v_incoming_stock inc ON inc.product_id = p.id ${BO_JOIN}
              WHERE p.deleted_at IS NULL AND upper(sc.syd_code) = ANY($1)`, [codes]),
    ]);
    const items = {};
    for (const r of byCode.rows) items[String(r.code).toUpperCase()] = productOut(r, 'CTR');
    for (const r of bySyd.rows) if (!items[r.q]) items[r.q] = productOut(r, 'SYD');
    return { items };
  }));

  // 디렉터: 목표 · 월 할당률 · 영업사원 할당률 · 가정값 · 시나리오
  app.put('/api/bizplan/:year/plan', gate, wrap(async (req) => {
    dirOnly(req);
    const year = parseYear(req.params.year), b = req.body || {};
    const total = clampNum(b.dir_total, 0, 1e11, 0);
    const pct = num12(b.dir_pct ?? Array(12).fill(100 / 12), { max: 100, dp: 6 });
    const alloc = {};
    for (const [k, v] of Object.entries(b.rep_alloc || {})) if (/^\d+$/.test(k)) alloc[k] = clampNum(v, 0, 100, 0);
    const params = typeof b.params === 'object' && b.params ? b.params : {};
    const scenario = typeof b.scenario === 'object' && b.scenario ? b.scenario : {};
    if (JSON.stringify(params).length > 4000 || JSON.stringify(scenario).length > 4000) throw new Bad('too_large');
    await query(`INSERT INTO bizplan_plans (year, dir_total, dir_pct, rep_alloc, params, scenario, updated_by)
                 VALUES ($1,$2,$3,$4,$5,$6,$7)
                 ON CONFLICT (year) DO UPDATE SET dir_total=EXCLUDED.dir_total, dir_pct=EXCLUDED.dir_pct, rep_alloc=EXCLUDED.rep_alloc,
                   params=EXCLUDED.params, scenario=EXCLUDED.scenario, updated_at=now(), updated_by=EXCLUDED.updated_by`,
      [year, total, JSON.stringify(pct), JSON.stringify(alloc), JSON.stringify(params), JSON.stringify(scenario), me(req)]);
    return { ok: true, version: await versionOf(year) };
  }));

  // 디렉터: 계획에 참여하는 영업사원 목록
  app.put('/api/bizplan/:year/reps', gate, wrap(async (req) => {
    dirOnly(req);
    const year = parseYear(req.params.year);
    const reps = (Array.isArray(req.body?.reps) ? req.body.reps : []).slice(0, 50).map((r, i) => ({
      user_id: Number(r.user_id), color: /^#[0-9a-f]{6}$/i.test(String(r.color || '')) ? r.color : null, sort: i,
    })).filter((r) => Number.isInteger(r.user_id) && r.user_id > 0);
    await withTx(async (c) => {
      const has = (await c.query(`SELECT DISTINCT rep_id FROM bizplan_customers WHERE year=$1 AND deleted_at IS NULL AND kind = 'rep'`, [year])).rows.map((r) => Number(r.rep_id));
      const keep = new Set(reps.map((r) => r.user_id));
      const lost = has.filter((u) => !keep.has(u));
      if (lost.length) throw new Bad('rep_has_customers', 409, { user_ids: lost });
      await c.query(`DELETE FROM bizplan_reps WHERE year = $1`, [year]);
      for (const r of reps) await c.query(`INSERT INTO bizplan_reps (year, user_id, color, sort) VALUES ($1,$2,$3,$4)`, [year, r.user_id, r.color, r.sort]);
      await touchPlan(c, year, me(req));
    });
    return { ok: true, version: await versionOf(year) };
  }));

  // 디렉터: 확정 / 다시 열기
  app.post('/api/bizplan/:year/confirm', gate, wrap(async (req) => {
    dirOnly(req);
    const year = parseYear(req.params.year), on = !!req.body?.confirmed;
    // 1226a: 확정은 숫자 확정 — 비어 있는 활동 메모는 막지 않고 알려만 준다(확정 뒤에도 입력 가능).
    const rowsNow = (await query(`SELECT id, rep_id, kind, customer_id, discount, items, extra, extra_notes FROM bizplan_customers WHERE year=$1 AND deleted_at IS NULL`, [year])).rows;
    const miss = on ? missingActivities(rowsNow) : [];
    let sync = null;
    await withTx(async (c) => {
      await c.query(`INSERT INTO bizplan_plans (year, confirmed_at, confirmed_by, updated_by) VALUES ($1, CASE WHEN $2 THEN now() END, CASE WHEN $2 THEN $3::bigint END, $3)
                   ON CONFLICT (year) DO UPDATE SET confirmed_at = CASE WHEN $2 THEN now() END, confirmed_by = CASE WHEN $2 THEN $3::bigint END, updated_at=now(), updated_by=$3`,
        [year, on, me(req)]);
      if (on) sync = await syncTargets(c, year, rowsNow, req.body?.rows, me(req));
    });
    return { ok: true, version: await versionOf(year), missing_activity: miss.length, targets: sync };
  }));

  // 0408 디렉터: 액션 메뉴판에 메뉴 추가·삭제 (기본 메뉴는 화면에 고정)
  app.put('/api/bizplan/:year/action_menu', gate, wrap(async (req) => {
    dirOnly(req);
    const year = parseYear(req.params.year), menu = cleanMenu(req.body?.items);
    const prev = new Map(cleanMenu((await planRow(year)).action_menu).map((x) => [x.id, x]));
    for (const x of menu) { const p = prev.get(x.id); if (p && p.by) { x.by = p.by; x.by_name = p.by_name; } else if (!x.del && !p && /X\d+$/.test(x.id) && !x.by) { x.by = me(req); } }
    await query(`INSERT INTO bizplan_plans (year, action_menu, updated_by) VALUES ($1,$2,$3)
                 ON CONFLICT (year) DO UPDATE SET action_menu = EXCLUDED.action_menu, updated_at = now(), updated_by = EXCLUDED.updated_by`,
      [year, JSON.stringify(menu), me(req)]);
    return { ok: true, action_menu: menu, version: await versionOf(year) };
  }));

  // 1222c: 회의 메모(0409) — 사람마다 1개 · 모두 읽기 · 본인만 쓰기 · 자동저장
  //   계획 version 에는 넣지 않는다(메모 저장마다 전체 화면이 다시 그려지지 않도록).
  const memoOut = (r) => ({ user_id: Number(r.user_id), name: r.name || '', body: r.body || '', updated_at: r.updated_at });
  app.get('/api/bizplan/:year/memos', gate, wrap(async (req) => {
    const year = parseYear(req.params.year);
    const r = await query(`SELECT m.user_id, u.name, m.body, m.updated_at FROM bizplan_memos m JOIN users u ON u.id = m.user_id
                           WHERE m.year = $1 AND length(m.body) > 0 ORDER BY m.updated_at DESC`, [year]);
    return { year, me: me(req), memos: r.rows.map(memoOut) };
  }));
  app.put('/api/bizplan/:year/memos/me', gate, wrap(async (req) => {
    const year = parseYear(req.params.year), uid = me(req);
    const body = String(req.body?.body ?? '').replace(/\r\n?/g, '\n');
    if (body.length > 20000) throw new Bad('memo_too_long', 413);
    let row;
    await withTx(async (c) => {
      row = (await c.query(`INSERT INTO bizplan_memos (year, user_id, body) VALUES ($1,$2,$3)
                            ON CONFLICT (year, user_id) DO UPDATE SET body = EXCLUDED.body, updated_at = now()
                            RETURNING user_id, body, updated_at`, [year, uid, body])).rows[0];
      const last = (await c.query(`SELECT saved_at, body FROM bizplan_memo_revs WHERE year=$1 AND user_id=$2 ORDER BY saved_at DESC LIMIT 1`, [year, uid])).rows[0];
      if (body.trim() && (!last || (Date.now() - new Date(last.saved_at).getTime() > 10 * 60 * 1000 && last.body !== body)))
        await c.query(`INSERT INTO bizplan_memo_revs (year, user_id, body) VALUES ($1,$2,$3)`, [year, uid, body]);
    });
    return { ok: true, memo: memoOut(row) };
  }));

  // 1222f: 회의 메모 「✨ 요약」(0410) — 디렉터·영업사원이 실행 · 결과는 모두가 본다 · 액션 제안은 화면에서 골라 반영
  const sumOut = (r) => r && ({ id: Number(r.id), created_at: r.created_at, by: r.by_name || '', model: r.model, source_chars: r.source_chars, ...r.result });
  app.get('/api/bizplan/:year/memos/summary', gate, wrap(async (req) => {
    const year = parseYear(req.params.year);
    const r = (await query(`SELECT s.*, u.name AS by_name FROM bizplan_memo_summaries s JOIN users u ON u.id = s.created_by WHERE s.year=$1 ORDER BY s.created_at DESC LIMIT 1`, [year])).rows[0];
    return { year, summary: sumOut(r) || null };
  }));
  app.post('/api/bizplan/:year/memos/summary', gate, wrap(async (req) => {
    const year = parseYear(req.params.year), uid = me(req);
    if (!isDir(req) && !(await repIds(year)).has(uid)) throw new Bad('forbidden', 403);
    const memos = (await query(`SELECT m.user_id, u.name, m.body, m.updated_at FROM bizplan_memos m JOIN users u ON u.id = m.user_id
                                WHERE m.year=$1 AND length(trim(m.body)) > 0 ORDER BY m.updated_at DESC`, [year])).rows;
    if (!memos.length) throw new Bad('no_memos', 409);
    const custs = (await query(`SELECT b.id, b.note, b.tmp_no, b.items, c.name AS cname, u.name AS rep FROM bizplan_customers b
                                LEFT JOIN customers c ON c.id = b.customer_id JOIN users u ON u.id = b.rep_id
                                WHERE b.year=$1 AND b.deleted_at IS NULL AND b.kind='rep' ORDER BY u.name, b.id`, [year])).rows;
    const customers = custs.map((c) => ({ id: Number(c.id), rep: c.rep, name: c.cname || c.note || ('Nuevo ' + (c.tmp_no || c.id)),
      codes: (Array.isArray(c.items) ? c.items : []).map((i) => String(i.code || '').trim()).filter(Boolean).slice(0, 8).join(' ') }));
    const menu = (Array.isArray(req.body?.menu) ? req.body.menu : []).slice(0, 200).map((x) => ({ id: String(x?.id ?? '').slice(0, 40), t: String(x?.t ?? ''), es: String(x?.es ?? '').slice(0, 160) }))
      .filter((x) => /^[A-Za-z0-9_-]{1,40}$/.test(x.id));
    const reps = (await query(`SELECT u.name FROM bizplan_reps r JOIN users u ON u.id=r.user_id WHERE r.year=$1 ORDER BY r.sort`, [year])).rows.map((r) => r.name);
    const prompt = buildMemoPrompt({ memos, customers, menu, reps });
    const ai = await callMemoAi(prompt);
    if (!ai.ok) throw new Bad(ai.error === 'no_api_key' ? 'no_api_key' : 'ai_failed', ai.code || 502, { detail: ai.error });
    let result;
    try { result = parseMemoSummary(ai.text, { planIds: customers.map((c) => c.id), menuIds: menu.map((x) => x.id) }); }
    catch (e) { throw new Bad('ai_bad_json', 502); }
    const src = memos.reduce((n, m) => n + String(m.body || '').length, 0);
    const row = (await query(`INSERT INTO bizplan_memo_summaries (year, created_by, model, source_chars, result) VALUES ($1,$2,$3,$4,$5) RETURNING *`,
      [year, uid, ai.model || null, Math.min(src, MEMO_MAX_TOTAL), JSON.stringify(result)])).rows[0];
    row.by_name = (await query(`SELECT name FROM users WHERE id=$1`, [uid])).rows[0]?.name || '';
    return { ok: true, summary: sumOut(row) };
  }));

  // 1222i: 한국어 번역 — 메모 원문(누구 것이든 읽을 수 있으니 누구나 번역 요청) · 요약 액션 제안(저장해 두고 모두가 봄)
  const aiFail = (ai) => new Bad(ai.error === 'no_api_key' ? 'no_api_key' : 'ai_failed', ai.code || 502, { detail: ai.error });
  app.post('/api/bizplan/:year/memos/:uid/translate', gate, wrap(async (req) => {
    const year = parseYear(req.params.year), uid = Number(req.params.uid);
    const m = (await query(`SELECT body, updated_at FROM bizplan_memos WHERE year=$1 AND user_id=$2`, [year, uid])).rows[0];
    if (!m || !String(m.body || '').trim()) throw new Bad('no_memo', 404);
    const ai = await callMemoAi(buildMemoTranslatePrompt(m.body), 8000);
    if (!ai.ok) throw aiFail(ai);
    return { ok: true, user_id: uid, updated_at: m.updated_at, ko: String(ai.text || '').trim(), cut: String(m.body).length > 16000 };
  }));
  app.post('/api/bizplan/:year/memos/summary/:id/translate', gate, wrap(async (req) => {
    const year = parseYear(req.params.year), id = Number(req.params.id);
    const row = (await query(`SELECT * FROM bizplan_memo_summaries WHERE id=$1 AND year=$2`, [id, year])).rows[0];
    if (!row) throw new Bad('not_found', 404);
    const res = row.result || {}, acc = Array.isArray(res.acciones) ? res.acciones : [];
    if (acc.length && acc.some((x) => !x.nota_ko && (x.nota || x.por_que))) {
      const ai = await callMemoAi(buildActionsTranslatePrompt(acc), 6000);
      if (!ai.ok) throw aiFail(ai);
      let tr; try { tr = parseActionsTranslation(ai.text, acc.length); } catch (e) { throw new Bad('ai_bad_json', 502); }
      acc.forEach((x, i) => { if (tr[i].nota_ko) x.nota_ko = tr[i].nota_ko; if (tr[i].por_que_ko) x.por_que_ko = tr[i].por_que_ko; });
      await query(`UPDATE bizplan_memo_summaries SET result=$2 WHERE id=$1`, [id, JSON.stringify({ ...res, acciones: acc })]);
    }
    const r2 = (await query(`SELECT s.*, u.name AS by_name FROM bizplan_memo_summaries s JOIN users u ON u.id = s.created_by WHERE s.id=$1`, [id])).rows[0];
    return { ok: true, summary: sumOut(r2) };
  }));

  app.put('/api/bizplan/:year/facilitators', gate, wrap(async (req) => {
    dirOnly(req); const year = parseYear(req.params.year);
    const reps = await repIds(year);
    const ids = [...new Set((Array.isArray(req.body?.user_ids) ? req.body.user_ids : []).map(Number).filter((x) => Number.isInteger(x) && reps.has(x)))].slice(0, 10);
    await query(`INSERT INTO bizplan_plans (year, facilitators, updated_by) VALUES ($1,$2,$3)
                 ON CONFLICT (year) DO UPDATE SET facilitators=$2, updated_at=now(), updated_by=$3`, [year, JSON.stringify(ids), me(req)]);
    return { ok: true, facilitators: ids, version: await versionOf(year) };
  }));

  // 1228: 날짜별 회의 (0412) — 메모 · 받아쓰기(분리) · 그날 요약 · 확인 체크
  const parseDay = (v) => { const d = String(v || ''); if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || isNaN(Date.parse(d + 'T00:00:00Z'))) throw new Bad('bad_day'); return d; };
  const dstr = (d) => (d instanceof Date ? d.toISOString().slice(0, 10) : String(d).slice(0, 10));
  const todayMx = async () => (await query(`SELECT to_char((now() AT TIME ZONE 'America/Monterrey')::date,'YYYY-MM-DD') AS d`)).rows[0].d;
  const daySum = async (year, day) => {
    const r = (await query(`SELECT s.*, u.name AS by_name FROM bizplan_day_summaries s JOIN users u ON u.id=s.created_by WHERE s.year=$1 AND s.day=$2 ORDER BY s.created_at DESC LIMIT 1`, [year, day])).rows[0];
    if (!r) return null;
    const rv = (await query(`SELECT r.user_id, u.name, r.reviewed_at FROM bizplan_day_reviews r JOIN users u ON u.id=r.user_id WHERE r.summary_id=$1 ORDER BY r.reviewed_at`, [r.id])).rows;
    return { ...sumOut(r), day: dstr(r.day), reviews: rv.map((x) => ({ user_id: Number(x.user_id), name: x.name, at: x.reviewed_at })) };
  };
  app.get('/api/bizplan/:year/days', gate, wrap(async (req) => {
    const year = parseYear(req.params.year);
    const r = await query(`SELECT d::text AS day, (SELECT count(*) FROM bizplan_day_memos m WHERE m.year=$1 AND m.day=x.d AND length(trim(m.body))>0)::int AS memos,
                                  (SELECT count(*) FROM bizplan_day_transcripts t WHERE t.year=$1 AND t.day=x.d AND length(trim(t.body))>0)::int AS transcripts,
                                  (SELECT max(created_at) FROM bizplan_day_summaries s WHERE s.year=$1 AND s.day=x.d) AS summary_at
                             FROM (SELECT day AS d FROM bizplan_day_memos WHERE year=$1 AND length(trim(body))>0 UNION SELECT day FROM bizplan_day_transcripts WHERE year=$1 AND length(trim(body))>0
                                   UNION SELECT day FROM bizplan_day_summaries WHERE year=$1) x ORDER BY d DESC LIMIT 400`, [year]);
    return { year, today: await todayMx(), days: r.rows };
  }));
  app.get('/api/bizplan/:year/days/:day', gate, wrap(async (req) => {
    const year = parseYear(req.params.year), day = parseDay(req.params.day);
    const m = await query(`SELECT m.user_id, u.name, m.body, m.updated_at FROM bizplan_day_memos m JOIN users u ON u.id=m.user_id WHERE m.year=$1 AND m.day=$2 AND length(m.body)>0 ORDER BY m.updated_at DESC`, [year, day]);
    const t = await query(`SELECT t.user_id, u.name, t.body, t.updated_at FROM bizplan_day_transcripts t JOIN users u ON u.id=t.user_id WHERE t.year=$1 AND t.day=$2 AND length(t.body)>0 ORDER BY t.updated_at DESC`, [year, day]);
    const summary = await daySum(year, day);
    // 확인할 사람 = 계획의 영업사원 + 그날 메모·녹음을 남긴 사람 + 요약한 사람
    const ex = (await query(`SELECT DISTINCT u.id, u.name FROM users u WHERE u.id IN (
                                SELECT user_id FROM bizplan_reps WHERE year=$1
                                UNION SELECT user_id FROM bizplan_day_memos WHERE year=$1 AND day=$2 AND length(trim(body))>0
                                UNION SELECT user_id FROM bizplan_day_transcripts WHERE year=$1 AND day=$2 AND length(trim(body))>0
                                UNION SELECT created_by FROM bizplan_day_summaries WHERE year=$1 AND day=$2) ORDER BY u.name`, [year, day])).rows;
    return { year, day, me: me(req), today: await todayMx(), memos: m.rows.map(memoOut), transcripts: t.rows.map(memoOut), summary,
      expected: ex.map((x) => ({ user_id: Number(x.id), name: x.name })) };
  }));
  const dayPut = (table, max) => wrap(async (req) => {
    const year = parseYear(req.params.year), day = parseDay(req.params.day), uid = me(req);
    const body = String(req.body?.body ?? '').replace(/\r\n?/g, '\n');
    if (body.length > max) throw new Bad('memo_too_long', 413);
    const row = (await query(`INSERT INTO ${table} (year, day, user_id, body) VALUES ($1,$2,$3,$4)
                              ON CONFLICT (year, day, user_id) DO UPDATE SET body=EXCLUDED.body, updated_at=now() RETURNING user_id, body, updated_at`, [year, day, uid, body])).rows[0];
    return { ok: true, memo: memoOut(row) };
  });
  app.put('/api/bizplan/:year/days/:day/memo', gate, dayPut('bizplan_day_memos', 20000));
  app.put('/api/bizplan/:year/days/:day/transcript', gate, dayPut('bizplan_day_transcripts', 80000));
  app.post('/api/bizplan/:year/days/:day/summary', gate, wrap(async (req) => {
    const year = parseYear(req.params.year), day = parseDay(req.params.day), uid = me(req);
    if (!isDir(req) && !(await repIds(year)).has(uid)) throw new Bad('forbidden', 403);
    const memos = (await query(`SELECT m.user_id, u.name, m.body FROM bizplan_day_memos m JOIN users u ON u.id=m.user_id WHERE m.year=$1 AND m.day=$2 AND length(trim(m.body))>0 ORDER BY m.updated_at`, [year, day])).rows;
    const transcripts = (await query(`SELECT t.user_id, u.name, t.body FROM bizplan_day_transcripts t JOIN users u ON u.id=t.user_id WHERE t.year=$1 AND t.day=$2 AND length(trim(t.body))>0 ORDER BY t.updated_at`, [year, day])).rows;
    if (!memos.length && !transcripts.length) throw new Bad('no_memos', 409);
    const custs = (await query(`SELECT b.id, b.note, b.tmp_no, b.items, b.extra_notes, c.name AS cname, u.name AS rep FROM bizplan_customers b
                                LEFT JOIN customers c ON c.id = b.customer_id JOIN users u ON u.id = b.rep_id
                                WHERE b.year=$1 AND b.deleted_at IS NULL AND b.kind='rep' ORDER BY u.name, b.id`, [year])).rows;
    const customers = [], notes = [];
    for (const c of custs) {
      const name = c.cname || c.note || ('Nuevo ' + (c.tmp_no || c.id)), items = Array.isArray(c.items) ? c.items : [];
      customers.push({ id: Number(c.id), rep: c.rep, name, codes: items.map((i) => String(i.code || '').trim()).filter(Boolean).slice(0, 8).join(' ') });
      items.forEach((i) => (Array.isArray(i.notes) ? i.notes : []).forEach((n, m) => { if (String(n || '').trim()) notes.push({ plan_id: Number(c.id), rep: c.rep, cliente: name, mes: m + 1, tipo: 'producto', codigo: i.code, nota: String(n).slice(0, 300) }); }));
      notes12(c.extra_notes).forEach((n, m) => { if (String(n || '').trim()) notes.push({ plan_id: Number(c.id), rep: c.rep, cliente: name, mes: m + 1, tipo: 'actividad', nota: String(n).slice(0, 300) }); });
    }
    const menu = (Array.isArray(req.body?.menu) ? req.body.menu : []).slice(0, 200).map((x) => ({ id: String(x?.id ?? '').slice(0, 40), t: String(x?.t ?? ''), es: String(x?.es ?? '').slice(0, 160) }))
      .filter((x) => /^[A-Za-z0-9_-]{1,40}$/.test(x.id));
    const reps = (await query(`SELECT u.name FROM bizplan_reps r JOIN users u ON u.id=r.user_id WHERE r.year=$1 ORDER BY r.sort`, [year])).rows.map((r) => r.name);
    const ai = await callMemoAi(buildDaySummaryPrompt({ day, memos, transcripts, notes, customers, menu, reps }), 8000);
    if (!ai.ok) throw new Bad(ai.error === 'no_api_key' ? 'no_api_key' : 'ai_failed', ai.code || 502, { detail: ai.error });
    let result;
    try { result = parseDaySummary(ai.text, { planIds: customers.map((c) => c.id), menuIds: menu.map((x) => x.id) }); }
    catch (e) { throw new Bad('ai_bad_json', 502); }
    const src = [...memos, ...transcripts].reduce((n, m) => n + String(m.body || '').length, 0);
    await query(`INSERT INTO bizplan_day_summaries (year, day, created_by, model, source_chars, result) VALUES ($1,$2,$3,$4,$5,$6)`,
      [year, day, uid, ai.model || null, Math.min(src, DAY_MAX_TOTAL), JSON.stringify(result)]);
    return { ok: true, summary: await daySum(year, day) };
  }));
  app.post('/api/bizplan/:year/days/:day/summary/:id/review', gate, wrap(async (req) => {
    const year = parseYear(req.params.year), day = parseDay(req.params.day), id = Number(req.params.id);
    const ok = (await query(`SELECT 1 FROM bizplan_day_summaries WHERE id=$1 AND year=$2 AND day=$3`, [id, year, day])).rows[0];
    if (!ok) throw new Bad('not_found', 404);
    if (req.body?.ok === false) await query(`DELETE FROM bizplan_day_reviews WHERE summary_id=$1 AND user_id=$2`, [id, me(req)]);
    else await query(`INSERT INTO bizplan_day_reviews (summary_id, user_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`, [id, me(req)]);
    return { ok: true, summary: await daySum(year, day) };
  }));
  app.post('/api/bizplan/:year/days/:day/memos/:uid/translate', gate, wrap(async (req) => {
    const year = parseYear(req.params.year), day = parseDay(req.params.day), uid = Number(req.params.uid);
    const kind = req.body?.kind === 'transcript' ? 'bizplan_day_transcripts' : 'bizplan_day_memos';
    const m = (await query(`SELECT body, updated_at FROM ${kind} WHERE year=$1 AND day=$2 AND user_id=$3`, [year, day, uid])).rows[0];
    if (!m || !String(m.body || '').trim()) throw new Bad('no_memo', 404);
    const ai = await callMemoAi(buildMemoTranslatePrompt(m.body), 8000);
    if (!ai.ok) throw aiFail(ai);
    return { ok: true, user_id: uid, updated_at: m.updated_at, ko: String(ai.text || '').trim(), cut: String(m.body).length > 16000 };
  }));

  // 1222b: 영업사원도 메뉴 추가 · 본인 메뉴는 다른 사람이 쓰지 않았으면 수정·삭제 (디렉터는 전부)
  async function menuTx(req, fn) {
    const year = parseYear(req.params.year), uid = me(req), dir = isDir(req);
    if (!dir && !(await repIds(year)).has(uid)) throw new Bad('forbidden', 403);
    let out;
    await withTx(async (c) => {
      await c.query(`INSERT INTO bizplan_plans (year, updated_by) VALUES ($1,$2) ON CONFLICT (year) DO NOTHING`, [year, uid]);
      const row = (await c.query(`SELECT action_menu FROM bizplan_plans WHERE year=$1 FOR UPDATE`, [year])).rows[0];
      const menu = cleanMenu(row?.action_menu);
      const name = (await c.query(`SELECT name FROM users WHERE id=$1`, [uid])).rows[0]?.name || '';
      out = await fn({ c, year, uid, dir, menu, name });
      await c.query(`UPDATE bizplan_plans SET action_menu=$2, updated_at=now(), updated_by=$3 WHERE year=$1`, [year, JSON.stringify(cleanMenu(menu)), uid]);
    });
    return { ok: true, ...out, action_menu: cleanMenu((await planRow(parseYear(req.params.year))).action_menu), version: await versionOf(parseYear(req.params.year)) };
  }
  const menuText = (b) => ({ es: String(b?.es ?? '').trim().slice(0, 160), ko: String(b?.ko ?? '').trim().slice(0, 160), res: String(b?.res ?? '').trim().slice(0, 160), rko: String(b?.rko ?? '').trim().slice(0, 160) });
  async function usedByOthers(c, year, id, owner) {
    const r = await c.query(`SELECT DISTINCT rep_id FROM bizplan_customers WHERE year=$1 AND deleted_at IS NULL AND actions @> $2::jsonb`, [year, JSON.stringify([[{ m: id }]])]);
    return r.rows.map((x) => Number(x.rep_id)).filter((u) => u !== owner);
  }
  async function canTouch(ctx, id) {
    const it = ctx.menu.find((x) => x.id === id);
    if (ctx.dir) return it;
    if (!it || it.del || it.by !== ctx.uid) throw new Bad('not_your_menu', 403);
    const others = await usedByOthers(ctx.c, ctx.year, id, ctx.uid);
    if (others.length) throw new Bad('menu_in_use', 409, { rep_ids: others });
    return it;
  }
  app.post('/api/bizplan/:year/action_menu/items', gate, wrap(async (req) => menuTx(req, async (ctx) => {
    const t = ['def', 'kit', 'new'].includes(req.body?.t) ? req.body.t : null, tx = menuText(req.body);
    if (!t || (!tx.es && !tx.ko)) throw new Bad('bad_menu');
    if (ctx.menu.length >= 120) throw new Bad('menu_full', 409);
    const pre = { def: 'D', kit: 'K', new: 'N' }[t]; let n = 1;
    while (ctx.menu.some((x) => x.id === `${pre}X${String(n).padStart(2, '0')}`)) n++;
    const id = `${pre}X${String(n).padStart(2, '0')}`;
    ctx.menu.push({ id, t, es: tx.es || tx.ko, ko: tx.ko || tx.es, res: tx.res || tx.rko, rko: tx.rko || tx.res, by: ctx.uid, by_name: ctx.name });
    return { id };
  })));
  app.put('/api/bizplan/:year/action_menu/items/:id', gate, wrap(async (req) => menuTx(req, async (ctx) => {
    const id = String(req.params.id || ''), tx = menuText(req.body);
    if (!tx.es && !tx.ko) throw new Bad('bad_menu');
    const it = await canTouch(ctx, id);
    if (it && !it.del) Object.assign(it, { es: tx.es || tx.ko, ko: tx.ko || tx.es, res: tx.res || tx.rko, rko: tx.rko || tx.res });
    else {                                                       // 디렉터가 기본 메뉴를 처음 고칠 때: 같은 id 로 덮어쓰기
      const t = ['def', 'kit', 'new'].includes(req.body?.t) ? req.body.t : null;
      if (!t || !/^[A-Za-z0-9_-]{1,40}$/.test(id)) throw new Bad('bad_menu');
      ctx.menu.splice(0, ctx.menu.length, ...ctx.menu.filter((x) => x.id !== id), { id, t, es: tx.es || tx.ko, ko: tx.ko || tx.es, res: tx.res || tx.rko, rko: tx.rko || tx.res });
    }
    return { id };
  })));
  app.delete('/api/bizplan/:year/action_menu/items/:id', gate, wrap(async (req) => menuTx(req, async (ctx) => {
    const id = String(req.params.id || '');
    const it = await canTouch(ctx, id);
    const custom = it && !it.del && it.by;                      // 추가한 메뉴는 지우고, 기본 메뉴는 삭제 표시
    const rest = ctx.menu.filter((x) => x.id !== id);
    if (!custom && ctx.dir && !/X\d+$/.test(id)) rest.push({ id, del: true });
    ctx.menu.splice(0, ctx.menu.length, ...rest);
    return { id };
  })));

  // 디렉터: 의지치 표시 토글 (영업사원 화면 · 손익분기 그래프 · 구매 초안)
  app.put('/api/bizplan/:year/will_flags', gate, wrap(async (req) => {
    dirOnly(req);
    const year = parseYear(req.params.year), b = req.body || {};
    const cur = willFlags((await planRow(year)).will_flags);
    const next = { ...cur };
    for (const k of ['staff', 'scen', 'purchase']) if (typeof b[k] === 'boolean') next[k] = b[k];
    await query(`INSERT INTO bizplan_plans (year, will_flags, updated_by) VALUES ($1,$2,$3)
                 ON CONFLICT (year) DO UPDATE SET will_flags = EXCLUDED.will_flags, updated_at = now(), updated_by = EXCLUDED.updated_by`,
      [year, JSON.stringify(next), me(req)]);
    return { ok: true, will_flags: next, version: await versionOf(year) };
  }));

  // 고객 행 → 12개월 금액. 화면이 보낸 값(키트·할인 포함)을 먼저 쓰고, 없으면 리스트가×(1−할인) + 추가금액으로 근사.
  async function rowMonthsFn(c, reps, sent) {
    const sentMap = new Map((Array.isArray(sent) ? sent : []).map((x) => [Number(x?.id), Array.isArray(x?.months) ? x.months : null]));
    // 서버 근사 계산용 단가
    const codes = [...new Set(reps.flatMap((r) => (Array.isArray(r.items) ? r.items : []).map((i) => String(i.code || '').trim().toUpperCase()).filter(Boolean)))];
    const price = {};
    if (codes.length) for (const p of (await c.query(`SELECT upper(code) AS code, list_price FROM products WHERE deleted_at IS NULL AND upper(code)=ANY($1)`, [codes])).rows) price[p.code] = Number(p.list_price) || 0;
    const monthsOf = (r) => {
      const s2 = sentMap.get(Number(r.id));
      if (s2 && s2.length === 12) return s2.map((v) => Math.max(0, Math.min(1e10, Number(v) || 0)));
      const f = 1 - (Number(r.discount) || 0) / 100, out = Array(12).fill(0);
      for (const it of Array.isArray(r.items) ? r.items : []) {
        const p = Number(it.list) > 0 ? Number(it.list) : price[String(it.code || '').trim().toUpperCase()] || 0;
        (it.qty || []).forEach((q, i) => { if (i < 12) out[i] += (Number(q) || 0) * p * f; });
      }
      (Array.isArray(r.extra) ? r.extra : []).forEach((v, i) => { if (i < 12) out[i] += Number(v) || 0; });
      return out;
    };
    return monthsOf;
  }

  // 1226a: 확정한 숫자 → 영업 › 매출목표 (회사·팀·고객 월 목표). 오더·자금계획에는 반영하지 않는다.
  //   회사 = 디렉터 목표(월 %) · 팀 = 그 팀 영업사원들의 계획 합 · 고객 = ERP 고객별 계획 합
  //   금액은 화면이 계산해 보낸 고객 행별 12개월(키트·할인 포함)을 쓰고, 없으면 서버가 근사 계산(리스트가×할인 + 추가금액).
  async function syncTargets(c, year, rowsNow, sent, uid) {
    const plan = (await c.query(`SELECT * FROM bizplan_plans WHERE year=$1`, [year])).rows[0] || {};
    const total = Number(plan.dir_total) || 0, pct = Array.isArray(plan.dir_pct) ? plan.dir_pct : [];
    const ym = (m) => `${year}-${String(m + 1).padStart(2, '0')}`;
    const reps = rowsNow.filter((r) => (r.kind || 'rep') === 'rep');
    const monthsOf = await rowMonthsFn(c, reps, sent);
    const sentMap = new Map((Array.isArray(sent) ? sent : []).map((x) => [Number(x?.id), 1]));
    const r2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
    // 회사
    for (let m = 0; m < 12; m++) {
      await c.query(`INSERT INTO monthly_targets (ym, amount, updated_by) VALUES ($1,$2,$3) ON CONFLICT (ym) DO UPDATE SET amount=$2, updated_by=$3, updated_at=now()`,
        [ym(m), r2(total * (Number(pct[m]) || 0) / 100), uid]);
    }
    // 고객 · 팀
    const teamOf = {};
    const repUsers = [...new Set(reps.map((r) => Number(r.rep_id)))];
    if (repUsers.length) for (const u of (await c.query(`SELECT id, name, team_id FROM users WHERE id=ANY($1)`, [repUsers])).rows) teamOf[Number(u.id)] = { team: u.team_id == null ? null : Number(u.team_id), name: u.name };
    const byCust = {}, byTeam = {}, byRep = {}, noTeam = new Set();
    let newRows = 0;
    for (const r of reps) {
      const mm = monthsOf(r);
      { const u = Number(r.rep_id); byRep[u] = (byRep[u] || Array(12).fill(0)).map((v, i) => v + mm[i]); }
      if (r.customer_id) { const k = Number(r.customer_id); byCust[k] = (byCust[k] || Array(12).fill(0)).map((v, i) => v + mm[i]); } else newRows++;
      const t = teamOf[Number(r.rep_id)]?.team;
      if (t == null) { noTeam.add(teamOf[Number(r.rep_id)]?.name || String(r.rep_id)); continue; }
      byTeam[t] = (byTeam[t] || Array(12).fill(0)).map((v, i) => v + mm[i]);
    }
    for (const [cid, mm] of Object.entries(byCust)) for (let m = 0; m < 12; m++)
      await c.query(`INSERT INTO target_customer_months (customer_id, ym, amount, updated_by) VALUES ($1,$2,$3,$4) ON CONFLICT (customer_id, ym) DO UPDATE SET amount=$3, updated_by=$4, updated_at=now()`,
        [Number(cid), ym(m), r2(mm[m]), uid]);
    for (const [tid, mm] of Object.entries(byTeam)) {
      for (let m = 0; m < 12; m++)
        await c.query(`INSERT INTO target_team_months (team_id, ym, amount, updated_by) VALUES ($1,$2,$3,$4) ON CONFLICT (team_id, ym) DO UPDATE SET amount=$3, updated_by=$4, updated_at=now()`,
          [Number(tid), ym(m), r2(mm[m]), uid]);
      await c.query(`INSERT INTO target_team_status (team_id, status, note, decided_by, decided_at, updated_at) VALUES ($1,'approved',$2,$3,now(),now())
                     ON CONFLICT (team_id) DO UPDATE SET status='approved', note=$2, decided_by=$3, decided_at=now(), updated_at=now()`,
        [Number(tid), `Plan de negocio ${year} confirmado`, uid]);
    }
    const out = { at: new Date().toISOString(), company_total: r2(total), customers: Object.keys(byCust).length, teams: Object.keys(byTeam).length,
      new_customer_rows: newRows, reps_without_team: [...noTeam], from_screen: sentMap.size > 0,
      reps: Object.entries(byRep).map(([u, mm]) => ({ uid: Number(u), name: teamOf[Number(u)]?.name || '', months: mm.map(r2) })) };
    await c.query(`UPDATE bizplan_plans SET targets_synced_at=now(), targets_sync=$2 WHERE year=$1`, [year, JSON.stringify(out)]);
    return out;
  }

  async function whoStamp(req) {
    const uid = me(req);
    const name = (await query(`SELECT name FROM users WHERE id=$1`, [uid])).rows[0]?.name || '';
    return { by: uid, by_name: String(name).slice(0, 60), at: new Date().toISOString() };
  }

  async function guardRow(req, year, repId, kind = 'rep') {
    const plan = await planRow(year);
    if (plan.confirmed_at) throw new Bad('plan_confirmed', 409);
    if (kind === 'will') { dirOnly(req); return; }
    const reps = await repIds(year);
    if (!reps.has(repId)) throw new Bad('not_a_rep', 403);
    if (!isDir(req) && repId !== me(req)) throw new Bad('not_your_row', 403);
  }

  // 고객 행 추가 (영업사원 본인 · 디렉터는 rep_id 지정)
  app.post('/api/bizplan/:year/customers', gate, wrap(async (req, reply) => {
    const year = parseYear(req.params.year);
    const kind = req.body?.kind === 'will' ? 'will' : 'rep';
    const repId = kind === 'will' ? me(req) : isDir(req) && req.body?.rep_id ? Number(req.body.rep_id) : me(req);
    await guardRow(req, year, repId, kind);
    const r = await query(`INSERT INTO bizplan_customers (year, rep_id, kind, level, discount, created_by, updated_by)
                           VALUES ($1,$2,$3,'',0,$4,$4) RETURNING *`, [year, repId, kind, me(req)]);
    return reply.code(201).send({ customer: custOut(r.rows[0]), version: await versionOf(year) });
  }));

  // 고객 행 저장 — mode: exist(ERP 고객) | new(임시 신규) | none
  app.put('/api/bizplan/customers/:id', gate, wrap(async (req) => {
    const id = Number(req.params.id); if (!Number.isInteger(id)) throw new Bad('bad_id');
    const cur = (await query(`SELECT * FROM bizplan_customers WHERE id = $1 AND deleted_at IS NULL`, [id])).rows[0];
    if (!cur) throw new Bad('not_found', 404);
    const year = Number(cur.year), kind = cur.kind || 'rep'; await guardRow(req, year, Number(cur.rep_id), kind);
    const b = req.body || {};
    const mode = ['exist', 'new', 'none'].includes(b.mode) ? b.mode : 'none';
    let customerId = null, tmpNo = null;
    if (mode === 'exist') {
      customerId = Number(b.customer_id);
      const c = (await query(`SELECT id FROM customers WHERE id = $1 AND deleted_at IS NULL`, [customerId])).rows[0];
      if (!c) throw new Bad('customer_not_found', 404);
      const other = (await query(`SELECT bc.rep_id, bc.kind, u.name FROM bizplan_customers bc JOIN users u ON u.id = bc.rep_id
                                   WHERE bc.year=$1 AND bc.customer_id=$2 AND bc.deleted_at IS NULL AND bc.id <> $3`, [year, customerId, id])).rows[0];
      if (other) throw new Bad('customer_taken', 409, other.kind === 'will' ? { rep_id: null, rep_name: 'Director', will: true } : { rep_id: Number(other.rep_id), rep_name: other.name });
    } else if (mode === 'new') {
      tmpNo = cur.tmp_no != null ? Number(cur.tmp_no) : Number((await query(`SELECT nextval('bizplan_tmp_seq') AS n`)).rows[0].n);
    }
    const level = kind === 'will' ? '' : LEVELS.has(String(b.level ?? '')) ? String(b.level ?? '') : '';
    const xnotes = kind === 'will' ? notes12([]) : b.extra_notes !== undefined ? notes12(b.extra_notes) : notes12(cur.extra_notes);
    const who = await whoStamp(req);
    const acts = kind === 'will' ? actions12([]) : b.actions !== undefined ? stampActions(cur.actions, actions12(b.actions), who) : actions12(cur.actions);
    const xmeta = kind === 'will' ? notesMeta12([]) : stampNotes(cur.extra_notes, cur.extra_notes_meta, xnotes, who);
    const r = await query(`UPDATE bizplan_customers SET customer_id=$2, tmp_no=$3, note=$4, level=$5, discount=$6, pay_days=$7,
                             items=$8, extra=$9, updated_by=$10, extra_notes=$11, actions=$12, extra_notes_meta=$13 WHERE id=$1 RETURNING *`,
      [id, customerId, tmpNo, mode === 'new' ? String(b.note || '').slice(0, 200) : null, level,
        kind === 'will' ? 0 : clampNum(b.discount, 0, 90, 0), Math.round(clampNum(b.pay_days, 0, 365, 0)),
        JSON.stringify(kind === 'will' ? [] : cleanItems(b.items ?? [])), JSON.stringify(num12(b.extra ?? Array(12).fill(0))), me(req), JSON.stringify(xnotes), JSON.stringify(acts), JSON.stringify(xmeta)]);
    return { customer: custOut(r.rows[0]), version: await versionOf(year) };
  }));

  // 1226a: 활동 메모 · 액션 플랜만 저장 — 계획을 확정한 뒤에도 쓸 수 있다(숫자는 건드리지 않음)
  app.put('/api/bizplan/customers/:id/activity', gate, wrap(async (req) => {
    const id = Number(req.params.id); if (!Number.isInteger(id)) throw new Bad('bad_id');
    const cur = (await query(`SELECT * FROM bizplan_customers WHERE id = $1 AND deleted_at IS NULL`, [id])).rows[0];
    if (!cur) throw new Bad('not_found', 404);
    if ((cur.kind || 'rep') === 'will') throw new Bad('not_for_will', 400);
    const year = Number(cur.year), repId = Number(cur.rep_id);
    if (!(await repIds(year)).has(repId)) throw new Bad('not_a_rep', 403);
    if (!isDir(req) && repId !== me(req) && !(await isFac(req, year))) throw new Bad('not_your_row', 403);
    const b = req.body || {}, who = await whoStamp(req);
    const xnotes = b.extra_notes !== undefined ? notes12(b.extra_notes) : notes12(cur.extra_notes);
    const xmeta = stampNotes(cur.extra_notes, cur.extra_notes_meta, xnotes, who);
    const acts = b.actions !== undefined ? stampActions(cur.actions, actions12(b.actions), who) : actions12(cur.actions);
    // 1227n: 품목 × 월 메모 — 숫자(수량)는 그대로 두고 메모만 바꾼다. 같은 순서·같은 코드의 품목에만 붙는다.
    let items = Array.isArray(cur.items) ? cur.items : [];
    if (Array.isArray(b.item_notes)) {
      items = items.map((it, k) => {
        const src = b.item_notes[k];
        if (!src || String(src.code || '').trim().toUpperCase() !== String(it.code || '').trim().toUpperCase()) return it;
        const { notes, ...rest } = it;
        const n = Array.from({ length: 12 }, (_, i) => String((Array.isArray(src.notes) ? src.notes[i] : '') ?? '').replace(/\r/g, '').slice(0, 300).trim());
        return n.some(Boolean) ? { ...rest, notes: n } : rest;
      });
    }
    const r = await query(`UPDATE bizplan_customers SET extra_notes=$2, extra_notes_meta=$3, actions=$4, items=$6, updated_by=$5 WHERE id=$1 RETURNING *`,
      [id, JSON.stringify(xnotes), JSON.stringify(xmeta), JSON.stringify(acts), me(req), JSON.stringify(items)]);
    return { customer: custOut(r.rows[0]), version: await versionOf(year) };
  }));

  app.delete('/api/bizplan/customers/:id', gate, wrap(async (req) => {
    const id = Number(req.params.id); if (!Number.isInteger(id)) throw new Bad('bad_id');
    const cur = (await query(`SELECT * FROM bizplan_customers WHERE id = $1 AND deleted_at IS NULL`, [id])).rows[0];
    if (!cur) throw new Bad('not_found', 404);
    await guardRow(req, Number(cur.year), Number(cur.rep_id), cur.kind || 'rep');
    await query(`UPDATE bizplan_customers SET deleted_at = now(), updated_by = $2 WHERE id = $1`, [id, me(req)]);
    return { ok: true, version: await versionOf(Number(cur.year)) };
  }));

  // 2027 캘린더 메모 — 누구나 작성, 작성자 표시, 수정/삭제는 작성자 또는 디렉터
  async function noteOwned(req, id) {
    if (!Number.isInteger(id)) throw new Bad('bad_id');
    const cur = (await query(`SELECT * FROM bizplan_notes WHERE id = $1 AND deleted_at IS NULL`, [id])).rows[0];
    if (!cur) throw new Bad('not_found', 404);
    if (Number(cur.created_by) !== me(req) && !isDir(req)) throw new Bad('not_your_note', 403);
    return cur;
  }
  const noteById = async (id) => noteOut((await query(`SELECT n.*, u.name AS author FROM bizplan_notes n JOIN users u ON u.id = n.created_by WHERE n.id = $1`, [id])).rows[0]);
  app.post('/api/bizplan/:year/notes', gate, wrap(async (req, reply) => {
    const year = parseYear(req.params.year), b = req.body || {};
    const month = Number(b.month);
    if (!Number.isInteger(month) || month < 1 || month > 12) throw new Bad('bad_month');
    const body = cleanNote(b.body);
    const r = await query(`INSERT INTO bizplan_notes (year, month, body, created_by, updated_by) VALUES ($1,$2,$3,$4,$4) RETURNING id`, [year, month, body, me(req)]);
    reply.code(201);
    return { ok: true, note: await noteById(r.rows[0].id), version: await versionOf(year) };
  }));
  app.put('/api/bizplan/notes/:id', gate, wrap(async (req) => {
    const id = Number(req.params.id), cur = await noteOwned(req, id);
    const body = cleanNote(req.body?.body);
    await query(`UPDATE bizplan_notes SET body = $2, updated_by = $3, updated_at = now() WHERE id = $1`, [id, body, me(req)]);
    return { ok: true, note: await noteById(id), version: await versionOf(Number(cur.year)) };
  }));
  app.delete('/api/bizplan/notes/:id', gate, wrap(async (req) => {
    const id = Number(req.params.id), cur = await noteOwned(req, id);
    await query(`UPDATE bizplan_notes SET deleted_at = now(), updated_by = $2, updated_at = now() WHERE id = $1`, [id, me(req)]);
    return { ok: true, version: await versionOf(Number(cur.year)) };
  }));
}
