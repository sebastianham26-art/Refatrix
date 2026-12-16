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
import { parseSydRows } from './priceMaster.js';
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
export async function latestCompListId(exec, brand) {
  const r = (await exec(`SELECT id FROM comp_price_lists WHERE brand=$1 ORDER BY list_date DESC, id DESC LIMIT 1`, [brand])).rows[0];
  return r ? Number(r.id) : null;
}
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
    const lid = await latestCompListId(exec, b);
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
