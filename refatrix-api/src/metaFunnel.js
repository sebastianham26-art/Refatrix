// =====================================================================
// Refatrix ERP · metaFunnel.js — Meta 광고 문의 → 매출 전환 개선 추적 (1209 · 2026-12-09 디렉터)
//
//   「매출이 적은 원인은 카탈로그 부족 · 재고 부족 · 견적 부족 · 매출 부족으로 귀결된다. 개선되고 있는지를
//    영업 할당 · 실적 화면에서 실시간 그래프로 — 리포트(11월) 막대 수량을 기준으로, 진행 중인 광고 캠페인의 위치를 % 로.
//    캠페인은 여러 개 골라 색으로 · 항목을 누르면 그 통계에 들어간 대화만 본다」
//
//   단계(대화 1건 = 한 단계까지 감)
//     recv  접수       손님 메시지가 있는 문의(사내 번호 제외)
//     reply 답장       사람 답장(광고 자동응답 · Meta 기록 · ERP 챗봇 · 수신동의 제외) — WhatsApp 은 ERP 에서 직접 보낸 것도
//     parts 부품 파악  부품 매칭 결과(m_items › ai_items)에 코드 · 후보 · 카탈로그 없음 중 하나라도
//     code  코드 확인  부품 파악 중 카탈로그 없음(sin_catalogo)이 없는 것          ↘ cat     카탈로그 없음
//     stock 전부 재고  코드가 모두 지금 재고 > 0 · 직원이 「재고 없음」이라고 답하지 않음
//                                                                        ↘ nostock 재고 없음(하나도 없음 · 직원 「sin existencia」 답)
//                                                                        ↘ set     세트 미구성(일부만 있음)
//     price 가격 나감  전부 재고 중 사람 답장에 가격($ · pesos · MXN 금액)이 나감 · 또는 상태 「매출」 ↘ noprice 견적 못 나감
//     sale  매출       상태 「매출(venta)」                                    ↘ nosale  매출 안 됨
//   재고는 지금 기준(products.stock_qty). 기준선(10 · 11월)은 리포트에서 대화를 확인해 고친 숫자를 그대로 쓴다.
// =====================================================================
import { query } from './db.js';
import { markMetaKinds, portalHideInfo, isInternalPhone } from './leadPortal.js';
import { isBotText } from './metaLeadsAi.js';
import { AD_EXPR } from './metaAds.js';

export const STAGES = ['recv', 'reply', 'parts', 'code', 'stock', 'price', 'sale'];
export const LOSSES = ['cat', 'nostock', 'set', 'noprice', 'nosale'];
// 리포트(「Meta 광고 문의 → 매출 전환 점검 리포트」 2026-12-03) — 대화 확인으로 고친 숫자
export const BASELINES = {
  '2026-11': { name: '기준 11월', recv: 771, reply: 598, parts: 336, code: 203, stock: 13, price: 4, sale: 2, cat: 133, nostock: 145, set: 45, noprice: 9, nosale: 2 },
  '2026-10': { name: '기준 10월', recv: 957, reply: 735, parts: 324, code: 229, stock: 15, price: 6, sale: null, cat: 95, nostock: 176, set: 38, noprice: 9, nosale: null },
};

const PRICE_RE = /(\$\s?\d[\d,.]*|\b\d{2,3}(?:[.,]\d{3})*(?:[.,]\d{1,2})?\s?(?:pesos|mxn|mn)\b|\bprecio\s*(?:es|de|:)?\s*(?:de\s*)?\$?\s?\d{2,})/i;
const NOSTOCK_RE = /(sin existencia|no (?:tenemos|contamos con) (?:existencia|stock|disponib)|se nos agot|agotad[oa]s?|no hay existencia|por el momento no (?:tenemos|contamos))/i;
export const hasPrice = (t) => PRICE_RE.test(String(t || ''));
export const saysNoStock = (t) => NOSTOCK_RE.test(String(t || ''));

