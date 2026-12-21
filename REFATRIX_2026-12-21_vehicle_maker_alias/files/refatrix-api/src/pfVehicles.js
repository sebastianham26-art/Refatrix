// =====================================================================
// Refatrix ERP · pfVehicles.js — REFATRIX Platform 신규 차종 (0346 · 2026-11-27)
//   POST /api/pf-catalog/vehicles   신규 차종 받기(없으면 201 · 있으면 200 existed + 12-02 갱신 규칙 mergeVehicle)
//   12-04 (v3) · mode:'append'(견적 OE 덧붙이기 · dup) · 기존 차종 찾기 = ERP 제품찾기 제조사 · 모델 목록까지(브랜드 반복 · 차체 단어 무시)
//              · OE 줄 연결 상태 linkLines(linked/unlinked · 그때그때 판정) · GET vehicles/oe(listVehicleOe)
//   GET  /api/pf-catalog/vehicles?q= 받은 차종 + ERP 에서 연결된 제품 수 · 적용차종 연식
//   그리고 제품찾기(차종) 목록 보충 — app-makers · app-models · app-years · vehicle-map 이 이 표도 함께 읽는다.
//
//   같은 차종 판정: 이름 키(vehicleMap.nameKey — 대소문자 · 공백 · 하이픈 · 점 · 악센트 무시)의 메이커|모델,
//                   또는 같은 ref. 제품찾기와 같은 키라서 'Geely Emgrand' = 'GEELY EMGRAND' = 'geely-emgrand'.
//   제품 연결은 이 표가 아니라 제품 마스터 적용차종(products.app → product_applications) 그대로다.
//   가격 · 재고 · 제품 데이터는 읽지도 쓰지도 않는다(oe 매칭 후보 조회만 — 코드만 돌려준다).
// =====================================================================
import { query } from './db.js';
import { nameKey, NK_SQL, MK_PARTS_SQL, MAKER_COND_SQL, MAKER_COND_ANY_SQL, makerCoreKey, makerKeys, makerParts, modelKeyVariants } from './vehicleMap.js';
import { normOe, parseOe } from './oeParse.js';

let readyFlag = false; let probeAt = 0;
/** 0346 적용 여부 — 긍정은 영구 캐시, 부정은 30초마다 다시 본다(반쪽배포 안전장치). */
export async function pfVehReady(exec = query) {
  if (readyFlag) return true;
  if (Date.now() - probeAt < 30000) return false;
  probeAt = Date.now();
  try { readyFlag = !!(await exec(`SELECT to_regclass('public.pf_vehicles') AS t`)).rows[0]?.t; } catch (_) { readyFlag = false; }
  return readyFlag;
}
export function setPfVehReady(v) { readyFlag = !!v; probeAt = Date.now(); }

const txt = (v, n) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, n);
const yearOf = (v) => {
  if (v == null || v === '') return null;
  const n = Number(v);
  return Number.isInteger(n) && n >= 1950 && n <= 2100 ? n : undefined;   // undefined = 잘못된 값
};
const intOf = (v) => { const n = Number(v); return Number.isFinite(n) && Math.abs(n) < 2e9 ? Math.round(n) : null; };

// ── 12-04 (v3) · 이름 비교 규칙 — 앞의 브랜드 반복 · 차체 단어 빼기 ──────────────────────
//   'KIA K3 Sedán' → 저장 이름 'K3 Sedán' · plain 키 'K3SEDAN' · core 키 'K3'(차체 단어 뺌)
//   기존 차종 찾기는 core 키까지 비교한다 — ERP 제품찾기 모델 'K3' 에 붙는다.
const BODY_WORDS = new Set(['SEDAN', 'HATCHBACK', 'HB', 'SW', 'WAGON', 'PICKUP', 'VAN', 'CAB']);
const words = (s) => String(s == null ? '' : s).normalize('NFD').replace(/[̀-ͯ]/g, '').normalize('NFC')
  .toUpperCase().split(/[^A-Z0-9가-힣]+/).filter(Boolean);
/** 모델 앞의 브랜드 반복을 뺀 원문 — 'KIA K3 Sedán' → 'K3 Sedán'(모델이 브랜드뿐이면 그대로) */
export function stripBrand(brand, model) {
  const bk = nameKey(brand);
  const parts = String(model == null ? '' : model).trim().split(/\s+/).filter(Boolean);
  if (!bk) return parts.join(' ');
  let acc = '';
  for (let i = 0; i < parts.length - 1; i++) {
    acc += nameKey(parts[i]);
    if (acc === bk) return parts.slice(i + 1).join(' ');
    if (!bk.startsWith(acc)) break;
  }
  return parts.join(' ');
}
/** 차체 단어(SEDAN · HATCHBACK · HB · SW · WAGON · PICKUP · PICK UP · VAN · CAB)를 뺀 이름 키 — 전부 차체 단어면 빼지 않는다 */
export function coreKey(model) {
  const ws = words(model); const out = [];
  for (let i = 0; i < ws.length; i++) {
    if (ws[i] === 'PICK' && ws[i + 1] === 'UP') { i++; continue; }
    if (BODY_WORDS.has(ws[i])) continue;
    out.push(ws[i]);
  }
  return (out.length ? out : ws).join('');
}
/** { full: 원문 키, plain: 브랜드 반복 뺀 키, core: 차체 단어까지 뺀 키 } */
export function modelKeys(brand, model) {
  const plain = stripBrand(brand, model);
  return { full: nameKey(model), plain: nameKey(plain), core: coreKey(plain) };
}

