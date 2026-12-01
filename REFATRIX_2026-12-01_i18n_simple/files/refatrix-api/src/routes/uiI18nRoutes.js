// 화면 번역(한국어 → 스페인어) 사전 — 2026-12-01 (0361_ui_i18n)
//
//   ERP 는 한국어로 먼저 만들어져서 크롬 자동번역이 화면을 깨거나 어색하게 옮긴다.
//   → 화면에 보이는 한국어 문구를 모아(collect) 디렉터가 「관리 › 화면 번역」에서 스페인어를 적어두면,
//     스페인어 모드 사용자의 화면에 바로(최대 90초 안) 그 문구로 바뀌어 나온다(refatrix-dict.js).
//
//   키(ko) 규칙 — 브라우저(refatrix-dict.js)가 만든다:
//     · 앞뒤 공백 제거 · 연속 공백 1칸
//     · 숫자 묶음(1,234.50 · 2026-11-27 · 12:30)은 {0} {1} … 자리표시로 바꾼다 → 「총 {0}건」 한 줄로 모든 숫자를 번역
//     · 굵게/작게 같은 글자 꾸밈이 섞인 문장은 [1]…[/1] 표시로 한 문장으로 묶는다 → 「고객을 [1]선택[/1]하면」
//   번역(es)에는 키에 있는 {n} · [n] · [/n] 표시가 똑같이 들어 있어야 저장된다.
import { authGuard, requireDirector } from '../middleware/authGuard.js';
import { query } from '../db.js';
import { SONNET_NOW } from '../aiModelGuard.js';

const HANGUL = /[가-힣ㄱ-ㆎ]/;
const MAX_KO = 500;
const MAX_BATCH = 200;
const MAX_SCREENS = 20;
const STATUSES = ['new', 'done', 'ignore'];

