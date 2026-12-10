// =====================================================================
// Refatrix ERP · metaOffer.js — 1210 · 「🔎 부품번호 찾기 · 재고 · 오퍼」 (2026-12-10 디렉터)
//
//   「부품번호가 대화 중에 나오면 추천이 되고 있다. 단추 하나로 전체 대화에서 부품번호를 추천하고
//    재고 여부를 바로 확인해서 오퍼를 할 수 있게」
//
//   한 번에:
//     ① 차종 · 연식 · 부품 → 카탈로그 매칭(기존 matchThreads — 애매하면 AI 가 대화를 읽고 고름)
//     ② 대화 전체에 적힌 번호(CTR · SYD · 경쟁사 · OE)를 찾아 CTR 부품번호로(제품 코드 직접 · 크로스레퍼런스 마스터)
//     ③ 부품번호마다 가용재고(현재고 − 다른 견적 예약) · 입고 예정 · 정가 · 할인가(productInfo)
//   오퍼 문구는 화면에서 만들고(스페인어) 답장 칸에 넣는다 — 보내기는 직원이 누름.
// =====================================================================
import { query } from './db.js';
import { normCode, bridgeCodes } from './xrefMaster.js';
import { productInfo } from './leadPortal.js';

// 대화 글 → 번호 후보(정규화). 전화(10자리 숫자) · 연도 · 금액 · 짧은 것은 뺌 — 어차피 제품 · 마스터에 없는 건 걸리지 않음
export function codeTokens(texts) {
  const out = new Map();   // norm → 원문(처음 본 것)
  for (const t of texts) {
    const s = String(t || '');
    for (const m of s.matchAll(/[A-Za-z0-9][A-Za-z0-9\-./]{2,22}[A-Za-z0-9]/g)) {
      const raw = m[0]; const n = normCode(raw);
      if (n.length < 5 || n.length > 20 || !/\d/.test(n)) continue;
      if (/^\d+$/.test(n) && (n.length === 10 || n.length === 12 || n.length === 13)) continue;   // 전화번호
      if (/^(19|20)\d{2}$/.test(n)) continue;
      if (!/[A-Z]/.test(n) && !/[-./]/.test(raw) && n.length < 8) continue;   // 숫자만 짧은 것(금액 · 수량)
      if (!out.has(n)) out.set(n, raw);
      if (out.size >= 120) return out;
    }
  }
  return out;
}

// 대화 속 번호 → CTR 제품 [{code, via, said, brand}]
export async function codesFromChat(messages, q = query) {
  const texts = (Array.isArray(messages) ? messages : []).filter((m) => m && m.kind !== 'event').map((m) => m.text);
  const toks = codeTokens(texts);
  if (!toks.size) return [];
  const norms = [...toks.keys()];
  const found = new Map();   // CTR code → {code, via, said, brand}
  // 제품 코드 그대로(CTR)
  for (const p of (await q(`SELECT code, upper(regexp_replace(code, '[^A-Za-z0-9]', '', 'g')) AS n FROM products
                             WHERE deleted_at IS NULL AND upper(regexp_replace(code, '[^A-Za-z0-9]', '', 'g')) = ANY($1)`, [norms])).rows) {
    if (!found.has(p.code)) found.set(p.code, { code: p.code, via: 'ctr', said: toks.get(p.n) || p.code, brand: 'CTR' });
  }
  // 크로스레퍼런스 마스터(SYD · 경쟁사 · OE) → CTR
  let br = new Map();
  try { br = await bridgeCodes(norms, { exec: q }); } catch (_) { br = new Map(); }
  for (const [n, hits] of br) {
    for (const h of hits) for (const p of (h.products || [])) {
      if (!found.has(p.ctr_code)) found.set(p.ctr_code, { code: p.ctr_code, via: 'xref', said: toks.get(n) || h.code, brand: h.brand || null });
    }
  }
  return [...found.values()];
}

// 한 문의 → 오퍼 후보(재고 · 가격)
export async function offerScan(row, { discount = 0 } = {}, q = query) {
  const items = Array.isArray(row.items) ? row.items : [];
  const list = new Map();   // code → line
  const add = (code, o) => { const cur = list.get(code); if (cur) { cur.src = [...new Set([...cur.src, ...o.src])]; if (!cur.said && o.said) cur.said = o.said; if ((o.qty || 0) > (cur.qty || 0)) cur.qty = o.qty; return; } list.set(code, { code, qty: 1, ...o }); };
  for (const i of items) {
    if (!i || !i.code || !['ok', 'candidato'].includes(i.status)) continue;
    add(i.code, { src: [i.status === 'ok' ? 'match' : 'cand'], qty: Math.max(1, Number(i.qty) || 1), veh: i.veh || null, pieza: i.pieza || null, side: i.side || null });
  }
  for (const c of await codesFromChat(row.messages, q)) add(c.code, { src: ['chat'], said: c.said, brand: c.brand, qty: 1 });
  const info = await productInfo(null, Number(discount) || 0, [...list.keys()], q);
  const lines = [...list.values()].map((l) => {
    const p = info[l.code] || null;
    return { ...l, name: p ? p.name : null, found: !!p, active: p ? p.active : false, avail: p ? p.avail : 0, incoming: p ? p.incoming : 0, eta: p ? p.eta : null,
      list: p ? p.list : 0, price: p ? p.price : 0, kit: p && p.kit ? p.kit : undefined };
  }).filter((l) => l.found);
  // 재고 있는 것 먼저 · 그다음 대화에 적힌 것 · 코드 순
  lines.sort((a, b) => (b.avail > 0) - (a.avail > 0) || (b.src.includes('chat')) - (a.src.includes('chat')) || a.code.localeCompare(b.code));
  const missing = items.filter((i) => i && (i.status === 'sin_catalogo' || i.status === 'sin_vehiculo')).map((i) => ({ pieza: i.pieza || null, veh: i.veh || null, status: i.status }));
  return { lines, missing };
}
