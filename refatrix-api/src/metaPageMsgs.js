// =====================================================================
// Refatrix ERP · metaPageMsgs.js — Messenger 메시지 실시간 기록 · 보내기 (0300 · 2026-10-26)
//
//   고객 포털에서 refaccionaria 가 Facebook(Messenger) 문의 손님과 대화하기 위한 아래층.
//   · 웹훅(object=page)으로 오는 메시지를 meta_page_messages 에 쌓는다
//       손님 → 페이지 : direction=in  · source=customer
//       페이지 → 손님 : 에코(is_echo). 포털이 보낸 것은 보낼 때 이미 mid 로 저장돼 있어 그대로(source=portal),
//                       그 밖(Meta Business Suite 에서 직원이 보냄)은 source=staff
//     ⚠ 직원 답장(에코)을 받으려면 앱 웹훅의 Page 구독에 `message_echoes` 를 켜야 한다(인수인계 참고).
//   · 손님이 쓰거나 우리가 보내면 그 문의의 살아 있는 선점(lead_portal_claims) 만료를 「지금 + 선점 일수」로 늘린다.
//   · 보내기: POST /{page-id}/messages (messaging_type=RESPONSE) — Meta 24시간 창 안에서만.
//   Instagram 은 이번 범위가 아니다(디렉터 결정: Facebook 만).
// =====================================================================
import { query } from './db.js';
import { resolvePage, metaPageId } from './metaLeads.js';

const apiVer = () => process.env.META_GRAPH_VERSION || process.env.WHATSAPP_API_VERSION || 'v20.0';
export const WINDOW_MS = 24 * 3600 * 1000;
// 1104d · 2026-11-04 디렉터: Facebook 대화는 막지 않는다. ERP 는 시간으로 미리 막지 않고 보내 본다.
//   Meta: 광고(Click to Messenger)로 시작한 대화는 2026-09-28 부터 보통 답장 창이 최대 7일(권한 불필요).
//   Meta 가 창 밖이라 거절하면 HUMAN_AGENT 태그로 한 번 더(이 앱에 Human Agent 권한이 있을 때만 통과 · 없으면 그대로 거절).
export const HUMAN_AGENT_MS = 7 * 24 * 3600 * 1000;
export const humanAgentOn = () => process.env.META_HUMAN_AGENT !== '0';

let ready = false; let probe = 0;
export async function chatReady(q = query) {
  if (ready) return true;
  if (Date.now() - probe < 30000) return false;
  probe = Date.now();
  try { ready = (await q(`SELECT 1 FROM information_schema.tables WHERE table_name='meta_page_messages'`)).rows.length > 0; }
  catch (_) { ready = false; }
  return ready;
}
export function setChatReady(v) { ready = !!v; probe = Date.now(); }

// 웹훅 본문 → 메시지 목록(Messenger 만 · 글자가 없는 첨부는 「[adjunto]」)
export function pageMessagesOf(body) {
  const out = [];
  if (!body || body.object !== 'page' || !Array.isArray(body.entry)) return out;
  for (const e of body.entry) {
    const pageId = e && e.id ? String(e.id) : null;
    for (const ev of (e && e.messaging) || []) {
      const m = ev && ev.message; if (!m || !m.mid) continue;
      const echo = !!m.is_echo;
      const psid = String(echo ? (ev.recipient && ev.recipient.id) || '' : (ev.sender && ev.sender.id) || '');
      if (!psid || (pageId && psid === pageId)) continue;
      const ts = Number(ev.timestamp);
      const text = typeof m.text === 'string' && m.text ? m.text.slice(0, 4000)
        : (Array.isArray(m.attachments) && m.attachments.length ? '[adjunto]' : null);
      out.push({ psid, mid: String(m.mid), direction: echo ? 'out' : 'in', source: echo ? 'staff' : 'customer', text,
        at: Number.isFinite(ts) && ts > 0 ? new Date(ts > 1e12 ? ts : ts * 1000) : new Date() });
    }
  }
  return out;
}

export async function claimDays(q = query) {
  try { const r = (await q(`SELECT claim_days FROM lead_portal_settings WHERE id=1`)).rows[0]; return r ? Number(r.claim_days) || 3 : 3; }
  catch (_) { return 3; }
}
// 그 손님(PSID)의 Messenger 문의에 걸린 살아 있는 선점을 늘린다
export async function extendClaimsForPsid(psid, q = query) {
  const days = await claimDays(q);
  await q(`UPDATE lead_portal_claims c SET expires_at = GREATEST(c.expires_at, now() + ($2 || ' days')::interval)
            FROM meta_threads t
           WHERE t.id = c.thread_id AND t.platform = 'messenger' AND t.user_id = $1
             AND c.released_at IS NULL AND c.expires_at > now()`, [psid, String(days)]);
}

