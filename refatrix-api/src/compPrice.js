// =====================================================================
// Refatrix ERP · compPrice.js  (2026-12-16 · 0394)
// 가격 마스터 ⑤-3 경쟁사 BAW · GROB 가격 리스트 — SYD 리스트(priceMaster.js)와 같은 규칙을 브랜드별로.
//
//   · 리스트 = 한 브랜드의 가격표 한 벌(기준일). 같은 브랜드의 바로 앞 리스트와 코드별로 비교한다.
//   · CTR 연결(저장하지 않고 볼 때마다 계산):
//       ⓐ 크로스레퍼런스 마스터 — 그 브랜드 코드가 있는 마스터 행 → 같은 행 SYD(ERP 대응품번) 또는 CTR 칸 → CTR
//       ⓑ 제품 교차참조(product_xref_codes) — 그 브랜드로 등록된 코드
//   · 한 CTR 에 같은 브랜드 코드가 여럿이면 기준 가격 = 가장 높은 값(SYD 와 같은 결정).
//   · 제품 마스터 가격(products.*)은 바꾸지 않는다.
// =====================================================================
import { query } from './db.js';
import { parseSydRows, mxToday, prevSydList, compareSydCounts, currentSydListId, syncCurrentSyd, sydDescReady } from './priceMaster.js';
import { normCode, normBrand, activeVersionId, masterRows, competitorCodesFor } from './xrefMaster.js';

/** 이 화면에서 받는 브랜드(표시 순서). 서버는 크로스레퍼런스 경쟁사 5개를 받아 두고, 화면은 BAW · GROB 만 보여 준다. */
export const COMP_PRICE_BRANDS = ['BAW', 'GROB', 'VAZLO', 'KYB', 'MOOG'];
export function compBrand(b) {
  const k = normBrand(b);
  return k && COMP_PRICE_BRANDS.includes(k) ? k : null;
}

// ── 반쪽배포 안전장치: 0394 전이면 503 ──
let readyFlag = false, readyAt = 0;
export async function compPriceReady(exec = query) {
  if (readyFlag) return true;
  if (Date.now() - readyAt < 30000) return false;
  readyAt = Date.now();
  try { readyFlag = !!(await exec(`SELECT to_regclass('public.comp_price_items') AS t`)).rows[0].t; } catch (_) { readyFlag = false; }
  return readyFlag;
}
export function setCompPriceReady(v) { readyFlag = !!v; readyAt = Date.now(); }

/** 파일 줄 → 저장할 항목. SYD 파서와 같은 규칙(코드 정규화 · 0 이하 오류 · 중복은 첫 값). */
export function parseCompRows(rows) { return parseSydRows(rows); }

