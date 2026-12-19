// =====================================================================
// Refatrix ERP · metaLeadsRoutes.js — 제품·마케팅 › Meta 광고 문의 (0270)
//   2026-10-13 디렉터 지시: 「제품·마케팅」 메뉴에 들어갈 수 있는 사람은 모두 본다 —
//   그 그룹 화면들의 권한키(PM_KEYS) 중 하나라도 있으면 열람, 그중 하나라도 edit 면 상태 · 메모 · 가져오기. 로직은 src/metaLeads.js.
//
//   GET   /api/meta-leads/status                 토큰 · 페이지 · 마지막 가져오기 · 건수
//   POST  /api/meta-leads/sync {full}            지금 가져오기(백그라운드) — 진행은 status 로
//   GET   /api/meta-leads/list?q&platform&state&tipo&status&demand&from&to   목록(대화 본문 제외)
//   GET   /api/meta-leads/:id                    한 건 + 대화
//   PATCH /api/meta-leads/:id {name,tipo,state,city,phone,vehicles,parts,status,derived_to,note}  사람이 고친 값
//   POST  /api/meta-leads/reextract              저장된 대화에 추출 규칙 다시 적용
//   POST  /api/meta-leads/match {all,id}         0272 · 차종·부품 → CTR 부품번호 × 수량(규칙 + AI) — 진행은 status.match
//   PATCH /api/meta-leads/:id {items:"CQ0271L 2\n…"}  0272 · 사람이 고친 부품번호 × 수량(빈 문자열 = 자동값)
//   ── 0295 · 광고별 문의(2026-10-23) ──
//   GET    /api/meta-leads/ads                     등록 광고 + 문의 집계 · 미등록 광고 ID · 광고 외
//   POST   /api/meta-leads/ads {ad_id,name,memo,match_text,active}   광고 등록(이름은 디렉터가 붙임)
//   PATCH  /api/meta-leads/ads/:adId {name,memo,match_text,active}   수정
//   DELETE /api/meta-leads/ads/:adId               등록만 지움(웹훅 기록은 남아 「미등록」으로 보임)
//   POST   /api/meta-leads/ads/subscribe           Messenger 페이지를 앱 웹훅에 연결(광고 출처 받기)
//   GET    /api/meta-leads/list?ad=<광고 ID>|__none    광고별 목록 · PATCH /:id {ad_id}  사람이 고른 광고(빈 값 = 자동)
//   ── 0297 · 고객 포털(2026-10-26) — src/leadPortal.js · list 에 revealed_to(연락처를 본 고객) ──
// =====================================================================
import { query } from '../db.js';
import { authGuard, requirePageAny, requirePageEditAny } from '../middleware/authGuard.js';
import { logEvent } from '../audit.js';
import { pageAllowed } from '../permissions.js';
import {
  metaLeadsConfigured, metaTokenSource, metaPageId, resolvePage, syncMetaLeads, syncState, reextractAll, internalWaPhones, importWaAppThreads, waLive, waThreadMessages,
} from '../metaLeads.js';
// 1111 · ERP 번호(8128806680) WhatsApp — 이 화면에서도 사진 · PDF 보기 · 답장(글 · 사진 · PDF)
import { manualReply, manualMedia, promoReady, windowOpen } from '../waPromo.js';
import { mediaForMessage, contentDisposition } from '../waMedia.js';
import { META_STATES } from '../metaLeadExtract.js';
import { aiReady, aiModel, aiState, analyzeThreads } from '../metaLeadsAi.js';
import { matchThreads, matchState, kickMatch, parseManualItems } from '../metaLeadsMatch.js';
import { AD_EXPR, AD_SRC_EXPR, cleanAdId, subscribePage } from '../metaAds.js';
// 0297 · 고객 포털(접속코드 · 연락처 공개 · 매장 재고 · 포털 주문) — 같은 플러그인에서 등록(server.js 변경 없음)
import leadPortalRoutes, { revealedMap, claimMap, liveMessages, mergeConversation, markMetaKinds, staffUserReady, portalInfoFor, portalHideInfo, resetPortalHideCache, isInternalPhone, mktExpr } from '../leadPortal.js';
import { chatReady, sendMessengerSmart, commentRefOf, sendMessengerAttachmentSmart, MSGR_MEDIA_TYPES, MSGR_MAX_IMAGE, MSGR_MAX_PDF } from '../metaPageMsgs.js';   // 1216 · 사진 · PDF
// 0329 · 영업사원 배분 · 하루 목표 · 고객별 메모 · 실적
import metaAssignRoutes, { assignInfoFor, assignMap, assigneeCond, kickDone } from './metaAssignRoutes.js';
import { assignReady } from '../metaAssign.js';
import { NEED_SQL, unreadSql, replyReady, markSeen, kickReplyForPsid } from '../metaReply.js';   // 0331
import { offerScan } from '../metaOffer.js';   // 1210 · 부품번호 찾기 · 재고 · 오퍼
import { azReady, fillRegions, AZ_TIPO } from '../metaAutozone.js';
import { msgrAttachments, msgrMediaBytes, MSGR_MID_RE } from '../metaMsgrMedia.js';   // 1219d · 대화 사진 보기   // 1219c · AutoZone 매장(이름 숫자 4자리)

// 제품·마케팅 그룹 화면들이 쓰는 권한키 — refatrix-nav.js 의 metaleads 와 같은 목록(제품 · 마케팅 · 가격 마스터 · 개발 요청(견적 · 영업 포함))
export const PM_KEYS = ['products', 'marketing', 'pricemaster', 'devrequest', 'quote', 'sales', 'leadassign'];
const R = { preHandler: [authGuard, requirePageAny(PM_KEYS)] };
const W = { preHandler: [authGuard, requirePageEditAny(PM_KEYS)] };
const RM = { preHandler: [authGuard, requirePageAny(PM_KEYS)], bodyLimit: 23 * 1024 * 1024 };   // 1111 · PDF 16MB(base64)
const STATUSES = ['nuevo', 'contactado', 'derivado', 'venta', 'descartado'];
const idOf = (v) => { const n = Number(v); return Number.isInteger(n) && n > 0 ? n : null; };
const ymd = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || '')) ? s : null;

