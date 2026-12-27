// =====================================================================
// Refatrix ERP · bizplanMemoAi.js (2026-12-22 · 일정 › 사업계획 「✨ 회의 요약」)
//   회의 메모(사람마다 1개, 받아쓰기 포함)를 Claude 로 요약하고,
//   고객별 월별 액션 플랜 제안(메뉴판 ID)을 만든다. 제안은 화면에서 사람이 골라 반영한다(자동 반영 없음).
//   · ANTHROPIC_API_KEY 없으면 503(no_api_key).
//   · 모델: BIZPLAN_AI_MODEL → AI_MODEL_SONNET → claude-sonnet-5-5 (aiModelGuard 가 은퇴 모델 교체)
// =====================================================================
import { SONNET_NOW } from './aiModelGuard.js';

export const MEMO_MAX_EACH = 14000, MEMO_MAX_TOTAL = 45000;
const TIMEOUT_MS = 120000;
let callOverride = null;
export function setBizplanAiCaller(fn) { callOverride = fn || null; }
export const aiModel = () => process.env.BIZPLAN_AI_MODEL || SONNET_NOW();

export function buildMemoPrompt({ memos, customers, menu, reps }) {
  let budget = MEMO_MAX_TOTAL;
  const ms = [];
  for (const m of memos) {
    if (budget <= 0) break;
    let body = String(m.body || '').slice(-MEMO_MAX_EACH);          // 받아쓰기는 뒤가 최신 — 뒤쪽을 남긴다
    if (body.length > budget) body = body.slice(-budget);
    budget -= body.length;
    ms.push(`### Memo de ${m.name} (actualizado ${m.updated_at})\n${body}`);
  }
  const cs = customers.map((c) => `${c.id} | ${c.rep} | ${c.name}${c.codes ? ' | ' + c.codes : ''}`).join('\n');
  const mn = menu.map((x) => `${x.id} [${x.t}] ${x.es}`).join('\n');
  return `Eres el asistente de la Dirección General de Refatrix (distribuidor de autopartes CTR en México: horquillas, rótulas, terminales, tornillos estabilizadores).
Abajo están las notas de la junta de planeación de ventas 2027 (algunas son transcripción automática de voz, con errores; interprétalas con sentido común).

TAREA: devuelve SOLO un objeto JSON (sin texto antes ni después, sin \`\`\`), con esta forma exacta:
{
 "resumen": ["3 a 8 puntos: de qué se habló, con números y nombres concretos"],
 "decisiones": ["lo que se decidió (quién, qué, cuándo)"],
 "pendientes": ["dudas o temas sin cerrar, con responsable si se dijo"],
 "acciones": [{"plan_id": 123, "mes": 4, "menu": "D01", "nota": "qué exactamente, quién, con qué recursos (máx. 180 caracteres)", "por_que": "frase corta de la nota de donde sale", "nota_ko": "la misma nota en coreano", "por_que_ko": "la misma frase en coreano"}],
 "ko": {"resumen": ["…en coreano"], "decisiones": ["…"], "pendientes": ["…"]}
}

REGLAS:
- "acciones" solo cuando la nota menciona o implica claramente a un cliente de la lista y una acción del menú. plan_id y menu DEBEN existir en las listas. mes = 1..12 del año del plan (si no se dice, el mes más cercano que tenga sentido; si es "ya", el mes actual o enero).
- No inventes clientes, cifras ni acuerdos. Si nada aplica, "acciones": [].
- Máximo 40 acciones. Español de México para resumen/decisiones/pendientes/nota; coreano en "ko".

VENDEDORES: ${reps.join(', ')}

CLIENTES DEL PLAN (plan_id | vendedor | cliente | códigos del plan):
${cs || '(sin clientes)'}

MENÚ DE ACCIONES (id [tipo: def=defensa, kit=kit/desarrollo, new=clientes nuevos] acción):
${mn}

NOTAS DE LA JUNTA:
${ms.join('\n\n') || '(vacío)'}`;
}