/** 같은 브랜드에서 이 리스트 바로 앞(기준일 → id 순) */
export async function prevCompList(exec, id) {
  const r = (await exec(
    `SELECT p.id FROM comp_price_lists p, comp_price_lists c
      WHERE c.id = $1 AND p.brand = c.brand AND p.id <> c.id AND (p.list_date, p.id) < (c.list_date, c.id)
      ORDER BY p.list_date DESC, p.id DESC LIMIT 1`, [id])).rows[0];
  return r ? Number(r.id) : null;
}
export async function latestCompListId(exec, brand, today = null) {
  const r = today
    ? (await exec(`SELECT id FROM comp_price_lists WHERE brand=$1 AND list_date <= $2::date ORDER BY list_date DESC, id DESC LIMIT 1`, [brand, today])).rows[0]
    : (await exec(`SELECT id FROM comp_price_lists WHERE brand=$1 ORDER BY list_date DESC, id DESC LIMIT 1`, [brand])).rows[0];
  return r ? Number(r.id) : null;
}
/** 1216f · 지금 유효한 리스트 = 기준일 ≤ 오늘(멕시코) 중 최신. 미래 기준일 리스트(일괄 % 예약)는 그날부터. */
export const currentCompListId = (exec, brand, today = mxToday()) => latestCompListId(exec, brand, today);
export async function compareCompCounts(exec, listId, prevId) {
  if (!prevId) {
    const n = (await exec(`SELECT COUNT(*)::int AS n FROM comp_price_items WHERE list_id=$1`, [listId])).rows[0].n;
    return { up: null, down: null, same: null, new: null, gone: null, codes: n };
  }
  const a = (await exec(
    `SELECT COALESCE(SUM(CASE WHEN b.code_norm IS NOT NULL AND a.price > b.price THEN 1 ELSE 0 END),0)::int AS up,
            COALESCE(SUM(CASE WHEN b.code_norm IS NOT NULL AND a.price < b.price THEN 1 ELSE 0 END),0)::int AS down,
            COALESCE(SUM(CASE WHEN b.code_norm IS NOT NULL AND a.price = b.price THEN 1 ELSE 0 END),0)::int AS same,
            COALESCE(SUM(CASE WHEN b.code_norm IS NULL THEN 1 ELSE 0 END),0)::int AS new
       FROM comp_price_items a
       LEFT JOIN comp_price_items b ON b.list_id = $2 AND b.code_norm = a.code_norm
      WHERE a.list_id = $1`, [listId, prevId])).rows[0];
  const g = (await exec(
    `SELECT COUNT(*)::int AS n FROM comp_price_items b
      WHERE b.list_id = $2 AND b.code_norm NOT IN (SELECT a.code_norm FROM comp_price_items a WHERE a.list_id = $1)`,
    [listId, prevId])).rows[0];
  return { up: a.up, down: a.down, same: a.same, new: a.new, gone: g.n };
}

/**
 * 브랜드 코드(정규화) → 연결된 CTR 제품.
 *   반환 Map(norm → [{ product_id, code, name, list_price, list_price_syd, via:'master'|'xref' }])  — 코드순
 */
export async function compLinks(brand, norms, exec = query) {
  const out = new Map();
  const b = compBrand(brand);
  const list = [...new Set((norms || []).map(normCode).filter(Boolean))];
  if (!b || !list.length) return out;
  const pick = new Map();   // norm → Map(product_id → via)
  const add = (n, pid, via) => {
    if (!pick.has(n)) pick.set(n, new Map());
    const m = pick.get(n); if (!m.has(pid)) m.set(pid, via);
  };
  // ⓐ 크로스레퍼런스 마스터
  const vid = await activeVersionId(exec);
  if (vid) {
    const hits = (await exec(
      `SELECT row_no, norm_code FROM xref_master_codes WHERE version_id=$1 AND brand=$2 AND norm_code = ANY($3::text[])`,
      [vid, b, list])).rows;
    if (hits.length) {
      const rows = await masterRows(vid, hits.map((h) => h.row_no), exec);
      for (const h of hits) {
        const r = rows.get(Number(h.row_no)); if (!r) continue;
        for (const p of r.products) add(h.norm_code, Number(p.product_id), 'master');
      }
    }
  }
  // ⓑ 제품 교차참조 — 브랜드 표기(GROB1 · VASLO …)는 normBrand 로 맞춘다
  try {
    const xr = (await exec(
      `SELECT x.norm_code, x.brand, x.product_id FROM product_xref_codes x
         JOIN products p ON p.id = x.product_id AND p.deleted_at IS NULL
        WHERE x.norm_code = ANY($1::text[])`, [list])).rows;
    for (const r of xr) if (normBrand(r.brand) === b) add(r.norm_code, Number(r.product_id), 'xref');
  } catch (_) { /* 0130 미적용 */ }
  if (!pick.size) return out;
  const ids = [...new Set([...pick.values()].flatMap((m) => [...m.keys()]))];
  const prods = new Map((await exec(
    `SELECT id, code, name, list_price, list_price_syd FROM products WHERE id = ANY($1::bigint[]) AND deleted_at IS NULL`, [ids])).rows
    .map((p) => [Number(p.id), p]));
  for (const [n, m] of pick) {
    const arr = [];
    for (const [pid, via] of m) {
      const p = prods.get(pid); if (!p) continue;
      arr.push({ product_id: pid, code: p.code, name: p.name || null,
        list_price: p.list_price == null ? null : Number(p.list_price),
        list_price_syd: p.list_price_syd == null ? null : Number(p.list_price_syd), via });
    }
    if (arr.length) out.set(n, arr.sort((x, y) => String(x.code).localeCompare(String(y.code))));
  }
  return out;
}

