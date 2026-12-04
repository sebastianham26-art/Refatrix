// =====================================================================
// Refatrix ERP · aiModelGuard.js — 은퇴한 Claude 모델 자동 교체 (2026-12-01)
//
//   사고: claude-sonnet-4-5-20250929 가 2026-11-30 에 은퇴 → 방문·상담 녹음 요약이 전부
//         「ai: model: … was not found」 로 실패(받아쓰기는 끝났고 요약 단계에서 실패).
//   같은 기본값을 쓰는 화면이 여럿(녹음 요약·고객 방문·설문 판독·WBR/MBR·일일 요약·홍보 이미지·문의 분석)이라
//   파일마다 고치지 않고, Anthropic Messages API 호출 한 곳에서 막는다.
//
//   ① 요청 전: 알려진 옛 모델(claude-3*, claude-*-4*)이면 현재 모델로 바꿔 보낸다.
//      환경변수(VISIT_AI_MODEL 등)에 옛 이름이 남아 있어도 동작한다.
//   ② 응답이 「모델 없음」(404 not_found)이면 현재 기본 모델로 한 번 더 보낸다 — 다음 은퇴 때도 멈추지 않게.
//   ④ (2026-12-03) 새 모델이 도구 강제(tool_choice type "tool"/"any")를 거부하면(400) tool_choice 를 auto 로 바꾸고
//      「반드시 그 도구로 답하라」 시스템 지시를 붙여 한 번 더 보낸다. 거부한 모델은 기억해 다음부터는 처음부터 auto 로 보낸다.
//   현재 모델: AI_MODEL_SONNET(기본 claude-sonnet-5-5) · AI_MODEL_HAIKU(기본 claude-haiku-5-5)
//
//   그리고 서버가 뜰 때, 모델 은퇴로 실패한 최근 14일 녹음을 다시 대기열에 넣는다
//   (받아쓴 전사문이 남아 있으면 요약만 다시 한다 — 음성 인식 비용 없음).
// =====================================================================

export const SONNET_NOW = () => process.env.AI_MODEL_SONNET || 'claude-sonnet-5-5';
export const HAIKU_NOW = () => process.env.AI_MODEL_HAIKU || 'claude-haiku-5-5';

const OLD_RE = /^claude-(?:3|instant|2|(?:sonnet|opus|haiku)-[34](?:[-.]|$))/i;
export function isOldModel(m) { return OLD_RE.test(String(m || '').trim()); }
export function replacementFor(m) { return /haiku/i.test(String(m || '')) ? HAIKU_NOW() : SONNET_NOW(); }
export function modelNotFound(status, text) {
  return Number(status) === 404 || (/not_found/i.test(String(text || '')) && /model/i.test(String(text || '')));
}

const URL_RE = /^https:\/\/api\.anthropic\.com\/v1\/messages/;

// ④ 도구 강제 거부 대응
const NO_FORCED_TOOL = new Set();     // 도구 강제를 거부한 모델(서버가 떠 있는 동안 기억)
export function isForcedToolChoice(tc) { return !!tc && typeof tc === 'object' && (tc.type === 'tool' || tc.type === 'any'); }
export function forcedToolRejected(status, text) {
  return Number(status) === 400 && /tool_choice/i.test(String(text || '')) && /not supported/i.test(String(text || ''));
}
export function relaxToolChoice(body) {
  const tc = body.tool_choice;
  if (!isForcedToolChoice(tc)) return body;
  const hint = tc.type === 'tool' && tc.name
    ? `답은 반드시 ${tc.name} 도구를 호출해서 제출하라. 도구 밖에 설명 문장을 쓰지 마라.`
    : '답은 반드시 제공된 도구 중 하나를 호출해서 제출하라.';
  const out = { ...body, tool_choice: { type: 'auto' } };
  if (tc.disable_parallel_tool_use != null) out.tool_choice.disable_parallel_tool_use = tc.disable_parallel_tool_use;
  if (Array.isArray(body.system)) out.system = [...body.system, { type: 'text', text: hint }];
  else out.system = body.system ? `${body.system}\n\n${hint}` : hint;
  return out;
}