const arr = (v, n, len) => (Array.isArray(v) ? v : []).map((x) => String(x ?? '').trim().slice(0, len)).filter(Boolean).slice(0, n);
export function parseMemoSummary(text, { planIds, menuIds }) {
  let s = String(text || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
  const a = s.indexOf('{'), b = s.lastIndexOf('}');
  if (a < 0 || b < a) throw new Error('ai_bad_json');
  const j = JSON.parse(s.slice(a, b + 1));
  const pid = new Set(planIds.map(Number)), mid = new Set(menuIds);
  const seen = new Set();
  const acciones = (Array.isArray(j.acciones) ? j.acciones : []).map((x) => ({
    plan_id: Number(x?.plan_id), mes: Number(x?.mes), menu: String(x?.menu ?? '').trim(),
    nota: String(x?.nota ?? '').trim().slice(0, 200), por_que: String(x?.por_que ?? '').trim().slice(0, 200),
    nota_ko: String(x?.nota_ko ?? '').trim().slice(0, 200), por_que_ko: String(x?.por_que_ko ?? '').trim().slice(0, 200),
  })).filter((x) => pid.has(x.plan_id) && Number.isInteger(x.mes) && x.mes >= 1 && x.mes <= 12 && mid.has(x.menu))
    .filter((x) => { const k = `${x.plan_id}|${x.mes}|${x.menu}`; if (seen.has(k)) return false; seen.add(k); return true; })
    .slice(0, 40);
  const ko = j.ko && typeof j.ko === 'object' ? j.ko : {};
  return {
    resumen: arr(j.resumen, 12, 400), decisiones: arr(j.decisiones, 15, 400), pendientes: arr(j.pendientes, 15, 400), acciones,
    ko: { resumen: arr(ko.resumen, 12, 400), decisiones: arr(ko.decisiones, 15, 400), pendientes: arr(ko.pendientes, 15, 400) },
  };
}

export async function callMemoAi(prompt, maxTokens = 6000) {
  if (callOverride) return callOverride(prompt);
  if (!process.env.ANTHROPIC_API_KEY) return { ok: false, error: 'no_api_key', code: 503 };
  const ctrl = new AbortController(); const t = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const r = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': process.env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model: aiModel(), max_tokens: maxTokens, messages: [{ role: 'user', content: prompt }] }),
      signal: ctrl.signal,
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) return { ok: false, error: 'ai: ' + String((d.error && d.error.message) || 'http_' + r.status).slice(0, 200), code: 502 };
    return { ok: true, text: (d.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('\n'), model: d.model || aiModel() };
  } catch (e) {
    return { ok: false, error: e && e.name === 'AbortError' ? 'ai: timeout' : 'ai: network', code: 504 };
  } finally { clearTimeout(t); }
}