/**
 * CTR 코드들 → 브랜드별 경쟁사 가격(가장 최신 리스트 기준).
 *   가격 비교 앱 · 다른 화면용. 한 CTR 에 그 브랜드 코드가 여럿이면 가장 높은 값.
 *   반환 Map(CTR → { BRAND: { price, code, codes:[…], list_id, list_date } | { price:null, codes:[…] } })
 */
export async function compPricesFor(ctrCodes, brands = ['BAW', 'GROB'], exec = query) {
  const out = new Map();
  const want = [...new Set((brands || []).map(compBrand).filter(Boolean))];
  const codes = [...new Set((ctrCodes || []).map((c) => String(c == null ? '' : c).trim()).filter(Boolean))];
  if (!want.length || !codes.length) return out;
  const cc = await competitorCodesFor(codes, want, exec);   // Map(CTR → { BRAND:[code…] })
  for (const b of want) {
    const lid = await currentCompListId(exec, b);   // 1216f · 예약(미래) 리스트는 적용일부터
    const L = lid ? (await exec(`SELECT to_char(list_date,'YYYY-MM-DD') AS d FROM comp_price_lists WHERE id=$1`, [lid])).rows[0] : null;
    const norms = new Set();
    for (const v of cc.values()) for (const c of (v[b] || [])) norms.add(normCode(c));
    const price = new Map();
    if (lid && norms.size) {
      const it = (await exec(`SELECT code_norm, code, price FROM comp_price_items WHERE list_id=$1 AND code_norm = ANY($2::text[])`,
        [lid, [...norms]])).rows;
      for (const r of it) price.set(r.code_norm, { code: r.code, price: Number(r.price) });
    }
    for (const ctr of codes) {
      const list = ((cc.get(ctr) || {})[b]) || [];
      let best = null;
      for (const c of list) { const p = price.get(normCode(c)); if (p && (!best || p.price > best.price)) best = p; }
      if (!out.has(ctr)) out.set(ctr, {});
      out.get(ctr)[b] = best
        ? { price: best.price, code: best.code, codes: list, list_id: lid, list_date: L ? L.d : null }
        : { price: null, code: null, codes: list, list_id: lid, list_date: L ? L.d : null };
    }
  }
  return out;
}