// 대화 한 건 → 단계 · 빠진 이유
export function classify(row, stockOf, waManual = false) {
  const ms = markMetaKinds((Array.isArray(row.messages) ? row.messages : []).map((m) => ({ ...m })));
  const human = ms.filter((m) => m.me && m.kind !== 'auto' && m.kind !== 'event' && !isBotText(m.text));
  const out = { stage: 'recv', loss: null };
  if (!human.length && !waManual) return out;
  out.stage = 'reply';
  const items = (Array.isArray(row.items) ? row.items : []).filter((x) => x && ['ok', 'candidato', 'sin_catalogo'].includes(x.status));
  if (!items.length) return out;
  out.stage = 'parts';
  if (items.some((x) => x.status === 'sin_catalogo')) { out.loss = 'cat'; return out; }
  out.stage = 'code';
  // 자리(slot)마다 — 같은 자리 후보 중 하나라도 재고면 그 자리는 있음
  const slots = new Map();
  for (const x of items) { if (!x.code) continue; const k = (x.status === 'candidato' ? `c:${x.veh || ''}:${x.pieza || ''}:${x.side || ''}` : `o:${x.code}`); const v = (stockOf(x.code) || 0) > 0; slots.set(k, slots.get(k) || v); }
  const vals = [...slots.values()];
  const staffNo = human.some((m) => saysNoStock(m.text));
  if (!vals.length || vals.every((v) => !v)) { out.loss = 'nostock'; return out; }
  if (vals.some((v) => !v)) { out.loss = 'set'; return out; }
  if (staffNo) { out.loss = 'nostock'; return out; }      // 코드는 모두 재고지만 직원이 「재고 없음」이라고 답함
  out.stage = 'stock';
  const priced = row.status === 'venta' || human.some((m) => hasPrice(m.text));
  if (!priced) { out.loss = 'noprice'; return out; }
  out.stage = 'price';
  if (row.status !== 'venta') { out.loss = 'nosale'; return out; }
  out.stage = 'sale';
  return out;
}

// 대상 문의 — key: 'ad:<ad_id>' | 'month:YYYY-MM' | 'ads' (등록된 광고 전체 · 진행 중)
let cache = { at: 0, rows: null };
async function loadRows(q = query) {
  if (cache.rows && Date.now() - cache.at < 5 * 60000) return cache.rows;
  const hi = await portalHideInfo();
  const rows = (await q(
    `SELECT t.id, t.platform, t.thread_id, t.user_id, COALESCE(t.m_name, t.name) AS name, t.username, t.status, t.messages,
            COALESCE(t.m_items, t.ai_items) AS items, COALESCE(t.m_phone, t.ai_phone, t.a_phone) AS phone,
            COALESCE(NULLIF(t.m_tipo,''), NULLIF(t.ai_tipo,''), NULLIF(t.a_tipo,''), NULLIF(t.a_tipo_btn,'')) AS tipo,
            COALESCE(t.m_vehicles, t.ai_vehicles, t.a_vehicles) AS vehicles, COALESCE(t.m_parts, t.ai_parts, t.a_parts) AS parts,
            to_char(COALESCE(t.first_at, t.last_at) AT TIME ZONE 'America/Mexico_City', 'YYYY-MM') AS ym, COALESCE(t.first_at, t.last_at) AS first_at,
            t.assigned_to, u.name AS assigned_name, ${AD_EXPR} AS ad_id
       FROM meta_threads t LEFT JOIN users u ON u.id = t.assigned_to
      WHERE COALESCE(t.in_count, 0) > 0 AND COALESCE(t.first_at, t.last_at) > now() - interval '150 days'`)).rows
    .filter((r) => !(r.platform === 'whatsapp' && (isInternalPhone(r.user_id, hi.phones) || isInternalPhone(r.phone, hi.phones))));
  const codes = [...new Set(rows.flatMap((r) => (Array.isArray(r.items) ? r.items : []).map((x) => x && x.code).filter(Boolean)))];
  const stock = new Map();
  if (codes.length) for (const p of (await q(`SELECT code, stock_qty FROM products WHERE code = ANY($1) AND deleted_at IS NULL`, [codes])).rows) stock.set(p.code, Math.max(stock.get(p.code) || 0, Number(p.stock_qty) || 0));
  const waPhones = rows.filter((r) => r.platform === 'whatsapp').map((r) => String(r.user_id));
  const manual = new Set();
  if (waPhones.length) {
    try { for (const r of (await q(`SELECT DISTINCT phone FROM wa_messages WHERE direction='out' AND source='manual' AND ok IS NOT FALSE AND phone = ANY($1)`, [waPhones])).rows) manual.add(String(r.phone)); } catch (_) { /* wa_messages 없음 */ }
  }
  for (const r of rows) { const c = classify(r, (code) => stock.get(code) || 0, r.platform === 'whatsapp' && manual.has(String(r.user_id))); r.stage = c.stage; r.loss = c.loss; r.id = Number(r.id); }
  cache = { at: Date.now(), rows };
  return rows;
}
export function resetFunnelCache() { cache = { at: 0, rows: null }; }

