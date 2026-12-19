// =====================================================================
// Refatrix ERP · metaAskInfo.js — 1219 · 「모델만 말한 손님」에게 부품 · 연식 자동 질문 (0402 · 2026-12-19 디렉터)
//
//   「차종 · 연식 · 찾는 부품이 대화에 나오면 ERP 가 부품을 쉽게 찾는다. 그런데 모델만, 또는 모델 · 연식만 말하면
//    부품을 찾을 수 없다. 견적을 위해 모델 · 연식 · 찾는 부품을 물어보는 행위를 자동으로 — 제한을 두고,
//    모델만 나와서 부품을 특정하지 못할 경우에만」
//
//   보내는 조건(모두 맞아야 함 · 문의마다 한 번만)
//     ① Facebook(Messenger) 문의 · 상태 「신규」 · 댓글로 시작된 대화 아님
//     ② 대화에 차종(모델)은 있고 부품은 없음 — 규칙 추출(손님 대화 전체) + AI 결과 + 직원이 고친 값 + 부품번호 매칭 모두 확인
//     ③ 사람(직원 · 포털) 답장이 아직 없음 — 자동 응답 · 봇 안내문은 사람 답장이 아님
//     ④ 마지막 메시지가 손님 것 · 그 뒤 delay_min(기본 3분) 지남 · 24시간 안(Messenger 보통 답장 창)
//     ⑤ 손님이 사진 · 첨부를 보냈으면 보내지 않음(사진에 부품이 있을 수 있음)
//     ⑥ 설정이 켜져 있고 오늘(멕시코시티) 보낸 수 < daily_cap
//   보낸 글은 봇 안내문(isBotText)으로 잡혀 「답장 필요」는 그대로 남는다 — 손님이 답하면 담당자가 이어서.
// =====================================================================
import { query } from './db.js';
import { mergeConversation, liveMessages } from './leadPortal.js';
import { isBotText } from './metaLeadsAi.js';
import { extractLead } from './metaLeadExtract.js';
import { chatReady, sendMessenger, commentRefOf } from './metaPageMsgs.js';
import { kickReplyForPsid } from './metaReply.js';

export const ASK_PREFIX = 'Gracias por escribirnos 🙌 Para cotizarle';
const EXAMPLES = '(por ejemplo: horquilla, rótula, terminal, bujes o amortiguador)';

let probe = null; let probeAt = 0;
export async function askReady(q = query) {
  if (probe !== null && Date.now() - probeAt < 60000) return probe;
  try { probe = (await q(`SELECT to_regclass('public.meta_ask_settings') AS t`)).rows[0].t != null; } catch (_) { probe = false; }
  probeAt = Date.now(); return probe;
}
export function resetAskReady() { probe = null; probeAt = 0; }

export async function getAskSettings(q = query) {
  const r = (await q(`SELECT enabled, delay_min, daily_cap, updated_at FROM meta_ask_settings WHERE id=1`)).rows[0];
  return r || { enabled: true, delay_min: 3, daily_cap: 150, updated_at: null };
}

// 차종 문자열 하나(「Nissan March 2019」)에 연식이 있나
const hasYear = (v) => /(?<!\d)(19[6-9]\d|20[0-3]\d)(?!\d)/.test(String(v || ''));
const firstOf = (s) => String(s || '').split(/\s*;\s*/).map((x) => x.trim()).filter(Boolean);

// 대화 → 판단 {ask, reason, vehicle, year_missing}
export function judge(t, messages) {
  const ms = Array.isArray(messages) ? messages : [];
  const customer = ms.filter((m) => m && !m.me && m.kind !== 'event');
  if (!customer.length) return { ask: false, reason: 'no_customer' };
  const human = ms.filter((m) => m && m.me && m.kind !== 'auto' && m.kind !== 'event' && !m.bot && m.src !== 'bot' && !isBotText(m.text));
  if (human.length) return { ask: false, reason: 'human_replied' };
  if (ms.some((m) => m && m.src === 'bot')) return { ask: false, reason: 'already_asked' };
  const last = ms.filter((m) => m && m.kind !== 'event').slice(-1)[0];
  if (!last || last.me) return { ask: false, reason: 'last_not_customer' };
  if (customer.some((m) => !String(m.text || '').trim() || /^\[(adjunto|attachment)\]$/i.test(String(m.text).trim()))) return { ask: false, reason: 'attachment' };
  const rule = extractLead(customer.map((m) => m.text || '').join('\n'));
  const vehicles = [...new Set([...firstOf(t.m_vehicles), ...firstOf(rule.vehicles), ...firstOf(t.ai_vehicles)])];
  const parts = [...firstOf(t.m_parts), ...firstOf(rule.parts), ...firstOf(t.ai_parts)];
  const items = (Array.isArray(t.items) ? t.items : []).filter((i) => i && (i.code || i.pieza));
  if (!vehicles.length) return { ask: false, reason: 'no_vehicle' };
  if (parts.length || items.length) return { ask: false, reason: 'has_part' };
  const vehicle = vehicles.find(hasYear) || vehicles[0];
  return { ask: true, reason: 'model_only', vehicle, year_missing: !vehicles.some(hasYear), last_at: last.at };
}