// ── 1216f · 일괄 % 인상·인하(적용일 예약) ─────────────────────────────
//   기준 리스트 = 그 브랜드에서 기준일 ≤ 적용일 인 리스트 중 최신. 새 리스트 = 기준 × (1 + pct/100), 0.01 반올림, 기준일 = 적용일.
//   SYD 는 syd_price_lists(대응품번 · 제품 SYD List 동기화), BAW · GROB … 는 comp_price_lists.
export const ADJ_BRANDS = ['SYD', 'BAW', 'GROB', 'VAZLO', 'KYB', 'MOOG'];
export function adjBrand(b) { const k = normBrand(b); return k && ADJ_BRANDS.includes(k) ? k : null; }
export async function adjustCompetitorPrices(c, { brand, pct, eff, note = null, userId = null, today = mxToday() }) {
  const q = c.query.bind(c);
  const f = 1 + Number(pct) / 100;
  const isSyd = brand === 'SYD';
  const T = isSyd ? { L: 'syd_price_lists', I: 'syd_price_items', N: 'syd_norm' } : { L: 'comp_price_lists', I: 'comp_price_items', N: 'code_norm' };
  const bw = isSyd ? '' : ' AND brand = $2';
  const base = (await q(
    `SELECT id, to_char(list_date,'YYYY-MM-DD') AS d FROM ${T.L} WHERE list_date <= $1::date${bw} ORDER BY list_date DESC, id DESC LIMIT 1`,
    isSyd ? [eff] : [eff, brand])).rows[0];
  if (!base) return { error: 'no_base_list' };
  const baseId = Number(base.id);
  const sign = pct > 0 ? '+' : '';
  const autoNote = `일괄 ${sign}${pct}% (기준 리스트 ${base.d})` + (note ? ` · ${note}` : '');
  const n = (await q(`SELECT COUNT(*)::int AS n FROM ${T.I} WHERE list_id=$1`, [baseId])).rows[0].n;
  if (!n) return { error: 'empty_base_list' };
  let id;
  if (isSyd) {
    id = Number((await q(
      `INSERT INTO syd_price_lists (list_date, file_name, code_count, dup_count, note, created_by, adj_pct, base_list_id)
       VALUES ($1,$2,$3,0,$4,$5,$6,$7) RETURNING id`, [eff, `일괄 ${sign}${pct}%`, n, autoNote.slice(0, 300), userId, pct, baseId])).rows[0].id);
    const desc = await sydDescReady(q);
    await q(`INSERT INTO syd_price_items (list_id, syd_norm, syd_code, price, familia${desc ? ', descripcion' : ''})
             SELECT $1, syd_norm, syd_code, ROUND(price * $2::numeric, 2), familia${desc ? ', descripcion' : ''} FROM syd_price_items WHERE list_id = $3`, [id, f, baseId]);
  } else {
    id = Number((await q(
      `INSERT INTO comp_price_lists (brand, list_date, file_name, code_count, dup_count, note, created_by, adj_pct, base_list_id)
       VALUES ($1,$2,$3,$4,0,$5,$6,$7,$8) RETURNING id`, [brand, eff, `일괄 ${sign}${pct}%`, n, autoNote.slice(0, 300), userId, pct, baseId])).rows[0].id);
    await q(`INSERT INTO comp_price_items (list_id, code_norm, code, price, familia, descripcion)
             SELECT $1, code_norm, code, ROUND(price * $2::numeric, 2), familia, descripcion FROM comp_price_items WHERE list_id = $3`, [id, f, baseId]);
  }
  // 비교 대상(바로 앞) · 바로 뒤 리스트의 비교 대상 다시 맞춤
  const prevOf = isSyd ? (x) => prevSydList(q, x) : (x) => prevCompList(q, x);
  const cmpOf = isSyd ? (a, b) => compareSydCounts(q, a, b) : (a, b) => compareCompCounts(q, a, b);
  const setCmp = (lid, p, cm) => q(`UPDATE ${T.L} SET prev_list_id=$2, up_count=$3, down_count=$4, same_count=$5, new_count=$6, gone_count=$7 WHERE id=$1`,
    [lid, p, cm.up, cm.down, cm.same, cm.new, cm.gone]);
  const prev = await prevOf(id); await setCmp(id, prev, await cmpOf(id, prev));
  const next = (await q(
    `SELECT x.id FROM ${T.L} x, ${T.L} c WHERE c.id=$1 AND x.id<>c.id${isSyd ? '' : ' AND x.brand=c.brand'}
        AND (x.list_date, x.id) > (c.list_date, c.id) ORDER BY x.list_date, x.id LIMIT 1`, [id])).rows[0];
  if (next) { const nid = Number(next.id); await setCmp(nid, id, await cmpOf(nid, id)); }
  let synced = 0;
  if (isSyd && eff <= today && (await currentSydListId(q, today)) === id) synced = await syncCurrentSyd(q, today);
  return { id, brand, list_date: eff, codes: n, pct, base_list_id: baseId, base_list_date: base.d, scheduled: eff > today, synced };
}