const reached = (stage, s) => STAGES.indexOf(stage) >= STAGES.indexOf(s);
export function countOf(rows) {
  const c = Object.fromEntries([...STAGES, ...LOSSES].map((k) => [k, 0]));
  for (const r of rows) { for (const s of STAGES) if (reached(r.stage, s)) c[s]++; if (r.loss) c[r.loss]++; }
  return c;
}
const pick = (rows, key) => {
  if (key === 'ads') return rows.filter((r) => r.ad_id);
  if (key.startsWith('ad:')) { const id = key.slice(3); return rows.filter((r) => String(r.ad_id || '') === id); }
  if (key.startsWith('month:')) { const m = key.slice(6); return rows.filter((r) => r.ym === m); }
  return [];
};

// 캠페인 목록(등록한 광고 · 이번 달) + 고른 것 집계
export async function funnel({ keys = [], base = '2026-11' } = {}, q = query) {
  const rows = await loadRows(q);
  const ads = (await q(`SELECT ad_id, name, active FROM meta_ads ORDER BY active DESC, created_at DESC`).catch(() => ({ rows: [] }))).rows;
  const nByAd = new Map(); for (const r of rows) if (r.ad_id) nByAd.set(String(r.ad_id), (nByAd.get(String(r.ad_id)) || 0) + 1);
  const thisMonth = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Mexico_City', year: 'numeric', month: '2-digit' }).format(new Date());
  const campaigns = [
    ...ads.map((a) => ({ key: `ad:${a.ad_id}`, name: a.name, active: !!a.active, n: nByAd.get(String(a.ad_id)) || 0 })),
    { key: `month:${thisMonth}`, name: `${Number(thisMonth.slice(5))}월 누계`, active: true, n: rows.filter((r) => r.ym === thisMonth).length },
  ];
  const series = keys.slice(0, 8).map((k) => { const c = campaigns.find((x) => x.key === k); return c ? { key: k, name: c.name, counts: countOf(pick(rows, k)) } : null; }).filter(Boolean);
  const b = BASELINES[base] || BASELINES['2026-11'];
  return { base: { key: `month:${base}`, ym: base, ...b }, bases: Object.keys(BASELINES), campaigns, series, stages: STAGES, losses: LOSSES, updated_at: new Date(cache.at).toISOString() };
}

// 한 항목의 대화 목록 — stage(그 단계까지 간 것) 또는 loss(그 단계에서 빠진 것)
export async function funnelList({ key, item }, q = query) {
  const rows = pick(await loadRows(q), String(key || ''));
  const isStage = STAGES.includes(item);
  if (!isStage && !LOSSES.includes(item)) return null;
  const hit = rows.filter((r) => (isStage ? reached(r.stage, item) : r.loss === item));
  return hit.sort((a, b) => new Date(b.first_at) - new Date(a.first_at)).slice(0, 1000).map((r) => {
    const its = (Array.isArray(r.items) ? r.items : []).filter((x) => x && x.code).map((x) => x.code);
    return { id: r.id, name: r.name || r.username || null, platform: r.platform, at: r.first_at, tipo: r.tipo, vehicles: r.vehicles, parts: r.parts, codes: [...new Set(its)].slice(0, 8),
      status: r.status, stage: r.stage, loss: r.loss, assigned_name: r.assigned_name || null };
  });
}