/** 요청 본문 → 저장값. 오류면 { error } */
export function normVehicleInput(b) {
  const src = b && typeof b === 'object' ? b : {};
  const brand = txt(src.brand, 80);
  const modelIn = txt(src.model, 120);
  const model = stripBrand(brand, modelIn);
  const keys = modelKeys(brand, modelIn);
  const brandKey = nameKey(brand), modelKey = keys.plain;
  if (!brand || !modelIn || !brandKey || !modelKey) return { error: 'brand/model 필수' };
  const yf = yearOf(src.year_from), yt = yearOf(src.year_to);
  if (yf === undefined || yt === undefined) return { error: 'year_from/year_to 는 1950~2100 정수 또는 null' };
  if (yf != null && yt != null && yt < yf) return { error: 'year_to 가 year_from 보다 앞섭니다' };
  const oe = (Array.isArray(src.oe) ? src.oe : []).slice(0, 300).map((o) => {
    const x = o && typeof o === 'object' ? o : {};
    const price = x.price == null || x.price === '' ? NaN : Number(x.price);
    return { cat: txt(x.cat, 60), pos: txt(x.pos, 60), oe: txt(x.oe, 60), price: Number.isFinite(price) ? price : null, src: txt(x.src, 200), ctr: txt(x.ctr, 120) };
  }).filter((o) => o.oe || o.cat);
  const kind = txt(src.kind, 20) || 'passenger';
  return {
    brand, model, model_in: modelIn, brand_key: brandKey, model_key: modelKey, full_key: keys.full, core_key: keys.core,
    norm_key: brandKey + '|' + modelKey,
    year_from: yf, year_to: yt == null ? null : yt,
    segment: txt(src.segment, 60), origin: txt(src.origin, 60), kind,
    source: txt(src.source, 60), ref: txt(src.ref, 160) || null,
    sales_ytd: src.sales_ytd == null || src.sales_ytd === '' ? null : intOf(src.sales_ytd),
    mode: String(src.mode || '').toLowerCase() === 'append' ? 'append' : 'replace',   // 12-04 · 없으면 11-28 규칙(replace)
    existing: src.existing === true || src.existing === 'true',
    oe,
  };
}

const OUT_COLS = `id, brand, model, year_from, year_to, segment, origin, kind, source, ref, sales_ytd, oe_ref, created_by,
                  to_char(created_at AT TIME ZONE 'America/Mexico_City','YYYY-MM-DD HH24:MI') AS created_at`;
const ROW_COLS = `${OUT_COLS}, brand_key, model_key, updated_at::text AS _rev`;
function outRow(r) {
  if (!r) return null;
  return {
    id: Number(r.id), brand: r.brand, model: r.model,
    year_from: r.year_from == null ? null : Number(r.year_from), year_to: r.year_to == null ? null : Number(r.year_to),
    segment: r.segment || '', origin: r.origin || '', kind: r.kind || '', source: r.source || '', ref: r.ref || null,
    sales_ytd: r.sales_ytd == null ? null : Number(r.sales_ytd), created_by: r.created_by || '', created_at: r.created_at || null,
    oe_ref: Array.isArray(r.oe_ref) ? r.oe_ref : [],
  };
}

/** 플랫폼 OE → ERP 제품 마스터 OE 와 같은 번호의 제품 후보(코드만). */
export async function oeMatches(oeList, exec = query) {
  const norms = [...new Set((oeList || []).flatMap((o) => (/[0-9]/.test(String((o && o.oe) || '')) ? parseOe(o.oe).map((t) => t.oe_norm) : [])).filter((n) => n && n.length >= 4))];
  if (!norms.length) return [];
  try {
    const rows = (await exec(
      `SELECT DISTINCT p.code, o.oe_code, o.oe_norm FROM product_oe_codes o
         JOIN products p ON p.id = o.product_id AND p.deleted_at IS NULL
        WHERE o.oe_norm = ANY($1::text[]) ORDER BY p.code LIMIT 200`, [norms])).rows;
    return rows.map((r) => ({ code: r.code, oe: r.oe_code }));
  } catch (_) { return []; }   // 0228 전(OE 분해표 없음) — 후보 없이 진행
}

