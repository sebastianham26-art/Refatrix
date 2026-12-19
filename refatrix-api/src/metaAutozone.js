// =====================================================================
// Refatrix ERP · metaAutozone.js — 1219c · 이름이 숫자 4자리 = AutoZone 매장 (0403 · 2026-12-19 디렉터)
//   「Meta 광고 문의 목록에서 이름이 숫자 4자리인 대화는 업종/지역을 Autozone 으로 — Autozone 만 따로 보려고.
//    숫자 4자리는 AutoZone Mexico 매장 번호 — 지역을 특정. 이 카테고리는 플랫폼에 안 보이기가 기본」
//   · 새로 잡힌 대화(az_store 없음)만: az_store · m_tipo='Autozone'(비어 있을 때) · portal_hidden=true — 한 번만(뒤에 직원이 바꾸면 그대로)
//   · 지역: autozone_stores 에 그 번호가 있으면 m_state · m_city(비어 있을 때)
//   · 2분마다 + 가져오기 끝날 때(kickAutozone)
// =====================================================================
import { query } from './db.js';

export const AZ_TIPO = 'Autozone';
export const isStoreName = (name) => /^\s*\d{4}\s*$/.test(String(name || ''));

let probe = null; let probeAt = 0;
export async function azReady(q = query) {
  if (probe !== null && Date.now() - probeAt < 60000) return probe;
  try { probe = (await q(`SELECT to_regclass('public.autozone_stores') AS t`)).rows[0].t != null; } catch (_) { probe = false; }
  probeAt = Date.now(); return probe;
}
export function resetAzReady() { probe = null; probeAt = 0; }

// 새 대화 표시 + 지역 채우기 → {tagged, located}
export async function tagAutozone(q = query) {
  if (!(await azReady(q))) return { skipped: 'not_ready' };
  const tagged = (await q(
    `UPDATE meta_threads SET az_store = btrim(name), az_tagged_at = now(),
            m_tipo = COALESCE(m_tipo, $1),
            portal_hidden = true, portal_hidden_at = COALESCE(portal_hidden_at, now())
      WHERE az_store IS NULL AND btrim(COALESCE(name, '')) ~ '^[0-9]{4}$' RETURNING id`, [AZ_TIPO])).rowCount;
  const located = await fillRegions(q);
  return { tagged, located };
}
// 매장 표에 지역이 있는 번호 → 대화의 주 · 도시(비어 있거나, 예전에 매장 표에서 채운 값일 때)
export async function fillRegions(q = query, storeNo = null, prev = null) {
  const args = [];
  let cond = `t.az_store = s.store_no AND s.state IS NOT NULL AND (t.m_state IS NULL`;
  if (prev && prev.state) { args.push(prev.state); cond += ` OR t.m_state = $${args.length}`; }
  cond += ')';
  if (storeNo) { args.push(storeNo); cond += ` AND s.store_no = $${args.length}`; }
  return (await q(`UPDATE meta_threads t SET m_state = s.state, m_city = COALESCE(s.city, t.m_city) FROM autozone_stores s WHERE ${cond}`, args)).rowCount;
}

let timer = null;
export function kickAutozone(log = null) {
  if (timer) return;
  timer = setTimeout(() => { timer = null; tagAutozone().catch((e) => log && log.warn({ err: String(e && e.message) }, '[autozone] tag failed')); }, 300);
}
export function startAutozoneWorker(app) {
  if (process.env.META_AZ_WORKER === '0') return;
  const tick = () => tagAutozone().catch((e) => app && app.log.warn({ err: String(e && e.message) }, '[autozone] tag failed'));
  const t = setInterval(tick, 120000); if (t.unref) t.unref();
  setTimeout(tick, 15000).unref?.();
}