// 1222i: 한국어 번역 — 메모 원문(받아쓰기 포함) · 요약의 액션 제안
export const TR_MAX = 16000;
export function buildMemoTranslatePrompt(text) {
  return `Traduce al coreano el siguiente memo de una junta de ventas de Refatrix (autopartes CTR en México). Parte puede ser transcripción automática de voz con errores: tradúcela con sentido, sin inventar.
Conserva igual: códigos de producto (CQ0280, CB0336…), números, montos, fechas, nombres de personas, clientes y marcas, y las marcas de hora [10:15].
Conserva los saltos de línea. Devuelve SOLO la traducción, sin comentarios.

MEMO:
${String(text || '').slice(-TR_MAX)}`;
}
export function buildActionsTranslatePrompt(items) {
  return `Traduce al coreano los campos "nota" y "por_que" de cada elemento. Conserva códigos, números, nombres y montos.
Devuelve SOLO un arreglo JSON: [{"i":0,"nota_ko":"…","por_que_ko":"…"}] con el mismo "i".

${JSON.stringify(items.map((x, i) => ({ i, nota: x.nota || '', por_que: x.por_que || '' })))}`;
}
export function parseActionsTranslation(text, n) {
  let s = String(text || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
  const a = s.indexOf('['), b = s.lastIndexOf(']');
  if (a < 0 || b < a) throw new Error('ai_bad_json');
  const out = Array.from({ length: n }, () => ({ nota_ko: '', por_que_ko: '' }));
  for (const x of JSON.parse(s.slice(a, b + 1))) {
    const i = Number(x?.i);
    if (Number.isInteger(i) && i >= 0 && i < n) out[i] = { nota_ko: String(x.nota_ko ?? '').trim().slice(0, 200), por_que_ko: String(x.por_que_ko ?? '').trim().slice(0, 200) };
  }
  return out;
}


// 1228: 그날 회의 요약 — 사실(누가·어떤 고객·어떤 제품) → 거론된 대안·해결·발전 방안 → 액션 플랜 → 펜딩
export const DAY_MAX_TOTAL = 60000;
export function buildDaySummaryPrompt({ day, memos, transcripts, notes, customers, menu, reps }) {
  let budget = DAY_MAX_TOTAL;
  const take = (t, each) => { let b = String(t || '').slice(-each); if (b.length > budget) b = b.slice(-budget); budget -= b.length; return b; };
  const ms = memos.map((m) => `### Memo de ${m.name}\n${take(m.body, MEMO_MAX_EACH)}`).filter((x) => budget > 0 || x);
  const tr = transcripts.map((t) => `### Transcripción automática (grabó ${t.name})\n${take(t.body, 20000)}`);
  const ns = notes.slice(0, 400).map((n) => `${n.plan_id} | ${n.rep} | ${n.cliente} | ${n.mes} | ${n.tipo}${n.codigo ? ' ' + n.codigo : ''} | ${n.nota}`).join('\n');
  const cs = customers.map((c) => `${c.id} | ${c.rep} | ${c.name}${c.codes ? ' | ' + c.codes : ''}`).join('\n');
  const mn = menu.map((x) => `${x.id} [${x.t}] ${x.es}`).join('\n');
  return `Eres el asistente de la Dirección General de Refatrix (distribuidor de autopartes CTR en México: horquillas, rótulas, terminales, tornillos estabilizadores).
Hoy (${day}) hubo junta diaria de seguimiento del plan de ventas 2027. Abajo están: los memos que escribió cada quien en la junta, la transcripción automática de voz (con errores; interprétala con sentido común) y las notas por cliente y producto que los vendedores tienen en el plan.

TAREA: arma el RESUMEN DEL DÍA en este orden:
1) "hechos": primero los HECHOS — qué pasó, con qué vendedor, qué cliente y qué producto (código CTR si se dijo), con números. Solo lo que dicen las notas.
2) "alternativas": qué alternativas, soluciones o ideas de mejora se mencionaron para esos hechos (quién lo propuso si se sabe).
3) "acciones": el plan de acción — qué hay que hacer, quién, para cuándo. Si la acción es para un cliente de la lista y encaja en un ítem del menú, pon plan_id, mes (1..12) y menu; si no, déjalos en null.
4) "pendientes": lo que quedó por confirmar o investigar, con responsable si se dijo.

Devuelve SOLO un objeto JSON (sin texto antes ni después, sin \`\`\`), con esta forma exacta:
{
 "hechos": [{"texto": "…", "vendedor": "nombre o ''", "cliente": "nombre o ''", "producto": "código/producto o ''", "texto_ko": "lo mismo en coreano"}],
 "alternativas": [{"texto": "…", "texto_ko": "…"}],
 "acciones": [{"que": "qué exactamente (máx. 180 caracteres)", "quien": "responsable", "cuando": "fecha o plazo", "plan_id": 123, "mes": 4, "menu": "D01", "que_ko": "lo mismo en coreano"}],
 "pendientes": [{"texto": "…", "responsable": "nombre o ''", "texto_ko": "…"}]
}

REGLAS:
- No inventes clientes, cifras, productos ni acuerdos. Si algo no se dijo, déjalo vacío.
- plan_id y menu, si los pones, DEBEN existir en las listas; si dudas, null.
- Máximo 15 hechos, 12 alternativas, 30 acciones, 15 pendientes. Español de México; coreano en los campos *_ko.

VENDEDORES: ${reps.join(', ')}

CLIENTES DEL PLAN (plan_id | vendedor | cliente | códigos):
${cs || '(sin clientes)'}

MENÚ DE ACCIONES (id [tipo] acción):
${mn || '(sin menú)'}

NOTAS DEL PLAN POR CLIENTE Y PRODUCTO (plan_id | vendedor | cliente | mes | tipo código | nota):
${ns || '(sin notas)'}

MEMOS DE LA JUNTA:
${ms.join('\n\n') || '(vacío)'}

TRANSCRIPCIÓN:
${tr.join('\n\n') || '(sin grabación)'}`;
}
const s2 = (v, n) => String(v ?? '').trim().slice(0, n);
export function parseDaySummary(text, { planIds, menuIds }) {
  let s = String(text || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
  const a = s.indexOf('{'), b = s.lastIndexOf('}');
  if (a < 0 || b < a) throw new Error('ai_bad_json');
  const j = JSON.parse(s.slice(a, b + 1));
  const pid = new Set(planIds.map(Number)), mid = new Set(menuIds);
  const L = (v, n) => (Array.isArray(v) ? v : []).slice(0, n);
  const hechos = L(j.hechos, 15).map((x) => ({ texto: s2(x?.texto, 400), vendedor: s2(x?.vendedor, 60), cliente: s2(x?.cliente, 120), producto: s2(x?.producto, 80), texto_ko: s2(x?.texto_ko, 400) })).filter((x) => x.texto);
  const alternativas = L(j.alternativas, 12).map((x) => ({ texto: s2(x?.texto, 400), texto_ko: s2(x?.texto_ko, 400) })).filter((x) => x.texto);
  const acciones = L(j.acciones, 30).map((x) => {
    const p = Number(x?.plan_id), m = Number(x?.mes), mn = s2(x?.menu, 40);
    const ok = pid.has(p) && Number.isInteger(m) && m >= 1 && m <= 12 && mid.has(mn);
    return { que: s2(x?.que, 200), quien: s2(x?.quien, 60), cuando: s2(x?.cuando, 60), que_ko: s2(x?.que_ko, 200), plan_id: ok ? p : null, mes: ok ? m : null, menu: ok ? mn : null };
  }).filter((x) => x.que);
  const pendientes = L(j.pendientes, 15).map((x) => ({ texto: s2(x?.texto, 400), responsable: s2(x?.responsable, 60), texto_ko: s2(x?.texto_ko, 400) })).filter((x) => x.texto);
  return { v: 2, hechos, alternativas, acciones, pendientes };
}