/**
 * 12-04 · 차종 OE 줄마다 제품 연결 상태 — 저장하지 않고 그때그때 판정한다(그래서 confirm · oe-add · ERP 제품 수정으로
 *   제품 OE 칸에 번호가 들어가면 바로 linked 로 바뀐다).
 *   linked   = 줄의 OE(' // ' 여러 개 · 하이픈 무시)가 ERP 제품 OE 색인(product_oe_codes)에 있음, 또는 ctr 로 온 CTR 제품이 있음
 *   unlinked = 둘 다 아님(미연결 OE — CTR 연결 · 신규 개발 대상)
 *   returns [{ cat, pos, oe, status, products:[code…] }] — 들어온 순서 그대로
 */
export async function linkLines(lines, exec = query) {
  const list = Array.isArray(lines) ? lines : [];
  const toks = list.map((o) => (/[0-9]/.test(String((o && o.oe) || '')) ? parseOe(o.oe).map((t) => t.oe_norm).filter((n) => n && n.length >= 4) : []));
  const ctrs = list.map((o) => String((o && o.ctr) || '').split(/\s*\/\/\s*/).map((s) => s.trim().toUpperCase()).filter(Boolean));
  const norms = [...new Set(toks.flat())], codes = [...new Set(ctrs.flat())];
  const byNorm = new Map(); const known = new Map();
  if (norms.length) {
    try {
      const rows = (await exec(
        `SELECT DISTINCT o.oe_norm, p.code FROM product_oe_codes o JOIN products p ON p.id = o.product_id AND p.deleted_at IS NULL
          WHERE o.oe_norm = ANY($1::text[]) ORDER BY p.code`, [norms])).rows;
      for (const r of rows) { if (!byNorm.has(r.oe_norm)) byNorm.set(r.oe_norm, []); byNorm.get(r.oe_norm).push(r.code); }
    } catch (_) { /* 0228 전 — OE 로는 연결 없음 */ }
  }
  if (codes.length) {
    try {
      const rows = (await exec(`SELECT upper(btrim(code)) AS k, code FROM products WHERE deleted_at IS NULL AND upper(btrim(code)) = ANY($1::text[])`, [codes])).rows;
      for (const r of rows) known.set(r.k, r.code);
    } catch (_) { /* 무시 */ }
  }
  return list.map((o, i) => {
    const set = new Set();
    for (const n of toks[i]) for (const c of byNorm.get(n) || []) set.add(c);
    for (const c of ctrs[i]) if (known.has(c)) set.add(known.get(c));
    const products = [...set];
    return { cat: (o && o.cat) || '', pos: (o && o.pos) || '', oe: (o && o.oe) || '', status: products.length ? 'linked' : 'unlinked', products };
  });
}

/** oe_ref 한 줄의 자리(replace 규칙) — 같은 cat + pos 면 같은 자리(대소문자 · 공백 무시). 둘 다 비면 OE 번호로. */
const oeSlot = (o) => {
  const c = txt(o && o.cat, 60).toUpperCase(), p = txt(o && o.pos, 60).toUpperCase();
  return c || p ? c + '|' + p : 'OE|' + normOe(o && o.oe);
};
/** OE 비교 키 — ' // ' 여러 개면 정규화해 정렬(순서 · 하이픈 무시) */
const oeKeyOf = (o) => {
  const raw = String((o && o.oe) || '');
  const t = /[0-9]/.test(raw) ? [...new Set(parseOe(raw).map((x) => x.oe_norm))].sort() : [];
  return t.length ? t.join('/') : normOe(raw);
};
/** append 규칙의 같은 줄 = (cat, pos, OE 정규화) */
const appendKey = (o) => txt(o && o.cat, 60).toUpperCase() + '|' + txt(o && o.pos, 60).toUpperCase() + '|' + oeKeyOf(o);
const samePrice = (a, b) => (a == null && b == null) || (a != null && b != null && Math.abs(Number(a) - Number(b)) < 0.005);
const stampLine = (o, s) => ({ cat: o.cat || '', pos: o.pos || '', oe: o.oe || '', price: o.price == null ? null : o.price,
  src: o.src || '', ctr: o.ctr || '', by: s.by || '', at: s.at || null });
export const OE_LINES_MAX = 2000;   // 한 차종 OE 줄 상한(append 로 계속 쌓여도)

/**
 * 12-04 · OE 줄 합치기 (순수 함수)
 *   append  : (cat, pos, OE 정규화) 가 이미 있으면 dup — price · src · ctr · 날짜(at)만 최신으로. 없으면 새 줄.
 *             같은 cat + pos 에 다른 OE 가 와도 기존 줄을 지우지 않는다.
 *   replace : 11-28 규칙 — 같은 cat + pos 는 새 값으로 바꾸고 새 자리는 뒤에. OE 번호 · 단가가 같으면 dup.
 *   빈 배열이면 아무것도 바꾸지 않는다.  returns { list, oe(새 줄 · 바뀐 줄), dup, changed }
 */