export function installAiModelGuard(log = console) {
  if (globalThis.__refatrixAiGuard || typeof globalThis.fetch !== 'function') return false;
  const orig = globalThis.fetch.bind(globalThis);
  globalThis.__refatrixAiGuard = { orig };
  globalThis.fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : (input && input.url) || '';
    if (!URL_RE.test(url) || !init || typeof init.body !== 'string') return orig(input, init);
    let body;
    try { body = JSON.parse(init.body); } catch (_) { return orig(input, init); }
    if (!body || typeof body.model !== 'string') return orig(input, init);
    const asked = body.model;
    if (isOldModel(asked)) body.model = replacementFor(asked);
    if (NO_FORCED_TOOL.has(body.model) && isForcedToolChoice(body.tool_choice)) body = relaxToolChoice(body);
    let resp = await orig(input, { ...init, body: JSON.stringify(body) });
    // ④ 도구 강제 거부(400) → auto + 지시로 한 번 더
    if (resp.status === 400 && isForcedToolChoice(body.tool_choice)) {
      const txt = await resp.clone().text().catch(() => '');
      if (forcedToolRejected(resp.status, txt)) {
        NO_FORCED_TOOL.add(body.model);
        try { log.warn && log.warn(`[aiModelGuard] ${body.model} rejects forced tool_choice → auto`); } catch (_) { /* */ }
        body = relaxToolChoice(body);
        resp = await orig(input, { ...init, body: JSON.stringify(body) });
      }
    }
    if (!resp.ok && resp.status === 404) {
      const txt = await resp.clone().text().catch(() => '');
      if (modelNotFound(resp.status, txt)) {
        const next = replacementFor(body.model);
        if (next !== body.model) {
          try { log.warn && log.warn(`[aiModelGuard] model ${body.model} not found → ${next}`); } catch (_) { /* 로그 실패 무시 */ }
          body.model = next;
          resp = await orig(input, { ...init, body: JSON.stringify(body) });
        }
      }
    }
    // ③ 답이 길이 상한(max_tokens)에서 잘렸으면 상한을 늘려 한 번 더 — 새 모델은 같은 요약을 더 길게 써서
    //    1800 토큰에 JSON 이 잘리고 「ai_parse」 로 실패했다(12-01, 긴 녹음만).
    if (resp.ok && Number(body.max_tokens) > 0 && Number(body.max_tokens) < MAX_TOKENS_CAP) {
      const data = await resp.clone().json().catch(() => null);
      if (data && data.stop_reason === 'max_tokens') {
        const more = Math.min(MAX_TOKENS_CAP, Math.max(Number(body.max_tokens) * 3, 4000));
        try { log.warn && log.warn(`[aiModelGuard] cut at max_tokens ${body.max_tokens} → ${more}`); } catch (_) { /* */ }
        const again = await orig(input, { ...init, body: JSON.stringify({ ...body, max_tokens: more }) });
        if (again.ok) return again;
      }
    }
    return resp;
  };
  return true;
}
const MAX_TOKENS_CAP = 12000;

// 모델 은퇴로 실패한 녹음 되살리기(최근 14일) — 상담 녹음 · 고객 방문 녹음 · 고객개발 Alta 초안
export async function requeueModelFailures(query, log = console) {
  const like = `%model%not found%`;
  const out = {};
  const run = async (key, sql) => {
    try { out[key] = (await query(sql, [like])).rowCount; } catch (_) { out[key] = null; /* 표가 없으면 넘어감 */ }
  };
  //    ai_parse(요약 JSON 이 길이 상한에 잘림)도 같이 — ③ 로 이제는 늘려서 다시 받는다
  await run('consult', `UPDATE sales_consult_recordings SET status='queued', error=NULL
                         WHERE status='failed' AND (error ILIKE $1 OR error='ai_parse') AND created_at > now() - INTERVAL '14 days'`);
  await run('visit', `UPDATE sales_visit_recordings SET status='queued', error=NULL
                       WHERE status='failed' AND (error ILIKE $1 OR error='ai_parse') AND created_at > now() - INTERVAL '14 days'`);
  // 요약은 됐는데 Alta 초안만 실패한 건 — 다음 처리 때 다시 만들도록 표시만 되돌림(요약이 다시 돌면 초안도 다시 만든다)
  await run('alta', `UPDATE sales_consult_recordings SET status='queued', alta_status=NULL, alta_error=NULL
                      WHERE status='done' AND alta_status='failed' AND alta_error ILIKE $1 AND created_at > now() - INTERVAL '14 days'`);
  try { log.info && log.info({ requeued: out }, '[aiModelGuard] model-retired recordings requeued'); } catch (_) { /* */ }
  return out;
}