export function askText({ vehicle, year_missing }) {
  const v = String(vehicle || '').trim();
  return year_missing
    ? `${ASK_PREFIX}, ¿qué pieza necesita para su ${v} y de qué año es? ${EXAMPLES}`
    : `${ASK_PREFIX}, ¿qué pieza necesita para su ${v}? ${EXAMPLES}`;
}

export const askState = { running: false, last_run: null, last: null };

// 한 번 돌기 — 후보를 보고 조건 맞는 문의에 보냄
export async function runAskInfo({ now = new Date(), q = query, log = null, ids = null } = {}) {
  if (askState.running) return { skipped: 'running' };
  if (!(await askReady(q)) || !(await chatReady(q))) return { skipped: 'not_ready' };
  askState.running = true;
  const out = { checked: 0, sent: 0, failed: 0, skipped: {} };
  try {
    const s = await getAskSettings(q);
    if (!s.enabled) return { ...out, skipped: 'off' };
    const today = Number((await q(`SELECT count(*)::int n FROM meta_threads WHERE ask_info_at IS NOT NULL AND ask_info_error IS NULL
                                     AND (ask_info_at AT TIME ZONE 'America/Mexico_City')::date = ($1::timestamptz AT TIME ZONE 'America/Mexico_City')::date`, [now])).rows[0].n);
    let room = Math.max(0, Number(s.daily_cap) - today);
    if (!room) return { ...out, skipped: 'daily_cap' };
    // 후보: Messenger · 신규 · 아직 안 물어봄 · 최근 24시간 안에 손님 메시지(웹훅 실시간 포함)
    const rows = (await q(
      `SELECT t.id, t.user_id AS psid, t.messages, t.status, t.m_vehicles, t.m_parts, t.ai_vehicles, t.ai_parts, COALESCE(t.m_items, t.ai_items) AS items
         FROM meta_threads t
        WHERE t.platform = 'messenger' AND t.status = 'nuevo' AND t.ask_info_at IS NULL AND t.user_id IS NOT NULL
          ${ids ? 'AND t.id = ANY($2::bigint[])' : ''}
          AND GREATEST(COALESCE(t.last_in_at, t.last_at, '-infinity'::timestamptz),
                       COALESCE((SELECT max(p.at) FROM meta_page_messages p WHERE p.psid = t.user_id AND p.direction = 'in'), '-infinity'::timestamptz))
              > $1::timestamptz - interval '24 hours'
        ORDER BY t.id DESC LIMIT 300`, ids ? [now, ids] : [now])).rows;
    for (const t of rows) {
      if (!room) break;
      out.checked++;
      if (commentRefOf(t.messages)) { out.skipped.comment = (out.skipped.comment || 0) + 1; continue; }
      const ms = mergeConversation(t.messages, await liveMessages(t.psid).catch(() => []));
      const j = judge(t, ms);
      if (!j.ask) { out.skipped[j.reason] = (out.skipped[j.reason] || 0) + 1; continue; }
      const age = (now.getTime() - new Date(j.last_at).getTime()) / 60000;
      if (age < Number(s.delay_min)) { out.skipped.waiting = (out.skipped.waiting || 0) + 1; continue; }
      if (age > 24 * 60) { out.skipped.window = (out.skipped.window || 0) + 1; continue; }
      // 먼저 표시(두 번 보내지 않게) — 다른 워커 · 동시 실행 막기
      const claim = (await q(`UPDATE meta_threads SET ask_info_at = now(), ask_info_text = $2, ask_info_error = NULL WHERE id = $1 AND ask_info_at IS NULL RETURNING id`, [t.id, askText(j)])).rows[0];
      if (!claim) continue;
      const text = askText(j);
      const r = await sendMessenger(t.psid, text);
      if (!r.ok) {
        out.failed++;
        await q(`UPDATE meta_threads SET ask_info_error = $2 WHERE id = $1`, [t.id, String(r.error || 'send_failed').slice(0, 300)]);
        if (log) log.warn({ id: Number(t.id), err: r.error }, '[meta-ask] send failed');
        continue;
      }
      await q(`INSERT INTO meta_page_messages (psid, mid, direction, source, text, at) VALUES ($1,$2,'out','bot',$3,now())
               ON CONFLICT (mid) DO UPDATE SET source='bot', text=EXCLUDED.text`, [String(t.psid), r.mid, text]);
      kickReplyForPsid(t.psid);
      out.sent++; room--;
    }
    return out;
  } finally {
    askState.running = false; askState.last_run = new Date().toISOString(); askState.last = out;
  }
}

export function startAskInfoWorker(app) {
  if (process.env.META_ASK_WORKER === '0') return;
  const tick = () => runAskInfo({ log: app && app.log }).catch((e) => app && app.log.warn({ err: String(e && e.message) }, '[meta-ask] run failed'));
  const t = setInterval(tick, 60000); if (t.unref) t.unref();
  setTimeout(tick, 20000).unref?.();
}