export function mergeOe(curList, inc, mode = 'replace', stamp = {}) {
  const cur = Array.isArray(curList) ? curList : [];
  const list = cur.map((o) => ({ ...o }));
  let oe = 0, dup = 0;
  if (!Array.isArray(inc) || !inc.length) return { list, oe, dup, changed: false };
  if (mode === 'append') {
    const at = new Map(list.map((o, i) => [appendKey(o), i]));
    for (const o of inc) {
      const k = appendKey(o);
      if (at.has(k)) {
        const i = at.get(k); const old = list[i]; dup++;
        list[i] = { ...old, price: o.price != null ? o.price : (old.price == null ? null : old.price),
          src: o.src || old.src || '', ctr: o.ctr || old.ctr || '', at: stamp.at || old.at || null };
      } else if (list.length < OE_LINES_MAX) { at.set(k, list.length); list.push(stampLine(o, stamp)); oe++; }
    }
  } else {
    const at = new Map(list.map((o, i) => [oeSlot(o), i]));
    for (const o of inc) {
      const k = oeSlot(o);
      if (at.has(k)) {
        const i = at.get(k); const old = list[i];
        if (normOe(old.oe) !== normOe(o.oe) || !samePrice(old.price, o.price)) { oe++; list[i] = stampLine(o, stamp); }
        else { dup++; list[i] = { ...old, src: o.src || old.src || '', ctr: o.ctr || old.ctr || '' }; }
      } else if (list.length < OE_LINES_MAX) { at.set(k, list.length); list.push(stampLine(o, stamp)); oe++; }
    }
  }
  return { list, oe, dup, changed: JSON.stringify(list) !== JSON.stringify(cur) };
}

/**
 * 이미 있는 차종에 다시 온 값 → 바꿀 것만 (순수 함수).
 *   oe_ref     : mergeOe(mode) — append(12-04) 또는 replace(11-28 · mode 없을 때)
 *   sales_ytd · segment · origin : 새 값이 있으면(비어 있지 않으면) 갱신.
 *   year_from · year_to : 비어 있을 때만 채운다 — 이미 값이 있으면(사람이 고친 값 포함) 덮어쓰지 않는다.
 *                         채워도 year_to < year_from 이 되면 채우지 않는다.
 *   returns { set:{col:value}, fields:[…], oe:n, dup:n }
 */
export function mergeVehicle(cur, v, stamp = {}) {
  const set = {}; const fields = [];
  if (v.sales_ytd != null && (cur.sales_ytd == null || Number(cur.sales_ytd) !== Number(v.sales_ytd))) { set.sales_ytd = v.sales_ytd; fields.push('sales_ytd'); }
  for (const f of ['segment', 'origin']) if (v[f] && v[f] !== (cur[f] || '')) { set[f] = v[f]; fields.push(f); }
  const curYf = cur.year_from == null ? null : Number(cur.year_from);
  const curYt = cur.year_to == null ? null : Number(cur.year_to);
  if (curYf == null && v.year_from != null && (curYt == null || v.year_from <= curYt)) { set.year_from = v.year_from; fields.push('year_from'); }
  const yf = set.year_from != null ? set.year_from : curYf;
  if (curYt == null && v.year_to != null && (yf == null || v.year_to >= yf)) { set.year_to = v.year_to; fields.push('year_to'); }
  const m = mergeOe(cur.oe_ref, v.oe, v.mode, stamp);
  if (m.changed) set.oe_ref = m.list;
  return { set, fields, oe: m.oe, dup: m.dup };
}

/** ERP 제품찾기 모델 중 같은 차종(순수) — rows [{k, m, n}] · 순위: plain 키 = > 원문 키 = > core 키(그 모델 키가 core 면 우선) · 같은 순위면 제품 많은 것 */
export function pickErpModel(rows, v) {
  let best = null, rank = 9;
  for (const r of rows || []) {
    if (!r || !r.k) continue;
    const k = String(r.k); const ck = coreKey(stripBrand(v.brand, r.m));
    let rk = 9;
    if (k === v.model_key) rk = 0;
    else if (k === v.full_key) rk = 1;
    else if (ck && ck === v.core_key) rk = k === v.core_key ? 2 : 3;
    if (rk === 9) continue;
    if (rk < rank || (rk === rank && best && (Number(r.n) || 0) > best.n)) { best = { k, model: r.m, n: Number(r.n) || 0 }; rank = rk; }
  }
  return best ? { ...best, how: ['plain', 'full', 'core', 'core'][rank] } : null;
}
/** ERP 제품찾기의 제조사 · 모델 목록(제품 적용차종 product_applications)에서 같은 차종 */
export async function findErpModel(v, exec = query) {
  try {
    const rows = (await exec(
      `SELECT ${NK_SQL('model')} AS k, MIN(model) AS m, COUNT(DISTINCT product_id)::int AS n FROM product_applications
        WHERE model IS NOT NULL AND model <> '' AND ${MAKER_COND_ANY_SQL('maker', 1)} GROUP BY 1`, [await makerKeySet(v.brand, exec)])).rows;   // 12-21 · 꼬리말 무시
    return pickErpModel(rows, v);
  } catch (_) { return null; }
}
/** 받은 차종 표(pf_vehicles)에서 같은 차종 — ① 같은 ref ② 같은 메이커의 plain · 원문 · core 키 */
async function findPfRow(v, exec) {
  if (v.ref) {
    const r = (await exec(`SELECT ${ROW_COLS} FROM pf_vehicles WHERE ref = $1 LIMIT 1`, [v.ref])).rows[0];
    if (r) return { row: r, how: 'ref' };
  }
  const rows = (await exec(`SELECT ${ROW_COLS} FROM pf_vehicles WHERE brand_key = $1 ORDER BY id`, [v.brand_key])).rows;
  const hit = rows.find((r) => r.model_key === v.model_key) || rows.find((r) => r.model_key === v.full_key)
    || rows.find((r) => coreKey(stripBrand(r.brand, r.model)) === v.core_key);
  return hit ? { row: hit, how: 'name' } : null;
}