// ── 순수 함수(시험용으로 내보냄) ──
export function cleanKey(s) {
  return String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
}
export function isCollectable(ko) {
  const k = cleanKey(ko);
  return !!k && k.length <= MAX_KO && HANGUL.test(k);
}
// 키·번역에 들어 있는 자리표시({0}·[1]·[/1])를 정렬된 목록으로
export function markers(s) {
  return (String(s || '').match(/\{\d+\}|\[\/?\d+\]/g) || []).slice().sort();
}
// 번역 검사: 비어 있으면 OK(미번역으로 되돌림) · 자리표시가 원문과 똑같아야 함 · 한글이 남으면 안 됨
export function checkTranslation(ko, es) {
  const e = cleanKey(es);
  if (!e) return { ok: true, es: '' };
  if (e.length > 800) return { ok: false, error: 'too_long' };
  const a = markers(ko), b = markers(e);
  if (a.length !== b.length || a.some((x, i) => x !== b[i])) {
    return { ok: false, error: 'marker_mismatch', need: [...new Set(a)], got: [...new Set(b)] };
  }
  if (HANGUL.test(e)) return { ok: false, error: 'hangul_left' };
  return { ok: true, es: e };
}
export function screenName(s) {
  return String(s || '').replace(/[^A-Za-z0-9_.#=-]/g, '').slice(0, 60) || 'unknown';
}

let aiOverride = null;   // 시험용 — (prompt) => {ok, text}
export function setI18nAiCaller(fn) { aiOverride = fn || null; }
async function callAi(prompt) {
  if (aiOverride) return aiOverride(prompt);
  if (!process.env.ANTHROPIC_API_KEY) return { ok: false, error: 'no_ai_key' };
  const ctrl = new AbortController(); const t = setTimeout(() => ctrl.abort(), 90000);
  try {
    const r = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': process.env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model: SONNET_NOW(), max_tokens: 6000, temperature: 0, messages: [{ role: 'user', content: prompt }] }),
      signal: ctrl.signal,
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) return { ok: false, error: 'ai: ' + String((d.error && d.error.message) || 'http_' + r.status).slice(0, 200) };
    return { ok: true, text: (d.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('\n') };
  } catch (e) {
    return { ok: false, error: e && e.name === 'AbortError' ? 'ai: timeout' : 'ai: network' };
  } finally { clearTimeout(t); }
}
export function buildAiPrompt(rows, glossary) {
  const g = (glossary || []).map((x) => x.ko + ' → ' + x.es).join('\n');
  const items = rows.map((r) => ({ id: Number(r.id), ko: r.ko, screens: (r.screens || []).slice(0, 3) }));
  return 'Eres traductor de la interfaz de un ERP de Refatrix, distribuidora de autopartes de suspensión y dirección (marca CTR) en México.\n'
    + 'Traduce cada texto de la interfaz del coreano al español de México: corto, claro, tono de trabajo (usted), términos de refaccionaria '
    + '(cotización, venta, cobranza, existencia, pedido, cliente, factura, SKU, IVA). Botones = verbo corto. No traduzcas códigos ni marcas (CTR, SYD, SAT, VIO, KIT).\n'
    + 'REGLAS: conserva EXACTAMENTE los marcadores {0} {1} … y [1] [/1] [2] [/2] … (mismos números, misma cantidad); el texto entre [n] y [/n] es la parte en negrita/destacada. '
    + 'No dejes ninguna letra coreana. Conserva emojis y signos (·, →, ※).\n'
    + (g ? '\nGlosario ya aprobado (úsalo igual):\n' + g + '\n' : '')
    + '\nResponde SOLO con un arreglo JSON [{"id":número,"es":"texto"}] en el mismo orden.\n\nTextos:\n' + JSON.stringify(items);
}
export function parseAiJson(text) {
  const s = String(text || ''); const i = s.indexOf('['); const j = s.lastIndexOf(']');
  if (i < 0 || j <= i) return [];
  try { const a = JSON.parse(s.slice(i, j + 1)); return Array.isArray(a) ? a : []; } catch { return []; }
}

async function dictVersion() {
  const r = await query(
    `SELECT count(*)::int AS n, coalesce(max(extract(epoch FROM updated_at))::bigint, 0) AS t
       FROM ui_i18n WHERE status = 'done' AND es IS NOT NULL AND es <> ''`);
  const x = r.rows[0] || {};
  return Number(x.n || 0) + '-' + Number(x.t || 0);
}

export default async function uiI18nRoutes(app) {
  const guard = { preHandler: [authGuard] };
  const dir = { preHandler: [authGuard, requireDirector] };
  const missing = (e) => e && e.code === '42P01';

  // ① 사전 내려받기 — 로그인 전 화면도 쓰므로 인증 없음(번역 확정 문구만 내려감)
  //    ?v=지금 가진 버전 → 같으면 {same:true} (90초마다 확인해도 가볍게)
  app.get('/api/i18n/dict', async (req, reply) => {
    try {
      const v = await dictVersion();
      reply.header('Cache-Control', 'no-store');
      if (req.query && req.query.v && String(req.query.v) === v) return { v, same: true };
      const r = await query(`SELECT ko, es FROM ui_i18n WHERE status = 'done' AND es IS NOT NULL AND es <> ''`);
      const dict = {};
      for (const x of r.rows) dict[x.ko] = x.es;
      return { v, lang: 'es', dict };
    } catch (e) {
      if (missing(e)) return { v: '0-0', lang: 'es', dict: {}, migration_required: true };
      throw e;
    }
  });

  // ② 화면에 보인 한국어 문구 모으기 — 로그인한 모든 사용자 브라우저가 보낸다(새 문구만, 하루 1번)
  app.post('/api/i18n/collect', guard, async (req, reply) => {
    const b = req.body || {};
    const scr = screenName(b.screen);
    const seen = new Set();
    const items = [];
    for (const it of (Array.isArray(b.items) ? b.items : []).slice(0, MAX_BATCH)) {
      const ko = cleanKey(typeof it === 'string' ? it : it && it.ko);
      if (!isCollectable(ko) || seen.has(ko)) continue;
      seen.add(ko); items.push(ko);
    }
    if (!items.length) return { ok: true, n: 0 };
    try {
      await query(
        `INSERT INTO ui_i18n (ko, screens, hits)
         SELECT k, ARRAY[$2::text], 1 FROM unnest($1::text[]) AS k
         ON CONFLICT (ko) DO UPDATE SET
           hits = ui_i18n.hits + 1,
           last_seen = now(),
           screens = CASE WHEN $2::text = ANY(ui_i18n.screens) OR cardinality(ui_i18n.screens) >= ${MAX_SCREENS}
                          THEN ui_i18n.screens ELSE array_append(ui_i18n.screens, $2::text) END`,
        [items, scr]);
    } catch (e) {
      if (missing(e)) return reply.code(503).send({ error: 'migration_required' });
      throw e;
    }
    return { ok: true, n: items.length };
  });

  // ③ 관리 화면 목록 (디렉터)
  app.get('/api/i18n/strings', dir, async (req, reply) => {
    const q = req.query || {};
    const status = STATUSES.includes(q.status) ? q.status : (q.status === 'all' ? null : 'new');
    const where = []; const p = [];
    if (status) { p.push(status); where.push(`status = $${p.length}`); }
    if (q.screen) { p.push(String(q.screen)); where.push(`$${p.length} = ANY(screens)`); }
    if (q.q) { p.push('%' + String(q.q).trim() + '%'); where.push(`(ko ILIKE $${p.length} OR coalesce(es,'') ILIKE $${p.length})`); }
    const minHits = Math.max(0, Math.min(1000, Number(q.min_hits) || 0));
    if (minHits > 1) { p.push(minHits); where.push(`hits >= $${p.length}`); }
    const limit = Math.max(1, Math.min(500, Number(q.limit) || 100));
    const offset = Math.max(0, Number(q.offset) || 0);
    const order = q.sort === 'recent' ? 'last_seen DESC, id DESC' : (q.sort === 'ko' ? 'ko ASC' : 'hits DESC, id ASC');
    const W = where.length ? 'WHERE ' + where.join(' AND ') : '';
    try {
      const rows = await query(
        `SELECT id, ko, es, ai_es, status, screens, hits,
                to_char(last_seen AT TIME ZONE 'America/Mexico_City','YYYY-MM-DD HH24:MI') AS last_seen,
                to_char(updated_at AT TIME ZONE 'America/Mexico_City','YYYY-MM-DD HH24:MI') AS updated_at
           FROM ui_i18n ${W} ORDER BY ${order} LIMIT ${limit} OFFSET ${offset}`, p);
      const tot = await query(`SELECT count(*)::int AS n FROM ui_i18n ${W}`, p);
      const cnt = await query(`SELECT status, count(*)::int AS n FROM ui_i18n GROUP BY status`);
      const scr = await query(
        `SELECT s AS screen, count(*)::int AS n,
                sum(CASE WHEN status = 'new' THEN 1 ELSE 0 END)::int AS todo
           FROM ui_i18n, unnest(screens) AS s GROUP BY s ORDER BY s`);
      const counts = { new: 0, done: 0, ignore: 0 };
      for (const c of cnt.rows) counts[c.status] = Number(c.n);
      return {
        rows: rows.rows.map((r) => ({ ...r, id: Number(r.id), hits: Number(r.hits) })),
        total: Number(tot.rows[0].n), counts, screens: scr.rows.map((s) => ({ ...s, n: Number(s.n), todo: Number(s.todo) })),
        v: await dictVersion(),
      };
    } catch (e) {
      if (missing(e)) return reply.code(503).send({ error: 'migration_required' });
      throw e;
    }
  });

  // ④ 번역 저장 — {es, status?}. es 를 적으면 확정(done), 비우면 미번역(new), status:'ignore' 는 번역 안 함
  app.put('/api/i18n/strings/:id', dir, async (req, reply) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) return reply.code(400).send({ error: 'bad_id' });
    const b = req.body || {};
    const cur = await query(`SELECT id, ko FROM ui_i18n WHERE id = $1`, [id]);
    if (!cur.rows.length) return reply.code(404).send({ error: 'not_found' });
    let status = STATUSES.includes(b.status) ? b.status : null;
    let es = null;
    if (b.es !== undefined) {
      const chk = checkTranslation(cur.rows[0].ko, b.es);
      if (!chk.ok) return reply.code(400).send(chk);
      es = chk.es;
      if (!status) status = es ? 'done' : 'new';
    }
    if (!status) return reply.code(400).send({ error: 'nothing_to_save' });
    if (status === 'done' && !es) {
      const e2 = await query(`SELECT es FROM ui_i18n WHERE id = $1`, [id]);
      if (!e2.rows[0].es) return reply.code(400).send({ error: 'empty_translation' });
    }
    const r = await query(
      `UPDATE ui_i18n SET status = $2, es = CASE WHEN $3::text IS NULL THEN es ELSE nullif($3::text, '') END,
              updated_by = $4, updated_at = now()
        WHERE id = $1
        RETURNING id, ko, es, ai_es, status, screens, hits`,
      [id, status, es, req.ctx.perm.userId || null]);
    return { ok: true, row: { ...r.rows[0], id: Number(r.rows[0].id), hits: Number(r.rows[0].hits) }, v: await dictVersion() };
  });

  // ⑤ 직접 추가 — 아직 아무도 그 화면을 안 열어 모이지 않은 문구
  app.post('/api/i18n/strings', dir, async (req, reply) => {
    const b = req.body || {};
    const ko = cleanKey(b.ko);
    if (!isCollectable(ko)) return reply.code(400).send({ error: 'bad_ko' });
    const chk = checkTranslation(ko, b.es || '');
    if (!chk.ok) return reply.code(400).send(chk);
    const r = await query(
      `INSERT INTO ui_i18n (ko, es, status, screens, hits, updated_by, updated_at)
       VALUES ($1, nullif($2,''), $3, ARRAY[]::text[], 0, $4, now())
       ON CONFLICT (ko) DO UPDATE SET es = coalesce(nullif($2,''), ui_i18n.es),
              status = CASE WHEN $2 <> '' THEN 'done' ELSE ui_i18n.status END, updated_by = $4, updated_at = now()
       RETURNING id, ko, es, ai_es, status, screens, hits`,
      [ko, chk.es, chk.es ? 'done' : 'new', req.ctx.perm.userId || null]);
    return { ok: true, row: { ...r.rows[0], id: Number(r.rows[0].id), hits: Number(r.rows[0].hits) }, v: await dictVersion() };
  });

  // ⑥ 🤖 AI 추천 — 고른 줄(최대 60)의 스페인어 초안을 ai_es 에 담는다. 확정(저장)은 디렉터가 직접.
  app.post('/api/i18n/ai-suggest', dir, async (req, reply) => {
    const ids = [...new Set((Array.isArray((req.body || {}).ids) ? req.body.ids : []).map(Number).filter((n) => Number.isInteger(n) && n > 0))].slice(0, 60);
    if (!ids.length) return reply.code(400).send({ error: 'no_ids' });
    const rows = (await query(`SELECT id, ko, screens FROM ui_i18n WHERE id = ANY($1::bigint[])`, [ids])).rows;
    if (!rows.length) return { ok: true, items: [] };
    const gl = (await query(
      `SELECT ko, es FROM ui_i18n WHERE status = 'done' AND es IS NOT NULL AND length(ko) <= 14
        ORDER BY hits DESC LIMIT 120`)).rows;
    const ai = await callAi(buildAiPrompt(rows, gl));
    if (!ai.ok) return reply.code(502).send({ error: ai.error });
    const byId = new Map(rows.map((r) => [Number(r.id), r]));
    const items = [];
    for (const x of parseAiJson(ai.text)) {
      const r = byId.get(Number(x && x.id));
      if (!r) continue;
      const chk = checkTranslation(r.ko, x.es);
      if (!chk.ok || !chk.es) continue;
      items.push({ id: Number(r.id), es: chk.es });
    }
    for (const it of items) await query(`UPDATE ui_i18n SET ai_es = $2 WHERE id = $1`, [it.id, it.es]);
    return { ok: true, items, asked: rows.length };
  });
}