const COLS = `t.id, t.platform, t.thread_id, CASE WHEN t.thread_id LIKE 'wab:%' THEN 'wa_app' END AS source, COALESCE(t.m_name, t.name) AS name, t.username, t.first_at, t.last_at, t.last_in_at, t.msg_count, t.in_count,
  -- 0271 · 우선순위: 사람(m_) > AI(ai_) > 규칙(a_)
  COALESCE(t.m_tipo, t.ai_tipo, t.a_tipo) AS tipo, CASE WHEN t.m_tipo IS NOT NULL THEN 'manual' WHEN t.ai_tipo IS NOT NULL THEN t.ai_tipo_src ELSE NULL END AS tipo_src,
  t.a_tipo_btn AS tipo_btn, COALESCE(t.m_state, t.ai_state, t.a_state) AS state, COALESCE(t.m_city, t.ai_city, t.a_city) AS city,
  COALESCE(t.m_phone, t.ai_phone, t.a_phone) AS phone, t.a_email AS email,
  COALESCE(t.m_vehicles, t.ai_vehicles, t.a_vehicles) AS vehicles, COALESCE(t.m_parts, t.ai_parts, t.a_parts) AS parts,
  CASE WHEN t.m_vehicles IS NULL AND t.m_parts IS NULL THEN t.ai_demand END AS demand,
  COALESCE(t.ai_intent, t.a_intent) AS intent, t.ai_summary AS summary, (t.ai_at IS NOT NULL AND t.ai_error IS NULL AND t.ai_hash IS NOT NULL) AS ai_done,
  -- 0272 · CTR 부품번호 × 수량: 사람 > 자동(규칙 · AI)
  COALESCE(t.m_items, t.ai_items) AS items, (t.m_items IS NOT NULL) AS items_manual, t.items_error,
  t.status, t.derived_to, t.note,
  (t.m_items IS NOT NULL OR t.m_name IS NOT NULL OR t.m_tipo IS NOT NULL OR t.m_state IS NOT NULL OR t.m_city IS NOT NULL OR t.m_phone IS NOT NULL OR t.m_vehicles IS NOT NULL OR t.m_parts IS NOT NULL) AS edited,
  to_char(t.last_at AT TIME ZONE 'America/Mexico_City', 'YYYY-MM-DD HH24:MI') AS last_mx,
  to_char(t.first_at AT TIME ZONE 'America/Mexico_City', 'YYYY-MM-DD') AS first_mx,
  to_char(t.first_at AT TIME ZONE 'America/Mexico_City', 'YYYY-MM-DD HH24:MI') AS first_mx_t,
  -- 0295 · 어느 광고에서 왔나: 사람 > Meta 웹훅(광고 ID) > 광고 구분 문구
  ${AD_EXPR} AS ad_id, ${AD_SRC_EXPR} AS ad_src, (SELECT a.name FROM meta_ads a WHERE a.ad_id = ${AD_EXPR}) AS ad_name`;
// 0295 · 마지막 대응(우리 쪽 마지막 메시지)
const LAST_REPLY = `left((SELECT e->>'text' FROM jsonb_array_elements(t.messages) WITH ORDINALITY AS m(e, o) WHERE (e->>'me')::boolean AND COALESCE(e->>'text','') <> '' ORDER BY o DESC LIMIT 1), 300) AS last_reply`;
const ADS_W = { preHandler: [authGuard, requirePageEditAny(PM_KEYS)] };