/**
 * 받기 — 12-04 (v3)
 *   ① 같은 차종 찾기: 같은 ref → 받은 차종 이름(core 키까지) → ERP 제품찾기 제조사 · 모델 목록(product_applications).
 *      ERP 목록에서 찾으면 그 ERP 모델 이름 · 키로 저장한다(그래서 제품찾기 KIA → K3 에 바로 붙는다) · existed:true.
 *      예전에 플랫폼 이름으로 따로 만들어진 줄('KIA K3 Sedán')이 있으면 ERP 모델 키로 옮긴다(fields 'erp_key').
 *      ref 는 그 차종에 ref 가 비어 있을 때 저장한다.
 *   ② 정보 갱신 · ③ OE 저장: mergeVehicle(mode append | replace)
 *   못 찾으면 새로 만든다(existed:false · existing:true 였으면 warn).
 *   동시에 두 번 오면 ON CONFLICT 로 하나만 생기고 늦은 쪽은 갱신으로 처리한다.
 *   갱신은 읽은 판(updated_at)이 그대로일 때만 쓴다 — 그사이 바뀌었으면 다시 읽고 한 번 더.
 *   returns { existed, created, how:'ref'|'name'|'erp'|'new', erp:{model,how}|null, vehicle, updated:{oe,dup,fields}, warn }
 */
export async function receiveVehicle(v, { by = '' } = {}, exec = query) {
  const stamp = { by: String(by || '').slice(0, 80), at: new Date().toISOString() };
  const byId = async (id) => (await exec(`SELECT ${ROW_COLS} FROM pf_vehicles WHERE id = $1`, [id])).rows[0];
  const erp = await findErpModel(v, exec);
  const erpOut = erp ? { model: erp.model, how: erp.how, products: erp.n } : null;
  const warn = (how) => (v.existing && how === 'new' ? '기존 차종을 찾지 못해 새로 만듦' : '');

  const update = async (ex, how, extraFields = []) => {
    for (let n = 0; n < 3 && ex; n++) {
      const m = mergeVehicle(outRow(ex), v, stamp);
      if (v.ref && !ex.ref) { m.set.ref = v.ref; m.fields.push('ref'); }
      const fields = [...extraFields, ...m.fields];
      const cols = Object.keys(m.set);
      if (!cols.length) return { existed: true, created: false, how, erp: erpOut, vehicle: outRow(ex), updated: { oe: 0, dup: m.dup, fields }, warn: '' };
      const vals = cols.map((c) => (c === 'oe_ref' ? JSON.stringify(m.set[c]) : m.set[c]));
      const sets = cols.map((c, i) => `${c} = $${i + 1}${c === 'oe_ref' ? '::jsonb' : ''}`);
      vals.push(ex.id, ex._rev);
      const up = (await exec(
        `UPDATE pf_vehicles SET ${sets.join(', ')}, updated_at = now()
          WHERE id = $${vals.length - 1} AND updated_at::text = $${vals.length}
          RETURNING ${OUT_COLS}`, vals)).rows[0];
      if (up) return { existed: true, created: false, how, erp: erpOut, vehicle: outRow(up), updated: { oe: m.oe, dup: m.dup, fields }, warn: '' };
      ex = await byId(ex.id);   // 그사이 다른 요청이 고쳤다 — 새 값 기준으로 다시
    }
    return { existed: true, created: false, how, erp: erpOut, vehicle: outRow(ex), updated: { oe: 0, dup: 0, fields: extraFields }, warn: '' };
  };

  const f = await findPfRow(v, exec);
  if (f) {
    let row = f.row; const extra = [];
    if (erp && row.model_key !== erp.k) {   // 플랫폼 이름으로 만들어진 줄 → ERP 모델 키로
      const nk = v.brand_key + '|' + erp.k;
      const taken = (await exec(`SELECT id FROM pf_vehicles WHERE norm_key = $1 AND id <> $2 LIMIT 1`, [nk, row.id])).rows[0];
      if (!taken) {
        const up = (await exec(
          `UPDATE pf_vehicles SET model = $1, brand_key = $2, model_key = $3, norm_key = $4, updated_at = now() WHERE id = $5 RETURNING id`,
          [erp.model, v.brand_key, erp.k, nk, row.id])).rows[0];
        if (up) { row = await byId(row.id); extra.push('erp_key'); }
      }
    }
    return update(row, f.how, extra);
  }

  // 없음 → 새 줄. ERP 제품찾기에 같은 차종이 있으면 그 이름 · 키로(existed:true)
  const model = erp ? erp.model : v.model, modelKey = erp ? erp.k : v.model_key;
  const nk = v.brand_key + '|' + modelKey;
  const m0 = mergeOe([], v.oe, v.mode, stamp);
  const ins = (await exec(
    `INSERT INTO pf_vehicles (brand, model, brand_key, model_key, norm_key, year_from, year_to, segment, origin, kind, source, ref, sales_ytd, oe_ref, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14::jsonb,$15)
     ON CONFLICT DO NOTHING
     RETURNING ${OUT_COLS}`,
    [v.brand, model, v.brand_key, modelKey, nk, v.year_from, v.year_to, v.segment, v.origin, v.kind,
      v.source, v.ref, v.sales_ytd, JSON.stringify(m0.list), stamp.by])).rows[0];
  if (ins) {
    const how = erp ? 'erp' : 'new';
    return { existed: !!erp, created: true, how, erp: erpOut, vehicle: outRow(ins), updated: { oe: m0.oe, dup: m0.dup, fields: [] }, warn: warn(how) };
  }
  // 동시에 다른 요청이 먼저 만들었다 — 그 줄을 갱신
  const again = (await exec(`SELECT ${ROW_COLS} FROM pf_vehicles WHERE norm_key = $1 OR ($2::text IS NOT NULL AND ref = $2) ORDER BY id LIMIT 1`, [nk, v.ref])).rows[0];
  return update(again, 'name');
}