export async function savePageMessages(body, q = query) {
  const list = pageMessagesOf(body);
  const out = { messages: list.length, stored: 0 };
  if (!list.length || !(await chatReady(q))) return out;
  const touched = new Set();
  for (const m of list) {
    try {
      const r = await q(
        `INSERT INTO meta_page_messages (psid, mid, direction, source, text, at) VALUES ($1,$2,$3,$4,$5,$6)
         ON CONFLICT (mid) DO NOTHING RETURNING id`, [m.psid, m.mid, m.direction, m.source, m.text, m.at]);
      // 1105c · 디렉터: Refatrix 직원 답장(에코)은 선점과 무관 — 손님 메시지만 선점을 늘린다
      if (r.rows.length) { out.stored++; if (m.direction === 'in') touched.add(m.psid);
        import('./metaReply.js').then((x) => x.kickReplyForPsid(m.psid)).catch(() => {}); }   // 0331 · 답장 필요 표시 바로
    } catch (_) { /* 표 없음 등 — 웹훅은 계속 */ }
  }
  for (const psid of touched) { try { await extendClaimsForPsid(psid, q); } catch (_) {} }
  return out;
}

// ── 보내기 ──
let postOverride = null;               // 시험용 — (url, body) => {ok,status,json}
export function setMessengerPost(fn) { postOverride = fn || null; }
// 1105 · 보통 답장 → Meta 가 「창 밖」이라 거절하면 HUMAN_AGENT 태그로 한 번 더(포털 · ERP 직원 답장 공용)
//   → { ok, mid } | { ok:false, error, window:true(창 밖 거절) | false }
export const isWindowError = (e) => /outside of allowed window|human.?agent|#10\b|#551\b|2018278|2018065/i.test(String(e || ''));
// 1105d · 댓글로 생긴 대화 — 「Facebook creó este chat porque X comentó tu publicación… no verá esto hasta que inicies una conversación」
//   손님이 메시지를 보낸 적이 없어 보통 답장이 안 된다 → 그 댓글에 「비공개 답장(private reply)」 1번(댓글 뒤 7일 안).
//   손님이 답하면 그때부터 보통 대화. 대화 안의 「Ver comentario(…comment_id=…)」 링크에서 댓글 번호를 꺼낸다.
export function commentRefOf(messages) {
  for (const m of Array.isArray(messages) ? messages : []) {
    const t = String((m && m.text) || '');
    const c = t.match(/[?&]comment_id=(\d{5,30})/);
    if (!c) continue;
    const p = t.match(/[?&]post_id=([0-9A-Za-z_]{5,200})/);
    return { comment_id: c[1], post_id: p ? p[1] : null };
  }
  return null;
}
const commentUsed = (e) => /10903|10900|already (been )?(replied|sent)|ya .{0,20}respond/i.test(String(e || ''));
export async function sendMessengerSmart(psid, text, log = null, { comment = null } = {}) {
  let s0 = await sendMessenger(psid, text);
  if (!s0.ok && isWindowError(s0.error) && humanAgentOn()) {
    const s1 = await sendMessenger(psid, text, { tag: 'HUMAN_AGENT' });
    if (s1.ok) s0 = s1; else if (log) log.warn({ err: s1.error }, 'messenger human_agent retry failed');
  }
  if (!s0.ok && comment && comment.comment_id) {
    // 비공개 답장 — 댓글 번호 그대로 → 「게시물_댓글」 순서로 시도
    const cands = [comment.comment_id];
    if (comment.post_id) cands.push(`${comment.post_id}_${comment.comment_id}`);
    let last = null;
    for (const cid of cands) {
      const s2 = await sendMessenger(null, text, { commentId: cid });
      if (s2.ok) return { ...s2, via: 'private_reply' };
      last = s2; if (log) log.warn({ err: s2.error, cid }, 'messenger private reply failed');
      if (commentUsed(s2.error)) return { ...s2, window: true, comment_used: true };
    }
    if (last) return { ...last, window: true, comment: true };
  }
  return s0.ok ? s0 : { ...s0, window: isWindowError(s0.error) };
}
// 1216 · 사진 · PDF 보내기(ERP 답장 칸 📎) — Send API 첨부 업로드(multipart filedata)
//   보통 답장 → 창 밖이면 HUMAN_AGENT 한 번 더. 댓글 비공개 답장은 첨부를 못 보냄(글 먼저 보내야 함).
export const MSGR_MEDIA_TYPES = { 'image/jpeg': 'image', 'image/png': 'image', 'application/pdf': 'file' };
export const MSGR_MAX_IMAGE = 8 * 1024 * 1024, MSGR_MAX_PDF = 16 * 1024 * 1024;
export async function sendMessengerAttachment(psid, { mime, name, buf }, { tag = null } = {}) {
  const type = MSGR_MEDIA_TYPES[String(mime || '').toLowerCase()];
  if (!type) return { ok: false, error: 'bad_media_type' };
  const page = await resolvePage();
  if (!page || page.error) return { ok: false, error: (page && page.error) || 'no_token' };
  const url = `https://graph.facebook.com/${apiVer()}/${encodeURIComponent(metaPageId())}/messages?access_token=${encodeURIComponent(page.token)}`;
  const recipient = { id: String(psid) };
  const message = { attachment: { type, payload: { is_reusable: false } } };
  const fname = String(name || (type === 'image' ? 'foto.jpg' : 'documento.pdf')).replace(/[\r\n"\\/]/g, '_').slice(0, 120);
  let r;
  if (postOverride) r = await postOverride(url, { recipient, messaging_type: tag ? 'MESSAGE_TAG' : 'RESPONSE', ...(tag ? { tag } : {}), message, filedata: { name: fname, mime: String(mime).toLowerCase(), size: buf.length } });
  else {
    const fd = new FormData();
    fd.append('recipient', JSON.stringify(recipient));
    fd.append('messaging_type', tag ? 'MESSAGE_TAG' : 'RESPONSE');
    if (tag) fd.append('tag', String(tag));
    fd.append('message', JSON.stringify(message));
    fd.append('filedata', new Blob([buf], { type: String(mime).toLowerCase() }), fname);
    const ctrl = new AbortController(); const t = setTimeout(() => ctrl.abort(), 60000);
    try {
      const res = await fetch(url, { method: 'POST', body: fd, signal: ctrl.signal });
      const j = await res.json().catch(() => ({}));
      r = { ok: res.ok && !j.error, status: res.status, json: j };
    } catch (e) { r = { ok: false, status: 0, json: { error: { message: e && e.name === 'AbortError' ? 'timeout' : 'network' } } }; }
    finally { clearTimeout(t); }
  }
  if (r.ok && r.json && r.json.message_id) return { ok: true, mid: String(r.json.message_id) };
  const e = (r.json && r.json.error) || {};
  return { ok: false, error: `${e.code ? '#' + e.code + ' ' : ''}${e.message || 'http_' + r.status}`.slice(0, 300), code: e.code || null };
}
export async function sendMessengerAttachmentSmart(psid, file, log = null) {
  let s0 = await sendMessengerAttachment(psid, file);
  if (!s0.ok && isWindowError(s0.error) && humanAgentOn()) {
    const s1 = await sendMessengerAttachment(psid, file, { tag: 'HUMAN_AGENT' });
    if (s1.ok) s0 = s1; else if (log) log.warn({ err: s1.error }, 'messenger media human_agent retry failed');
  }
  return s0.ok ? s0 : { ...s0, window: isWindowError(s0.error) };
}
export async function sendMessenger(psid, text, { tag = null, commentId = null } = {}) {
  const page = await resolvePage();
  if (!page || page.error) return { ok: false, error: (page && page.error) || 'no_token' };
  const url = `https://graph.facebook.com/${apiVer()}/${encodeURIComponent(metaPageId())}/messages?access_token=${encodeURIComponent(page.token)}`;
  const body = commentId
    ? { recipient: { comment_id: String(commentId) }, messaging_type: 'RESPONSE', message: { text: String(text) } }   // 1105d · 댓글 비공개 답장
    : tag
    ? { recipient: { id: String(psid) }, messaging_type: 'MESSAGE_TAG', tag: String(tag), message: { text: String(text) } }   // 1104c · 24시간 뒤 · 7일 안
    : { recipient: { id: String(psid) }, messaging_type: 'RESPONSE', message: { text: String(text) } };
  let r;
  if (postOverride) r = await postOverride(url, body);
  else {
    const ctrl = new AbortController(); const t = setTimeout(() => ctrl.abort(), 20000);
    try {
      const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: ctrl.signal });
      const j = await res.json().catch(() => ({}));
      r = { ok: res.ok && !j.error, status: res.status, json: j };
    } catch (e) { r = { ok: false, status: 0, json: { error: { message: e && e.name === 'AbortError' ? 'timeout' : 'network' } } }; }
    finally { clearTimeout(t); }
  }
  if (r.ok && r.json && r.json.message_id) return { ok: true, mid: String(r.json.message_id) };
  const e = (r.json && r.json.error) || {};
  return { ok: false, error: `${e.code ? '#' + e.code + ' ' : ''}${e.message || 'http_' + r.status}`.slice(0, 300), code: e.code || null };
}