export default async function metaLeadsRoutes(app) {
  await metaAssignRoutes(app, { R, pmKeys: PM_KEYS });   // 0329
  await leadPortalRoutes(app);   // 0297 · /api/lead-portal/* (고객) · /api/lead-portal-admin/* (ERP)
  app.get('/api/meta-leads/status', R, async () => {
    let page = null, pageError = null, pageWarning = null;
    if (metaLeadsConfigured()) { const p = await resolvePage(); if (p.error) pageError = p.error; else { page = p.page; pageWarning = p.warning || null; } }
    let counts = null, last = null, lastOk = null;
    try {
      counts = (await query(`SELECT count(*)::int AS total,
          count(*) FILTER (WHERE platform='messenger')::int AS messenger, count(*) FILTER (WHERE platform='instagram')::int AS instagram,
          count(*) FILTER (WHERE platform='whatsapp')::int AS whatsapp,
          count(*) FILTER (WHERE COALESCE(m_parts, ai_parts, a_parts) IS NOT NULL OR COALESCE(m_vehicles, ai_vehicles, a_vehicles) IS NOT NULL)::int AS demand,
          count(*) FILTER (WHERE COALESCE(m_state, ai_state, a_state) IS NOT NULL)::int AS with_state,
          count(*) FILTER (WHERE COALESCE(m_phone, ai_phone, a_phone) IS NOT NULL)::int AS with_phone,
          count(*) FILTER (WHERE COALESCE(m_tipo, ai_tipo, a_tipo) IS NOT NULL)::int AS with_tipo,
          count(*) FILTER (WHERE status='nuevo')::int AS nuevo,
          count(*) FILTER (WHERE ai_at IS NOT NULL AND ai_error IS NULL)::int AS ai_done,
          count(*) FILTER (WHERE in_count > 0 AND (ai_at IS NULL OR ai_error IS NOT NULL))::int AS ai_pending,
          count(*) FILTER (WHERE EXISTS (SELECT 1 FROM jsonb_array_elements(COALESCE(m_items, ai_items, '[]'::jsonb)) e WHERE e->>'status' = 'ok'))::int AS with_code
        FROM meta_threads`)).rows[0];
      last = (await query(`SELECT id, started_at, finished_at, trigger, full_scan, ok, threads, inserted, by_platform, error FROM meta_sync_runs ORDER BY id DESC LIMIT 1`)).rows[0] || null;
      lastOk = (await query(`SELECT max(finished_at) AS t FROM meta_sync_runs WHERE ok = true`)).rows[0].t || null;
    } catch (_) { return { configured: metaLeadsConfigured(), migrated: false }; }
    // 2026-10-13 · WhatsApp(ERP 번호) 진단 — 「안 들어온다」 때 어디서 막혔는지(받은 메시지 없음 / 전부 사내 번호 / 가져오기 대기)
    let wa = null;
    try {
      const r = (await query(`SELECT m.phone, max(m.at) FILTER (WHERE m.direction = 'in') AS last_in, bool_or(t.id IS NOT NULL) AS listed
                                FROM wa_messages m LEFT JOIN meta_threads t ON t.thread_id = 'wa:' || m.phone
                               GROUP BY m.phone HAVING bool_or(m.direction = 'in')`)).rows;
      const skip = await internalWaPhones();
      const ext = r.filter((x) => !skip.has(x.phone));
      const last = r.reduce((a, x) => (x.last_in && (!a || new Date(x.last_in) > new Date(a)) ? x.last_in : a), null);
      const outN = (await query(`SELECT count(*)::int n FROM wa_messages WHERE direction = 'out'`)).rows[0].n;
      wa = { in_phones: r.length, internal: r.length - ext.length, customers: ext.length, listed: ext.filter((x) => x.listed).length, last_in_at: last, out_msgs: outN,
        live: process.env.META_LEADS_WA_LIVE !== '0', live_at: waLive.last_at, live_count: waLive.count, live_error: waLive.last_error };
    } catch (_) { wa = null; }
    return { configured: metaLeadsConfigured(), migrated: true, wa, token_source: metaTokenSource(), page_id: metaPageId(), page, page_error: pageError, page_warning: pageWarning,
      running: syncState.running, progress: syncState.running ? syncState.progress : null, counts, last_run: last, last_ok_at: lastOk,
      auto: process.env.META_LEADS_AUTO !== '0', states: META_STATES,
      ai: { ready: aiReady(), model: aiModel(), running: aiState.running, done: aiState.done, total: aiState.total, errors: aiState.errors, last_error: aiState.last_error, finished_at: aiState.finished_at },
      match: { running: matchState.running, done: matchState.done, total: matchState.total, ai_calls: matchState.ai_calls, errors: matchState.errors, last_error: matchState.last_error, finished_at: matchState.finished_at } };
  });

  app.post('/api/meta-leads/sync', W, async (req, reply) => {
    if (syncState.running) return reply.code(409).send({ error: 'already_running', progress: syncState.progress });
    const full = !!(req.body && req.body.full);
    syncMetaLeads({ full, trigger: 'manual', userId: req.ctx.perm.userId })
      .catch((e) => app.log.warn({ err: String(e && e.message) }, '[meta-leads] sync failed'));
    await logEvent({ userId: req.ctx.perm.userId, action: 'update', target: 'meta_leads_sync', detail: { full } });
    return { started: true };
  });

  app.get('/api/meta-leads/list', R, async (req) => {
    const args = []; const conds = ['true'];
    const add = (v) => { args.push(v); return '$' + args.length; };
    const kw = String(req.query.q || '').trim();
    if (kw) { const p = add('%' + kw + '%'); conds.push(`(COALESCE(t.m_name,t.name) ILIKE ${p} OR t.customer_text ILIKE ${p} OR t.note ILIKE ${p} OR COALESCE(t.m_phone,t.ai_phone,t.a_phone) ILIKE ${p} OR t.ai_summary ILIKE ${p} OR COALESCE(t.m_vehicles,t.ai_vehicles,t.a_vehicles) ILIKE ${p} OR COALESCE(t.m_parts,t.ai_parts,t.a_parts) ILIKE ${p})`); }
    if (['messenger', 'instagram', 'whatsapp'].includes(req.query.platform)) conds.push(`t.platform = ${add(req.query.platform)}`);
    if (req.query.state === '__none') conds.push(`COALESCE(t.m_state,t.ai_state,t.a_state) IS NULL`);
    else if (req.query.state) conds.push(`COALESCE(t.m_state,t.ai_state,t.a_state) = ${add(String(req.query.state))}`);
    if (req.query.tipo) conds.push(`COALESCE(t.m_tipo,t.ai_tipo,t.a_tipo,t.a_tipo_btn) ILIKE ${add('%' + String(req.query.tipo) + '%')}`);
    if (STATUSES.includes(req.query.status)) conds.push(`t.status = ${add(req.query.status)}`);
    if (req.query.demand === '1') conds.push(`(COALESCE(t.m_parts,t.ai_parts,t.a_parts) IS NOT NULL OR COALESCE(t.m_vehicles,t.ai_vehicles,t.a_vehicles) IS NOT NULL)`);
    if (ymd(req.query.from)) conds.push(`(t.last_at AT TIME ZONE 'America/Mexico_City')::date >= ${add(req.query.from)}::date`);
    if (req.query.ad === '__none') conds.push(`${AD_EXPR} IS NULL`);
    else if (req.query.ad) { const ad = cleanAdId(req.query.ad); if (ad) conds.push(`${AD_EXPR} = ${add(ad)}`); }
    if (ymd(req.query.to)) conds.push(`(t.last_at AT TIME ZONE 'America/Mexico_City')::date <= ${add(req.query.to)}::date`);
    const rr = await replyReady();   // 0331 · 답장 필요 · 새 메시지
    if (req.query.need === '1') conds.push(rr ? NEED_SQL : 'false');
    if (req.query.assignee && (await assignReady())) { const c = assigneeCond(String(req.query.assignee), req.ctx.perm.userId, add); if (c) conds.push(c); }   // 0329
    const limit = Math.min(Number(req.query.limit) || 5000, 10000);
    const hi = await portalHideInfo();   // 1105e · 플랫폼 숨김 · 사내 번호
    if (req.query.hidden === '1') conds.push(hi.col ? 't.portal_hidden' : 'false');
    if (req.query.mkt === '1') conds.push(mktExpr(hi));   // 1106d · WhatsApp 마케팅 회신만
    const rows = (await query(`SELECT ${COLS}, ${hi.col ? 't.portal_hidden' : 'false AS portal_hidden'}, ${mktExpr(hi)} AS mkt, ${hi.show ? 't.portal_show' : 'false AS portal_show'}, left(t.customer_text, 600) AS customer_text, ${(await azReady()) ? 't.az_store, ' : 'NULL::text AS az_store, '}${LAST_REPLY}${rr ? `, ${NEED_SQL} AS need_reply, t.reply_last_in, t.reply_pending_n, ${unreadSql(add(Number(req.ctx.perm.userId) || 0))} AS unread` : ''} FROM meta_threads t WHERE ${conds.join(' AND ')}
                               ORDER BY t.last_at DESC NULLS LAST LIMIT ${limit}`, args)).rows;
    // 0272 · 나온 부품번호의 현재고(요약 · 엑셀의 「재고」)
    const codes = [...new Set(rows.flatMap((r) => (Array.isArray(r.items) ? r.items : []).map((i) => i && i.code).filter(Boolean)))];
    const stock = {};
    if (codes.length) for (const p of (await query(`SELECT code, stock_qty FROM products WHERE code = ANY($1) AND deleted_at IS NULL`, [codes])).rows) stock[p.code] = Number(p.stock_qty) || 0;
    const rv = await revealedMap(rows.map((r) => Number(r.id)));   // 0297 · 연락처를 본 refaccionaria
    const cm = await claimMap(rows.map((r) => Number(r.id)));   // 0300/0305 · 포털 선점(모든 채널)
    const am = await assignMap(rows.map((r) => Number(r.id)));   // 0329 · 담당 영업사원
    return { items: rows.map((r) => ({ ...r, id: Number(r.id), revealed_to: rv.get(Number(r.id)) || null, chat_by: cm.get(Number(r.id)) || null,
      assigned_to: am.has(Number(r.id)) ? am.get(Number(r.id)).to : null, assigned_name: am.has(Number(r.id)) ? am.get(Number(r.id)).name : null,
      internal: r.platform === 'whatsapp' && isInternalPhone(r.phone, hi.phones) })), stock };
  });

  app.get('/api/meta-leads/:id', R, async (req, reply) => {
    const id = idOf(req.params.id); if (!id) return reply.code(400).send({ error: 'bad_id' });
    const r = (await query(`SELECT ${COLS}, t.messages, COALESCE(t.ai_tipo, t.a_tipo) AS a_tipo, COALESCE(t.ai_state, t.a_state) AS a_state, COALESCE(t.ai_city, t.a_city) AS a_city, COALESCE(t.ai_phone, t.a_phone) AS a_phone, COALESCE(t.ai_vehicles, t.a_vehicles) AS a_vehicles, COALESCE(t.ai_parts, t.a_parts) AS a_parts, t.name AS meta_name, t.ai_error, t.user_id AS psid FROM meta_threads t WHERE t.id = $1`, [id])).rows[0];
    if (!r) return reply.code(404).send({ error: 'not_found' });
    // 2026-10-26f · Messenger 는 웹훅으로 받은 메시지(포털 · 직원 · 손님)를 바로 합쳐 보여 준다
    if (r.platform === 'messenger') r.messages = mergeConversation(r.messages, await liveMessages(r.psid));
    // 1111 · ERP 번호 WhatsApp 은 받은 메시지에서 바로(사진 · 음성 · PDF = mid) + 24시간 창
    else if (r.platform === 'whatsapp' && String(r.thread_id || '').startsWith('wa:')) {
      r.messages = markMetaKinds(await waThreadMessages(r.psid));
      r.wa = await waState(r.psid);
    }
    else r.messages = markMetaKinds((Array.isArray(r.messages) ? r.messages : []).map((m) => ({ ...m })));   // 1028c · Meta 기록 · 자동 응답 구분
    const psid0 = r.psid;
    delete r.psid;
    const portal = await portalInfoFor(id);   // 1105c · 포털 입력(고객관리)
    const assign = await assignInfoFor(id).catch(() => null);   // 0329 · 담당 · 고객별 메모
    markSeen(id, Number(req.ctx.perm.userId) || 0);   // 0331 · 열었으면 「새 메시지」 지움
    // 1105e · 플랫폼 숨김 · 사내 번호
    const hi = await portalHideInfo(); let hidden = null;
    if (hi.col) hidden = (await query(`SELECT t.portal_hidden, ${hi.show ? 't.portal_show' : 'false AS portal_show'}, ${mktExpr(hi)} AS mkt,
        to_char(t.portal_hidden_at AT TIME ZONE 'America/Mexico_City','YYYY-MM-DD HH24:MI') AS at, u.name AS by FROM meta_threads t LEFT JOIN users u ON u.id = t.portal_hidden_by WHERE t.id=$1`, [id])).rows[0];
    const internal = r.platform === 'whatsapp' && (isInternalPhone(psid0, hi.phones) || isInternalPhone(r.phone, hi.phones));
    // 1106d · 📣 WhatsApp 마케팅 회신 — 기본 숨김 · 「플랫폼에 보이기」를 누른 것만 포털에
    const mkt = !!(hidden && hidden.mkt), pshow = !!(hidden && hidden.portal_show), phid = !!(hidden && hidden.portal_hidden);
    const onPortal = !internal && !phid && (!mkt || pshow);
    return { ...r, id: Number(r.id), portal, assign, portal_hidden: phid, portal_hidden_at: hidden ? hidden.at : null,
      portal_hidden_by: hidden ? hidden.by : null, internal, hide_ready: hi.col, mkt, portal_show: pshow, show_ready: hi.show, on_portal: onPortal };
  });

  // 1105 · 2026-11-05 디렉터: 이 화면에 접근 권한이 있는 직원은 Facebook(Messenger) 손님에게 바로 답장
  //   Refatrix 페이지 이름으로 나간다(앞에 가게 이름 없음). 시간으로 막지 않는다 — Meta 가 거절할 때만 안내. 선점과 무관.
  app.post('/api/meta-leads/:id/messenger', R, async (req, reply) => {
    const id = idOf(req.params.id); if (!id) return reply.code(400).send({ error: 'bad_id' });
    if (!(await chatReady())) return reply.code(503).send({ error: 'not_ready' });
    const text = String((req.body && req.body.text) || '').replace(/\r/g, '').trim();
    if (!text) return reply.code(400).send({ error: 'empty' });
    if (text.length > 2000) return reply.code(400).send({ error: 'too_long' });
    const t = (await query(`SELECT id, platform, user_id AS psid, messages FROM meta_threads WHERE id=$1`, [id])).rows[0];
    if (!t) return reply.code(404).send({ error: 'not_found' });
    if (t.platform !== 'messenger' || !t.psid) return reply.code(409).send({ error: 'chat_not_allowed' });
    // 1105d · 댓글로 생긴 대화면 보통 답장이 안 될 때 그 댓글에 비공개 답장
    const live = await liveMessages(t.psid);
    const s0 = await sendMessengerSmart(t.psid, text, req.log, { comment: commentRefOf(t.messages) || commentRefOf(live) });
    if (!s0.ok) {
      req.log?.warn({ err: s0.error }, 'erp messenger send failed');
      return reply.code(s0.window ? 409 : 502).send({ error: s0.comment_used ? 'comment_used' : (s0.window ? 'meta_window' : 'send_failed'), detail: s0.error });
    }
    const uid = req.ctx.perm.userId || null;
    const su = await staffUserReady();
    // 웹훅 에코가 먼저 와도(source=staff 로 저장) 보낸 사람을 채운다
    await query(su
      ? `INSERT INTO meta_page_messages (psid, mid, direction, source, text, at, user_id) VALUES ($1,$2,'out','staff',$3,now(),$4)
         ON CONFLICT (mid) DO UPDATE SET user_id = EXCLUDED.user_id, text = EXCLUDED.text`
      : `INSERT INTO meta_page_messages (psid, mid, direction, source, text, at) VALUES ($1,$2,'out','staff',$3,now()) ON CONFLICT (mid) DO NOTHING`,
      su ? [t.psid, s0.mid, text, uid] : [t.psid, s0.mid, text]);
    await query(`UPDATE meta_threads SET status='contactado', updated_at=now() WHERE id=$1 AND status='nuevo'`, [id]).catch(() => null);
    await logEvent({ userId: uid, action: 'update', target: `meta_thread:${id}`, detail: { op: 'erp_messenger_send', len: text.length } });
    kickDone(id);   // 0329 · 담당자 대화함
    kickReplyForPsid(t.psid);   // 0331 · 답장 필요 표시 지움
    const by = uid ? ((await query(`SELECT name FROM users WHERE id=$1`, [uid])).rows[0] || {}).name || null : null;
    return { ok: true, via: s0.via || 'message', message: { at: new Date().toISOString(), me: true, text, src: 'staff', by, live: true } };
  });

  // 1216 · Facebook(Messenger) 사진 · PDF 보내기 — 답장 칸 📎 · 글(caption)이 있으면 첨부 뒤에 글로 한 번 더
  app.post('/api/meta-leads/:id/messenger-media', RM, async (req, reply) => {
    const id = idOf(req.params.id); if (!id) return reply.code(400).send({ error: 'bad_id' });
    if (!(await chatReady())) return reply.code(503).send({ error: 'not_ready' });
    const b = req.body || {}; const mime = String(b.mime || '').toLowerCase();
    if (!MSGR_MEDIA_TYPES[mime]) return reply.code(400).send({ error: 'bad_media_type' });
    const buf = Buffer.from(String(b.data_b64 || '').replace(/^data:[^,]*,/, ''), 'base64');
    if (!buf.length) return reply.code(400).send({ error: 'empty' });
    if (buf.length > (mime === 'application/pdf' ? MSGR_MAX_PDF : MSGR_MAX_IMAGE)) return reply.code(400).send({ error: mime === 'application/pdf' ? 'pdf_too_large' : 'image_too_large' });
    const caption = String(b.caption || '').replace(/\r/g, '').trim().slice(0, 2000);
    const t = (await query(`SELECT id, platform, user_id AS psid, messages FROM meta_threads WHERE id=$1`, [id])).rows[0];
    if (!t) return reply.code(404).send({ error: 'not_found' });
    if (t.platform !== 'messenger' || !t.psid) return reply.code(409).send({ error: 'chat_not_allowed' });
    const name = String(b.name || '').slice(0, 120);
    const s0 = await sendMessengerAttachmentSmart(t.psid, { mime, name, buf }, req.log);
    if (!s0.ok) {
      req.log?.warn({ err: s0.error }, 'erp messenger media send failed');
      // 댓글로 시작된 대화 — 첨부는 비공개 답장이 안 됨 → 글로 먼저
      const cmt = !!commentRefOf(t.messages);
      return reply.code(s0.window ? 409 : 502).send({ error: s0.window ? (cmt ? 'comment_text_first' : 'meta_window') : 'send_failed', detail: s0.error });
    }
    const uid = req.ctx.perm.userId || null;
    const su = await staffUserReady();
    const label = (mime === 'application/pdf' ? '📄 ' : '📷 ') + (name || (mime === 'application/pdf' ? 'PDF' : 'Foto'));
    const save = (mid, text) => query(su
      ? `INSERT INTO meta_page_messages (psid, mid, direction, source, text, at, user_id) VALUES ($1,$2,'out','staff',$3,now(),$4)
         ON CONFLICT (mid) DO UPDATE SET user_id = EXCLUDED.user_id, text = EXCLUDED.text`
      : `INSERT INTO meta_page_messages (psid, mid, direction, source, text, at) VALUES ($1,$2,'out','staff',$3,now()) ON CONFLICT (mid) DO UPDATE SET text = EXCLUDED.text`,
      su ? [t.psid, mid, text, uid] : [t.psid, mid, text]);
    await save(s0.mid, label);
    const by = uid ? ((await query(`SELECT name FROM users WHERE id=$1`, [uid])).rows[0] || {}).name || null : null;
    const now = new Date().toISOString();
    const out = [{ at: now, me: true, text: label, src: 'staff', by, live: true, fmid: s0.mid }];   // 1219d · fmid — 화면에서 사진으로
    let caption_error = null;
    if (caption) {
      const s1 = await sendMessengerSmart(t.psid, caption, req.log);
      if (s1.ok) { await save(s1.mid, caption); out.push({ at: now, me: true, text: caption, src: 'staff', by, live: true }); }
      else caption_error = s1.error || 'send_failed';
    }
    await query(`UPDATE meta_threads SET status='contactado', updated_at=now() WHERE id=$1 AND status='nuevo'`, [id]).catch(() => null);
    await logEvent({ userId: uid, action: 'update', target: `meta_thread:${id}`, detail: { op: 'erp_messenger_media', mime, size: buf.length } });
    kickDone(id); kickReplyForPsid(t.psid);
    return { ok: true, messages: out, caption_error };
  });

  // 1219d · Facebook · Instagram 대화의 사진 · 스티커 · 파일 보기 — 그 대화의 메시지일 때만(ERP 는 저장하지 않음 · Graph 로 그때그때)
  async function fbMediaThread(req, reply) {
    const id = idOf(req.params.id); if (!id) { reply.code(400).send({ error: 'bad_id' }); return null; }
    const mid = String(req.params.mid || '');
    if (!MSGR_MID_RE.test(mid)) { reply.code(400).send({ error: 'bad_mid' }); return null; }
    const t = (await query(`SELECT id, platform, user_id, messages FROM meta_threads WHERE id=$1`, [id])).rows[0];
    if (!t) { reply.code(404).send({ error: 'not_found' }); return null; }
    if (t.platform !== 'messenger' && t.platform !== 'instagram') { reply.code(409).send({ error: 'not_meta_chat' }); return null; }
    let mine = (Array.isArray(t.messages) ? t.messages : []).some((m) => m && m.fmid === mid);
    if (!mine && t.user_id && (await chatReady())) mine = (await query(`SELECT 1 FROM meta_page_messages WHERE psid=$1 AND mid=$2`, [String(t.user_id), mid])).rows.length > 0;
    if (!mine) { reply.code(404).send({ error: 'not_in_thread' }); return null; }
    return { id, mid };
  }
  app.get('/api/meta-leads/:id/fb-media/:mid', R, async (req, reply) => {
    const t = await fbMediaThread(req, reply); if (!t) return reply;
    const a = await msgrAttachments(t.mid);
    if (!a.ok) return reply.code(a.status || 502).send({ error: a.error, detail: a.detail });
    return { items: a.items.map(({ i, kind, mime, name }) => ({ i, kind, mime, name })) };
  });
  app.get('/api/meta-leads/:id/fb-media/:mid/:i', R, async (req, reply) => {
    const t = await fbMediaThread(req, reply); if (!t) return reply;
    const i = Number(req.params.i); if (!Number.isInteger(i) || i < 0 || i > 20) return reply.code(400).send({ error: 'bad_index' });
    const r = await msgrMediaBytes(t.mid, i);
    if (!r.ok) return reply.code(r.status || 502).send({ error: r.error });
    return reply.type(r.mime).header('cache-control', 'private, max-age=86400').header('content-disposition', contentDisposition(r.name || (r.kind === 'image' ? 'foto' : 'archivo'), true)).send(r.bytes);
  });

  // ───── 1111 · ERP 번호 WhatsApp(wa:) — 사진 · PDF 보기 · 답장 · 이 화면 접근 권한이면 누구나(Facebook 답장과 같음) ─────
  async function waThread(req, reply) {
    const id = idOf(req.params.id); if (!id) { reply.code(400).send({ error: 'bad_id' }); return null; }
    const t = (await query(`SELECT id, platform, thread_id, user_id FROM meta_threads WHERE id=$1`, [id])).rows[0];
    if (!t) { reply.code(404).send({ error: 'not_found' }); return null; }
    if (t.platform !== 'whatsapp' || !String(t.thread_id).startsWith('wa:')) { reply.code(409).send({ error: 'not_erp_whatsapp' }); return null; }
    return { id, phone: String(t.user_id) };
  }
  async function waState(phone) {
    const open = await windowOpen(phone);
    const w = (await query(`SELECT last_at FROM wa_inbound WHERE wa_from=$1`, [phone]).catch(() => ({ rows: [] }))).rows[0];
    return { reply_ready: promoReady(), window_open: open !== false, window_known: open !== null, last_in_at: w ? w.last_at : null, phone };
  }
  app.get('/api/meta-leads/:id/wa-media/:mid', R, async (req, reply) => {
    const t = await waThread(req, reply); if (!t) return reply;
    const r = await mediaForMessage(idOf(req.params.mid), { phone: t.phone });
    if (!r.ok) return reply.code(r.status || 502).send({ error: r.error });
    return reply.type(r.mime).header('cache-control', 'private, max-age=86400').header('content-disposition', contentDisposition(r.filename, true)).send(r.bytes);
  });
  const waDone = async (t, req, op, extra) => {
    await query(`UPDATE meta_threads SET status='contactado', updated_at=now() WHERE id=$1 AND status='nuevo'`, [t.id]).catch(() => null);
    await logEvent({ userId: req.ctx.perm.userId || null, action: 'update', target: `meta_thread:${t.id}`, detail: { op, ...extra } });
    kickDone(t.id);   // 0329
    return { ok: true, messages: markMetaKinds(await waThreadMessages(t.phone)), wa: await waState(t.phone) };
  };
  app.post('/api/meta-leads/:id/whatsapp', R, async (req, reply) => {
    const t = await waThread(req, reply); if (!t) return reply;
    if (!promoReady()) return reply.code(400).send({ error: 'wa_not_configured' });
    const text = String((req.body || {}).text || '').trim();
    if (!text) return reply.code(400).send({ error: 'empty' });
    const r = await manualReply({ phone: t.phone, text, userId: req.ctx.perm.userId });
    if (!r.ok) return reply.code(r.error === 'window_closed' ? 409 : 502).send({ error: r.error });
    return waDone(t, req, 'erp_whatsapp_send', { len: text.length });
  });
  app.post('/api/meta-leads/:id/whatsapp-media', RM, async (req, reply) => {
    const t = await waThread(req, reply); if (!t) return reply;
    if (!promoReady()) return reply.code(400).send({ error: 'wa_not_configured' });
    const b = req.body || {};
    const buf = Buffer.from(String(b.data_b64 || '').replace(/^data:[^,]*,/, ''), 'base64');
    const r = await manualMedia({ phone: t.phone, mime: b.mime, name: b.name, buf, caption: b.caption, userId: req.ctx.perm.userId });
    if (!r.ok) return reply.code(r.error === 'window_closed' ? 409 : 400).send({ error: r.error });
    return waDone(t, req, 'erp_whatsapp_media', { mime: b.mime, size: buf.length });
  });

  // 1105e · 플랫폼(고객 포털)에서 숨기기 / 다시 보이기 — 편집 권한
  app.post('/api/meta-leads/:id/portal-hidden', W, async (req, reply) => {
    const id = idOf(req.params.id); if (!id) return reply.code(400).send({ error: 'bad_id' });
    const hi = await portalHideInfo(true);
    if (!hi.col) return reply.code(503).send({ error: 'migration_required', note: '0319 마이그레이션이 필요합니다.' });
    // 1106d · {visible:true|false} — 보이기/숨기기(마케팅 회신이면 portal_show 도 함께) · 예전 {hidden} 도 받음
    const b = req.body || {};
    const visible = b.visible !== undefined ? !!b.visible : !b.hidden;
    const row = (await query(`SELECT id, ${mktExpr(hi)} AS mkt FROM meta_threads t WHERE t.id=$1`, [id])).rows[0];
    if (!row) return reply.code(404).send({ error: 'not_found' });
    if (row.mkt && visible && !hi.show) return reply.code(503).send({ error: 'migration_required', note: '0322 마이그레이션이 필요합니다.' });
    const sets = [`portal_hidden=$2`, `portal_hidden_by=$3::bigint`, `portal_hidden_at=now()`, `updated_at=now()`];
    if (hi.show) sets.push(`portal_show=$4`);
    await query(`UPDATE meta_threads SET ${sets.join(', ')} WHERE id=$1`, hi.show ? [id, !visible, req.ctx.perm.userId || null, visible && !!row.mkt] : [id, !visible, req.ctx.perm.userId || null]);
    resetPortalHideCache();
    await logEvent({ userId: req.ctx.perm.userId, action: 'update', target: `meta_thread:${id}`, detail: { op: visible ? 'portal_show' : 'portal_hide', mkt: !!row.mkt } });
    return { ok: true, portal_hidden: !visible, portal_show: visible && !!row.mkt, mkt: !!row.mkt };
  });

  // 0329 · 읽기 권한만 있는 영업사원도 **자기가 맡은 문의**의 상태 · 메모는 바꾼다
  const editAny = (req) => { const { perm, isRegistered } = req.ctx; if (perm.role === 'director') return true;
    return PM_KEYS.some((k) => pageAllowed(perm, k, isRegistered) && ((perm.pageAccess && perm.pageAccess[k]) || 'edit') === 'edit'); };
  app.patch('/api/meta-leads/:id', R, async (req, reply) => {
    const id = idOf(req.params.id); if (!id) return reply.code(400).send({ error: 'bad_id' });
    const b = req.body || {}; const sets = []; const args = [id];
    if (!editAny(req)) {
      const own = (await assignReady()) && Number(((await query(`SELECT assigned_to FROM meta_threads WHERE id=$1`, [id])).rows[0] || {}).assigned_to) === Number(req.ctx.perm.userId);
      if (!own || Object.keys(b).some((k) => !['status', 'note'].includes(k))) return reply.code(403).send({ error: 'read_only', page: PM_KEYS[0] });
    }
    const put = (col, v) => { args.push(v); sets.push(`${col} = $${args.length}`); };
    // 빈 문자열 = 자동값으로 되돌리기(NULL)
    const MAP = { name: 'm_name', tipo: 'm_tipo', state: 'm_state', city: 'm_city', phone: 'm_phone', vehicles: 'm_vehicles', parts: 'm_parts', derived_to: 'derived_to', note: 'note' };
    for (const [k, col] of Object.entries(MAP)) {
      if (b[k] === undefined) continue;
      const v = b[k] == null ? null : String(b[k]).trim().slice(0, k === 'note' ? 2000 : 300);
      put(col, v || null);
    }
    if (b.ad_id !== undefined) {           // 0295 · 사람이 고른 광고 — 빈 값이면 자동(웹훅 · 구분 문구)
      const v = String(b.ad_id == null ? '' : b.ad_id).trim();
      if (v && !cleanAdId(v)) return reply.code(400).send({ error: 'bad_ad_id' });
      put('m_ad_id', v ? cleanAdId(v) : null);
    }
    if (b.status !== undefined) { if (!STATUSES.includes(b.status)) return reply.code(400).send({ error: 'bad_status' }); put('status', b.status); }
    let unknown = [];
    if (b.items !== undefined) {           // 0272 · 「코드 수량」 줄 — 빈 값이면 자동값으로
      const txt = b.items == null ? '' : String(b.items).slice(0, 4000);
      const r = txt.trim() ? await parseManualItems(txt) : { items: null, unknown: [] };
      if (r.unknown.length && !(r.items && r.items.length)) return reply.code(400).send({ error: 'unknown_codes', unknown: r.unknown });
      unknown = r.unknown; args.push(r.items ? JSON.stringify(r.items) : null); sets.push(`m_items = $${args.length}::jsonb`);
    }
    if (!sets.length) return reply.code(400).send({ error: 'nothing_to_update' });
    put('updated_by', req.ctx.perm.userId);
    const r = (await query(`UPDATE meta_threads SET ${sets.join(', ')}, updated_at = now() WHERE id = $1 RETURNING id`, args)).rows[0];
    if (!r) return reply.code(404).send({ error: 'not_found' });
    if (b.vehicles !== undefined || b.parts !== undefined) matchThreads({ ids: [id] }).catch(() => {});   // 차종 · 부품을 고치면 부품번호 다시
    if (b.status !== undefined) kickDone(id);   // 0329 · 상태를 바꾸면 담당자 대화함
    const out = (await query(`SELECT ${COLS} FROM meta_threads t WHERE t.id = $1`, [id])).rows[0];
    return { ...out, id: Number(out.id), unknown_codes: unknown };
  });

  app.post('/api/meta-leads/reextract', W, async () => ({ updated: await reextractAll() }));

  // 0271 · AI 분석 — all=true 면 전체 다시(규칙 · 모델 바꾼 뒤), 아니면 새로 바뀐 대화만. 백그라운드 — 진행은 status.ai
  app.post('/api/meta-leads/ai', W, async (req, reply) => {
    if (!aiReady()) return reply.code(400).send({ error: 'ai_not_configured' });
    if (aiState.running) return reply.code(409).send({ error: 'already_running' });
    const all = !!(req.body && req.body.all); const id = idOf(req.body && req.body.id);
    analyzeThreads({ all, ids: id ? [id] : null }).catch((e) => app.log.warn({ err: String(e && e.message) }, '[meta-leads] ai failed'));
    return { started: true };
  });

  // 1219c · AutoZone 매장 번호 — 대화에 나온 번호 · 대화 수 · 지역(확인된 것 + 직원 입력)
  app.get('/api/meta-leads/autozone/stores', R, async (req, reply) => {
    if (!(await azReady())) return { ready: false, items: [] };
    const rows = (await query(
      `WITH n AS (SELECT az_store, count(*)::int AS n, max(last_at) AS last_at FROM meta_threads WHERE az_store IS NOT NULL GROUP BY az_store)
       SELECT COALESCE(n.az_store, s.store_no) AS store_no, COALESCE(n.n, 0) AS n, n.last_at, s.city, s.state, s.address, s.source, s.updated_at, u.name AS updated_by_name
         FROM n FULL JOIN autozone_stores s ON s.store_no = n.az_store LEFT JOIN users u ON u.id = s.updated_by
        ORDER BY (s.state IS NULL AND n.n > 0) DESC, COALESCE(n.n, 0) DESC, 1`)).rows;
    return { ready: true, tipo: AZ_TIPO, states: META_STATES, items: rows };
  });
  app.put('/api/meta-leads/autozone/stores/:no', W, async (req, reply) => {
    if (!(await azReady())) return reply.code(503).send({ error: 'migration_required' });
    const no = String(req.params.no || ''); if (!/^\d{4}$/.test(no)) return reply.code(400).send({ error: 'bad_store' });
    const b = req.body || {}; const t = (v, n) => { const x = String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, n); return x || null; };
    const state = t(b.state, 40); if (state && !META_STATES.includes(state)) return reply.code(400).send({ error: 'bad_state' });
    const prev = (await query(`SELECT state, city FROM autozone_stores WHERE store_no=$1`, [no])).rows[0] || null;
    await query(`INSERT INTO autozone_stores (store_no, city, state, address, source, updated_by, updated_at) VALUES ($1,$2,$3,$4,'manual',$5,now())
                 ON CONFLICT (store_no) DO UPDATE SET city=EXCLUDED.city, state=EXCLUDED.state, address=EXCLUDED.address, source='manual', updated_by=EXCLUDED.updated_by, updated_at=now()`,
      [no, t(b.city, 60), state, t(b.address, 200), req.ctx.perm.userId || null]);
    const located = state ? await fillRegions(query, no, prev) : 0;
    await logEvent({ userId: req.ctx.perm.userId, action: 'update', target: `autozone_store:${no}`, detail: { state, city: t(b.city, 60) } });
    return { ok: true, store_no: no, located };
  });

  // 1210 · 🔎 부품번호 찾기 · 재고 · 오퍼 — ① 차종 · 부품 카탈로그 매칭(이 문의만 다시) ② 대화 전체에 적힌 번호(CTR · SYD · 경쟁사 · OE) ③ 가용재고 · 입고 예정 · 가격
  //   body {discount} = 오퍼 할인율(%) · 답장 권한(R)으로 — 손님에게 오퍼를 쓰는 사람
  app.post('/api/meta-leads/:id/offer-scan', R, async (req, reply) => {
    const id = idOf(req.params.id); if (!id) return reply.code(400).send({ error: 'bad_id' });
    const base = (await query(`SELECT t.id, t.platform, t.thread_id, t.user_id AS psid, t.messages FROM meta_threads t WHERE t.id = $1`, [id])).rows[0];
    if (!base) return reply.code(404).send({ error: 'not_found' });
    let rematch = true;
    try { await matchThreads({ ids: [id] }); } catch (e) { rematch = false; req.log.warn({ err: String(e && e.message) }, '[meta-leads] offer rematch failed'); }
    const it = (await query(`SELECT COALESCE(t.m_items, t.ai_items) AS items, (t.m_items IS NOT NULL) AS items_manual FROM meta_threads t WHERE t.id = $1`, [id])).rows[0] || {};
    let messages = Array.isArray(base.messages) ? base.messages : [];
    try {
      if (base.platform === 'messenger') messages = mergeConversation(messages, await liveMessages(base.psid));
      else if (base.platform === 'whatsapp' && String(base.thread_id || '').startsWith('wa:')) messages = await waThreadMessages(base.psid);
    } catch (_) { /* 저장된 대화로 */ }
    const discount = Math.max(0, Math.min(90, Number(req.body && req.body.discount) || 0));
    const r = await offerScan({ items: it.items, messages }, { discount });
    return { id, rematch, discount, items: it.items || [], items_manual: !!it.items_manual, ...r };
  });

  // 0272 · 부품번호 매칭 — all=true 면 전부 다시(카탈로그 바뀐 뒤), id 면 한 건. 백그라운드(줄 세움) — 진행은 status.match
  app.post('/api/meta-leads/match', W, async (req) => {
    const all = !!(req.body && req.body.all); const id = idOf(req.body && req.body.id);
    if (id) { await matchThreads({ ids: [id] }); const out = (await query(`SELECT ${COLS} FROM meta_threads t WHERE t.id = $1`, [id])).rows[0]; return out ? { ...out, id: Number(out.id) } : { error: 'not_found' }; }
    if (all) matchThreads({ all: true }).catch((e) => app.log.warn({ err: String(e && e.message) }, '[meta-leads] match failed'));
    else kickMatch(app.log);
    return { started: true };
  });

  // 2026-10-13 · WhatsApp 앱 번호(8118250003) 대화 파일 올리기 {threads:[{phone,name,key,messages:[{at,me,text}]}]}
  app.post('/api/meta-leads/import-wa-app', { ...W, bodyLimit: 20 * 1024 * 1024 }, async (req, reply) => {
    const th = req.body && req.body.threads;
    if (!Array.isArray(th) || !th.length) return reply.code(400).send({ error: 'no_threads' });
    const r = await importWaAppThreads(th);
    await logEvent({ userId: req.ctx.perm.userId, action: 'update', target: 'meta_leads_import_wa_app', detail: r });
    return r;
  });

  // ───── 0295 · 광고별 문의 ─────
  app.get('/api/meta-leads/ads', R, async () => {
    // 문의마다 광고 하나(사람 > 웹훅 > 구분 문구) → 광고별 집계
    const per = (await query(`SELECT x.ad_id, count(*)::int AS n,
        count(*) FILTER (WHERE x.phone IS NOT NULL)::int AS phones,
        count(*) FILTER (WHERE x.status = 'nuevo')::int AS nuevo, count(*) FILTER (WHERE x.status = 'contactado')::int AS contactado,
        count(*) FILTER (WHERE x.status = 'derivado')::int AS derivado, count(*) FILTER (WHERE x.status = 'venta')::int AS venta,
        count(*) FILTER (WHERE x.status = 'descartado')::int AS descartado,
        count(*) FILTER (WHERE x.platform = 'messenger')::int AS messenger, count(*) FILTER (WHERE x.platform = 'instagram')::int AS instagram,
        count(*) FILTER (WHERE x.platform = 'whatsapp')::int AS whatsapp,
        count(*) FILTER (WHERE x.ad_src = 'manual')::int AS by_manual, count(*) FILTER (WHERE x.ad_src = 'meta')::int AS by_meta,
        count(*) FILTER (WHERE x.ad_src = 'texto')::int AS by_text,
        min(x.first_at) AS first_at, max(x.last_at) AS last_at
      FROM (SELECT ${AD_EXPR} AS ad_id, ${AD_SRC_EXPR} AS ad_src, COALESCE(t.m_phone, t.ai_phone, t.a_phone) AS phone, t.status, t.platform, t.first_at, t.last_at
              FROM meta_threads t) x
      GROUP BY x.ad_id`)).rows;
    const byAd = new Map(per.map((r) => [r.ad_id, r]));
    const ads = (await query(`SELECT a.ad_id, a.name, a.memo, a.match_text, a.active, a.created_at, a.updated_at, u.name AS updated_by_name,
                                     (SELECT max(at) FROM meta_ad_touches x WHERE x.ad_id = a.ad_id) AS last_touch_at,
                                     (SELECT x.headline FROM meta_ad_touches x WHERE x.ad_id = a.ad_id AND x.headline IS NOT NULL ORDER BY x.at DESC LIMIT 1) AS headline
                                FROM meta_ads a LEFT JOIN users u ON u.id = COALESCE(a.updated_by, a.created_by)
                               ORDER BY a.active DESC, a.created_at DESC`)).rows;
    const zero = { n: 0, phones: 0, nuevo: 0, contactado: 0, derivado: 0, venta: 0, descartado: 0, messenger: 0, instagram: 0, whatsapp: 0, by_manual: 0, by_meta: 0, by_text: 0, first_at: null, last_at: null };
    const reg = new Set(ads.map((a) => a.ad_id));
    // 웹훅으로 들어왔는데 아직 이름을 안 붙인 광고 ID — 문의가 아직 목록에 없어도(가져오기 전) 보여 준다
    const touches = (await query(`SELECT ad_id, count(DISTINCT platform || ':' || user_id)::int AS people, max(at) AS last_touch_at,
                                         (array_agg(headline ORDER BY at DESC) FILTER (WHERE headline IS NOT NULL))[1] AS headline
                                    FROM meta_ad_touches GROUP BY ad_id`)).rows;
    // 1112 · 대화 글에서 찾은 광고 ID(웹훅 기록 없음)도 미등록으로 보여 준다 — 예전엔 어느 줄에도 안 나와 문의가 사라져 보였다
    const tmap = new Map(touches.map((x) => [x.ad_id, x]));
    const unregIds = [...new Set(touches.map((x) => x.ad_id).concat(per.map((r) => r.ad_id).filter(Boolean)))].filter((id) => !reg.has(id));
    const unregistered = unregIds.map((id) => { const x = tmap.get(id) || {}; return { ...zero, ...(byAd.get(id) || {}), ad_id: id, people: x.people || 0, headline: x.headline || null, last_touch_at: x.last_touch_at || null }; })
      .sort((a, b) => b.n - a.n || String(b.last_touch_at).localeCompare(String(a.last_touch_at)));
    const lastTouch = (await query(`SELECT max(at) AS at, count(*)::int AS n FROM meta_ad_touches`)).rows[0];
    return { ads: ads.map((a) => ({ ...zero, ...(byAd.get(a.ad_id) || {}), ...a })), unregistered,
      none: { ...zero, ...(byAd.get(null) || {}) }, touches: { n: lastTouch.n, last_at: lastTouch.at } };
  });

  const adBody = (b, partial) => {
    const o = {};
    if (!partial || b.name !== undefined) { const v = String(b.name == null ? '' : b.name).trim().slice(0, 120); if (!v) return { error: 'name_required' }; o.name = v; }
    for (const k of ['memo', 'match_text']) if (b[k] !== undefined) { const v = String(b[k] == null ? '' : b[k]).trim().slice(0, k === 'memo' ? 1000 : 200); o[k] = v || null; }
    if (o.match_text && o.match_text.length < 3) return { error: 'match_text_short' };
    if (b.active !== undefined) o.active = !!b.active;
    return { o };
  };
  app.post('/api/meta-leads/ads', ADS_W, async (req, reply) => {
    const b = req.body || {};
    const ad = cleanAdId(b.ad_id); if (!ad) return reply.code(400).send({ error: 'bad_ad_id' });
    const { o, error } = adBody(b, false); if (error) return reply.code(400).send({ error });
    const r = (await query(`INSERT INTO meta_ads (ad_id, name, memo, match_text, active, created_by, updated_by) VALUES ($1,$2,$3,$4,$5,$6,$6)
                            ON CONFLICT (ad_id) DO NOTHING RETURNING *`,
      [ad, o.name, o.memo ?? null, o.match_text ?? null, o.active ?? true, req.ctx.perm.userId])).rows[0];
    if (!r) return reply.code(409).send({ error: 'ad_exists' });
    await logEvent({ userId: req.ctx.perm.userId, action: 'create', target: 'meta_ad', detail: { ad_id: ad, name: o.name } });
    return r;
  });
  app.patch('/api/meta-leads/ads/:adId', ADS_W, async (req, reply) => {
    const ad = cleanAdId(req.params.adId); if (!ad) return reply.code(400).send({ error: 'bad_ad_id' });
    const { o, error } = adBody(req.body || {}, true); if (error) return reply.code(400).send({ error });
    const keys = Object.keys(o); if (!keys.length) return reply.code(400).send({ error: 'nothing_to_update' });
    const args = [ad, ...keys.map((k) => o[k]), req.ctx.perm.userId];
    const r = (await query(`UPDATE meta_ads SET ${keys.map((k, i) => `${k} = $${i + 2}`).join(', ')}, updated_by = $${keys.length + 2}, updated_at = now() WHERE ad_id = $1 RETURNING *`, args)).rows[0];
    if (!r) return reply.code(404).send({ error: 'not_found' });
    await logEvent({ userId: req.ctx.perm.userId, action: 'update', target: 'meta_ad', detail: { ad_id: ad, ...o } });
    return r;
  });
  app.delete('/api/meta-leads/ads/:adId', ADS_W, async (req, reply) => {
    const ad = cleanAdId(req.params.adId); if (!ad) return reply.code(400).send({ error: 'bad_ad_id' });
    const r = (await query(`DELETE FROM meta_ads WHERE ad_id = $1 RETURNING ad_id, name`, [ad])).rows[0];
    if (!r) return reply.code(404).send({ error: 'not_found' });
    await logEvent({ userId: req.ctx.perm.userId, action: 'delete', target: 'meta_ad', detail: r });
    return { ok: true };
  });
  app.post('/api/meta-leads/ads/subscribe', ADS_W, async (req, reply) => {
    if (!metaLeadsConfigured()) return reply.code(400).send({ error: 'no_token' });
    const p = await resolvePage(); if (p.error) return reply.code(400).send({ error: 'page', detail: p.error });
    const r = await subscribePage({ pageId: metaPageId(), token: p.token, version: process.env.META_GRAPH_VERSION || process.env.WHATSAPP_API_VERSION || 'v20.0' });
    await logEvent({ userId: req.ctx.perm.userId, action: 'update', target: 'meta_page_subscribe', detail: r });
    if (!r.ok) return reply.code(400).send({ error: 'subscribe_failed', detail: r.error });
    return { ok: true };
  });
}