/** OE 줄 수 · 미연결 수 (차종 목록용) */
async function oeCounts(rows, exec) {
  const flat = [];
  rows.forEach((r, i) => (Array.isArray(r.oe_ref) ? r.oe_ref : []).forEach((o) => { if (o && /[0-9]/.test(String(o.oe || ''))) flat.push({ i, o }); }));
  const cnt = rows.map(() => ({ n: 0, u: 0 }));
  if (!flat.length) return cnt;
  const st = await linkLines(flat.map((x) => x.o), exec);
  st.forEach((s, j) => { const c = cnt[flat[j].i]; c.n++; if (s.status === 'unlinked') c.u++; });
  return cnt;
}

/**
 * 목록 — 받은 차종마다 ERP 에서 그 차종(메이커 낱개 · 모델 이름 키)에 연결된 제품 수와 적용차종 연식 범위.
 *   year_from/year_to 는 플랫폼이 보낸 값 그대로, app_year_from/app_year_to 는 ERP 제품 마스터에서 다듬은 값.
 *   12-04 · oe_lines(차종 OE 줄 수) · oe_unlinked(그중 미연결) · q 가 비면 시장 데이터 차종 + ref 가 있는 차종 전부
 */
export async function listVehicles({ q = '', limit } = {}, exec = query) {
  const params = [];
  let where = '';
  const qq = txt(q, 80);
  if (qq) {
    params.push('%' + qq + '%', '%' + nameKey(qq) + '%');
    where = `WHERE (v.brand || ' ' || v.model) ILIKE $1 OR v.ref ILIKE $1 OR (v.brand_key || v.model_key) LIKE $2`;
  } else {
    where = `WHERE v.source IN ('refatrix-market', '') OR v.ref IS NOT NULL`;
  }
  const lim = Math.max(1, Math.min(2000, parseInt(limit, 10) || 1000));
  const rows = (await exec(
    `SELECT v.id, v.brand, v.model, v.year_from, v.year_to, v.segment, v.origin, v.kind, v.source, v.ref, v.sales_ytd, v.created_by, v.oe_ref,
            to_char(v.created_at AT TIME ZONE 'America/Mexico_City','YYYY-MM-DD HH24:MI') AS created_at,
            COALESCE(a.n, 0) AS products, a.y0, a.y1
       FROM pf_vehicles v
       LEFT JOIN LATERAL (
         SELECT COUNT(DISTINCT pa.product_id)::int AS n, MIN(pa.year_from) AS y0, MAX(pa.year_to) AS y1
           FROM product_applications pa JOIN products p ON p.id = pa.product_id AND p.deleted_at IS NULL
          WHERE ${NK_SQL('pa.model')} = v.model_key
            AND EXISTS (SELECT 1 FROM unnest(${MK_PARTS_SQL('pa.maker')}) AS mkp(x) WHERE ${NK_SQL('mkp.x')} = v.brand_key)
       ) a ON true
       ${where}
      ORDER BY v.brand_key, v.model_key
      LIMIT ${lim}`, params)).rows;
  const cnt = await oeCounts(rows, exec);
  return rows.map((r, i) => ({
    id: Number(r.id), brand: r.brand, model: r.model,
    year_from: r.year_from == null ? null : Number(r.year_from), year_to: r.year_to == null ? null : Number(r.year_to),
    segment: r.segment || '', origin: r.origin || '', kind: r.kind || '', source: r.source || '', ref: r.ref || null,
    sales_ytd: r.sales_ytd == null ? null : Number(r.sales_ytd), created_by: r.created_by || '', created_at: r.created_at,
    products: Number(r.products) || 0,
    app_year_from: r.y0 == null ? null : Number(r.y0), app_year_to: r.y1 == null ? null : Number(r.y1),
    oe_lines: cnt[i].n, oe_unlinked: cnt[i].u,
  }));
}

/**
 * 12-04 · 차종 OE 목록 — GET /api/pf-catalog/vehicles/oe · ERP 제품 검색(견적 OE)
 *   linked = 'false'(기본 · 미연결만) | 'true' | 'all'
 *   q      = OE(하이픈 무시 · 부분) · 브랜드 · 모델 · 품목 · 위치 / oeOnly 면 OE 번호로만
 *   OE 칸에 숫자가 없는 메모(예: 'VIENE EN LA HORQUILLA')는 OE 가 아니라서 뺀다.
 *   id = '<차종 id>-<줄 순번>'
 */
export async function listVehicleOe({ linked = 'false', q = '', limit, oeOnly = false } = {}, exec = query) {
  const lim = Math.max(1, Math.min(2000, parseInt(limit, 10) || 500));
  const qq = txt(q, 80); const qn = normOe(qq); const qk = nameKey(qq);
  if (oeOnly && qn.length < 4) return { items: [], total: 0 };
  const rows = (await exec(
    `SELECT id, brand, model, oe_ref FROM pf_vehicles WHERE jsonb_typeof(oe_ref) = 'array' AND jsonb_array_length(oe_ref) > 0
      ORDER BY brand_key, model_key, id`)).rows;
  const flat = [];
  for (const r of rows) {
    (Array.isArray(r.oe_ref) ? r.oe_ref : []).forEach((o, i) => {
      if (!o || !/[0-9]/.test(String(o.oe || ''))) return;
      if (qq) {
        const hitOe = qn.length >= 3 && normOe(o.oe).includes(qn);
        const hitTxt = !oeOnly && !!qk && nameKey(`${r.brand} ${r.model} ${o.cat || ''} ${o.pos || ''}`).includes(qk);
        if (!hitOe && !hitTxt) return;
      }
      flat.push({ r, o, i });
    });
  }
  const st = flat.length ? await linkLines(flat.map((x) => x.o), exec) : [];
  const want = linked === 'true' ? 'linked' : (linked === 'all' ? null : 'unlinked');
  const items = [];
  flat.forEach((x, j) => {
    const s = st[j];
    if (want && s.status !== want) return;
    items.push({
      id: `${x.r.id}-${x.i}`, vehicle_id: Number(x.r.id), brand: x.r.brand, model: x.r.model,
      cat: x.o.cat || '', pos: x.o.pos || '', oe: x.o.oe, price: x.o.price == null ? null : Number(x.o.price),
      src: x.o.src || '', ctr: x.o.ctr || '', status: s.status, products: s.products, by: x.o.by || '', at: x.o.at || null,
    });
  });
  return { items: items.slice(0, lim), total: items.length };
}

// ── 제품찾기 목록 보충 (표가 없으면 빈 목록 — 기존 동작 그대로) ─────────────────────
const curYear = () => new Date().getFullYear();

// ── 2026-12-21 · 같은 메이커 키 모음 — 'MG' 를 고르면 플랫폼 'MG Motor' 차종도, 'MG Motor' 면 ERP 'MG' 적용차종도 ──
//   꼬리말(MOTOR · MOTORS · AUTO · CORPORATION …)만 다른 메이커를 하나로 본다(vehicleMap.makerCoreKey).
//   ERP 적용차종 메이커 · 받은 차종 브랜드 표기를 60초 캐시로 훑어 같은 core 키인 표기의 이름 키를 모은다.
let mkCache = { at: 0, rows: null };
export function resetMakerKeyCache() { mkCache = { at: 0, rows: null }; }
async function knownMakerNames(exec) {
  if (mkCache.rows && Date.now() - mkCache.at < 60000) return mkCache.rows;
  const names = new Set();
  try {
    for (const r of (await exec(`SELECT DISTINCT maker FROM product_applications WHERE maker IS NOT NULL AND maker <> ''`)).rows)
      for (const x of makerParts(r.maker)) names.add(x);
  } catch (_) { /* 표 없음 */ }
  if (await pfVehReady(exec)) {
    try { for (const r of (await exec(`SELECT DISTINCT brand FROM pf_vehicles`)).rows) if (r.brand) names.add(r.brand); } catch (_) {}
  }
  mkCache = { at: Date.now(), rows: [...names] };
  return mkCache.rows;
}
/** 메이커 원문 → 같은 메이커로 볼 이름 키 배열(원문 키가 맨 앞) */
export async function makerKeySet(maker, exec = query) {
  const base = makerKeys(maker);
  if (!base.length) return [];
  const core = makerCoreKey(maker);
  const out = new Set(base);
  for (const n of await knownMakerNames(exec)) if (makerCoreKey(n) === core) out.add(nameKey(n));
  return [...out];
}
const keyArr = (k) => (Array.isArray(k) ? k : [k]).filter(Boolean);
/** 메이커 드롭다운 보충 — [{k, v, n:0}] (n 은 제품 적용 건수가 아니므로 0) */
export async function extraMakerRows(exec = query) {
  if (!(await pfVehReady(exec))) return [];
  try {
    return (await exec(`SELECT brand_key AS k, brand AS v FROM pf_vehicles GROUP BY 1, 2`)).rows.map((r) => ({ k: r.k, v: r.v, n: 0, pf: true }));
  } catch (_) { return []; }
}
/** 모델 드롭다운 보충 — 메이커 키 · 연식(선택). 연식을 고르면 범위 안(끝 연식 비면 열린 범위)만, 시작 연식이 없는 차종은 연식 미선택일 때만. */
export async function extraModelRows({ makerKey = '', year = null } = {}, exec = query) {
  if (!(await pfVehReady(exec))) return [];
  const params = []; const conds = ['true'];
  if (keyArr(makerKey).length) { params.push(keyArr(makerKey)); conds.push(`brand_key = ANY($${params.length}::text[])`); }   // 12-21 · 키 배열도
  if (year != null) { params.push(year); conds.push(`year_from IS NOT NULL AND year_from <= $${params.length} AND (year_to IS NULL OR year_to >= $${params.length})`); }
  try {
    // 11-27i 모델 칸 연식 범위(Versa  2012~2025)와 같은 모양 — 끝 연식이 비면 올해 + 1
    return (await exec(`SELECT model_key AS k, model AS v, MIN(year_from) AS y0, MAX(COALESCE(year_to, GREATEST(year_from, $${params.length + 1}::int))) AS y1
                          FROM pf_vehicles WHERE ${conds.join(' AND ')} GROUP BY 1, 2`, [...params, curYear() + 1]))
      .rows.map((r) => ({ k: r.k, v: r.v, n: 0, pf: true, y0: r.y0 == null ? null : Number(r.y0), y1: r.y1 == null ? null : Number(r.y1) }));
  } catch (_) { return []; }
}
/** 연식 드롭다운 보충 — 끝 연식이 비면 올해 + 1 까지 */
export async function extraYears({ makerKey = '', modelKey = '' } = {}, exec = query) {
  if (!(await pfVehReady(exec))) return [];
  const params = [curYear() + 1]; const conds = ['year_from IS NOT NULL'];
  if (keyArr(makerKey).length) { params.push(keyArr(makerKey)); conds.push(`brand_key = ANY($${params.length}::text[])`); }
  if (keyArr(modelKey).length) { params.push(keyArr(modelKey)); conds.push(`model_key = ANY($${params.length}::text[])`); }
  try {
    return (await exec(
      `SELECT DISTINCT y FROM pf_vehicles, generate_series(year_from, GREATEST(year_from, COALESCE(year_to, $1::int))) AS y
        WHERE ${conds.join(' AND ')}`, params)).rows.map((r) => Number(r.y));
  } catch (_) { return []; }
}
/** 차량 도면 — 고른 차종이 플랫폼 신규 차종이면 그 기록(연결된 제품이 없을 때 안내 · OE 참고). */
export async function vehicleRef({ maker = '', model = '' } = {}, exec = query) {
  if (!(await pfVehReady(exec))) return null;
  const bk = nameKey(maker), mk = nameKey(model);
  if (!bk || !mk) return null;
  try {
    // 12-21 · 메이커 꼬리말 무시('MG' ↔ 'MG Motor') · 모델 앞 브랜드 반복 무시('MG MG 5' ↔ 'MG5') — 원문 키가 같은 줄을 먼저
    const bks = await makerKeySet(maker, exec);
    const mks = [...new Set([mk, nameKey(stripBrand(maker, model)), nameKey(stripBrand(makerCoreKey(maker), model)), ...modelKeyVariants(maker, model)].filter(Boolean))];
    const r = (await exec(`SELECT ${OUT_COLS} FROM pf_vehicles WHERE brand_key = ANY($1::text[]) AND model_key = ANY($2::text[])
                            ORDER BY (brand_key = $3) DESC, (model_key = $4) DESC, id LIMIT 1`, [bks, mks, bk, mk])).rows[0];
    return outRow(r);
  } catch (_) { return null; }
}
