// =====================================================================
// Refatrix ERP · pfSampleResults.js — REFATRIX Platform 샘플 판정 결과 (0385 · 2026-12-14)
//   요청서 [REFATRIX-SAMPLE-RESULT] 2번 — POST /api/pf-catalog/sample-results
//
//   판정 5종: match(✓ 매칭 확정) · alt(⇄ 대체 매칭) · new(✚ 신규 코드) · nomatch(✗ 매칭 없음) · hold(⏸ 보류)
//   샘플 하나 = ref 1행. 같은 ref 가 다시 오면
//     · 내용(판정 · CTR · 메모 · 사양 · 반영 결과 · 샘플 줄 …)이 같으면 → 200, 이력 없음(플랫폼 재전송 · 대기 일괄 재전송에 안전)
//     · 바뀌었으면 → 이전 행 전체를 pf_sample_result_hist 에 남기고 최신 값으로 덮어씀(200)
//   처음이면 201. ref · result 가 없거나 result 가 5종이 아니면 422.
//   가격 · 재고 · 제품은 건드리지 않는다(제품 생성 · 연결은 기존 items · confirm API 가 한다).
// =====================================================================
import { query, withTx } from './db.js';

export const RESULTS = {
  match: { label: '매칭 확정', icon: '✓' }, alt: { label: '대체 매칭', icon: '⇄' }, new: { label: '신규 코드', icon: '✚' },
  nomatch: { label: '매칭 없음', icon: '✗' }, hold: { label: '보류', icon: '⏸' },
};
// 결과 별칭 — 플랫폼은 코드로 보내지만, 이름으로 와도 받는다
const RESULT_ALIAS = {
  match: 'match', confirmed: 'match', '매칭확정': 'match', alt: 'alt', alternative: 'alt', '대체매칭': 'alt', '대체': 'alt',
  new: 'new', '신규코드': 'new', '신규': 'new', nomatch: 'nomatch', no_match: 'nomatch', none: 'nomatch', '매칭없음': 'nomatch',
  hold: 'hold', pending: 'hold', '보류': 'hold',
};
export function canonResult(v) {
  const k = String(v == null ? '' : v).trim().toLowerCase().replace(/[\s·\-]+/g, '');
  return RESULT_ALIAS[k] || null;
}
/** 코드 비교용 — 대문자 · 영숫자만(OE: 접두어 제거). 개발요청 normCode 와 같은 규칙. */
export function normSample(v) {
  return String(v == null ? '' : v).toUpperCase().replace(/^OE:/, '').replace(/[^A-Z0-9]/g, '');
}
const txt = (v, n) => String(v == null ? '' : v).replace(/\r\n?/g, '\n').trim().slice(0, n);
const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : null);
function isoOrNull(v) {
  if (!v) return null;
  const t = Date.parse(String(v));
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}
// JSON 크기 제한(악성 · 실수 방지) — 넘으면 잘라 둔다
function capJson(v, max = 20000) {
  if (v == null) return null;
  const s = JSON.stringify(v);
  return s.length <= max ? v : { _truncated: true, head: s.slice(0, max) };
}

/** 요청 본문 → {values} | {error}. (순수) */
export function parseSampleResult(body) {
  const b = obj(body);
  if (!b) return { error: 'ref · result 필수', code: 'bad_body' };
  const ref = txt(b.ref, 200);
  const result = canonResult(b.result);
  if (!ref || !String(b.result == null ? '' : b.result).trim()) return { error: 'ref · result 필수', code: 'required' };
  if (!result) return { error: 'result 는 match · alt · new · nomatch · hold 중 하나', code: 'bad_result' };
  const s = obj(b.sample) || {};
  const kindIn = txt(s.kind, 10).toLowerCase();
  let code = txt(s.code, 120);
  // sample 이 없으면 ref(trk:<코드>)에서 꺼낸다
  if (!code) code = ref.replace(/^trk:/i, '');
  const kind = kindIn === 'oe' || kindIn === 'syd' ? kindIn : (/^OE:/i.test(code) ? 'oe' : 'syd');
  const label = txt(s.label, 120) || code.replace(/^OE:/i, '');
  const rows = Array.isArray(s.rows) ? s.rows.slice(0, 50).map((r) => txt(typeof r === 'string' ? r : JSON.stringify(r), 300)).filter(Boolean) : [];
  const spec = obj(b.spec);
  const effect = obj(b.effect);
  return {
    values: {
      ref, sample_kind: kind, sample_code: code, sample_label: label, sample_norm: normSample(label || code), sample_rows: rows,
      result, result_label: txt(b.result_label, 40) || RESULTS[result].label,
      ctr: txt(b.ctr, 40).replace(/\s+/g, '').toUpperCase(),
      note: txt(b.note, 2000),
      spec: result === 'new' || spec ? capJson(spec) : null,
      effect: capJson(effect, 4000),
      judged_by: txt(b.by, 80) || null,
      judged_at: isoOrNull(b.at),
      source: txt(b.source, 60) || null,
    },
  };
}

// 키 순서와 상관없이 같은 값이면 같은 문자열(JSONB 는 키 순서를 바꿔 돌려준다)
function stable(v) {
  if (Array.isArray(v)) return '[' + v.map(stable).join(',') + ']';
  if (v && typeof v === 'object') return '{' + Object.keys(v).sort().map((k) => JSON.stringify(k) + ':' + stable(v[k])).join(',') + '}';
  return JSON.stringify(v ?? null);
}
const CMP = ['sample_kind', 'sample_code', 'sample_label', 'sample_rows', 'result', 'result_label', 'ctr', 'note', 'spec', 'effect', 'judged_by', 'judged_at', 'source'];
function sameContent(row, v) {
  for (const k of CMP) {
    let a = row[k], b = v[k];
    if (k === 'judged_at') { a = a ? new Date(a).toISOString() : null; b = b || null; }
    if (stable(a) !== stable(b)) return false;
  }
  return true;
}

let ready = false; let probeAt = 0;
export async function sampleResultsReady() {
  if (ready) return true;
  if (Date.now() - probeAt < 30000) return false;
  probeAt = Date.now();
  try { ready = !!(await query(`SELECT to_regclass('public.pf_sample_result') AS t`)).rows[0].t; } catch (_) { ready = false; }
  return ready;
}
export function setSampleResultsReady(v) { ready = !!v; probeAt = Date.now(); }

/** 받기(덮어쓰기 · 이력). → {status:201|200, item, changed} */
export async function receiveSampleResult(values, { receivedBy = null } = {}) {
  const v = values;
  return withTx(async (c) => {
    const q = c.query.bind(c);
    await q(`SELECT pg_advisory_xact_lock(hashtext('pf_sres:' || $1))`, [v.ref]);
    const cur = (await q(`SELECT * FROM pf_sample_result WHERE ref=$1 FOR UPDATE`, [v.ref])).rows[0];
    const args = [v.ref, v.sample_kind, v.sample_code, v.sample_label, v.sample_norm, JSON.stringify(v.sample_rows), v.result, v.result_label,
      v.ctr, v.note, v.spec == null ? null : JSON.stringify(v.spec), v.effect == null ? null : JSON.stringify(v.effect),
      v.judged_by, v.judged_at, v.source, receivedBy];
    if (!cur) {
      const row = (await q(
        `INSERT INTO pf_sample_result (ref, sample_kind, sample_code, sample_label, sample_norm, sample_rows, result, result_label, ctr, note,
                                       spec, effect, judged_by, judged_at, source, received_by)
         VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7,$8,$9,$10,$11::jsonb,$12::jsonb,$13,$14::timestamptz,$15,$16) RETURNING id`, args)).rows[0];
      return { status: 201, changed: true, id: Number(row.id) };
    }
    if (sameContent(cur, v)) return { status: 200, changed: false, id: Number(cur.id) };
    await q(`INSERT INTO pf_sample_result_hist (ref, body) VALUES ($1, $2::jsonb)`, [v.ref, JSON.stringify(cur)]);
    await q(
      `UPDATE pf_sample_result SET sample_kind=$2, sample_code=$3, sample_label=$4, sample_norm=$5, sample_rows=$6::jsonb, result=$7, result_label=$8,
              ctr=$9, note=$10, spec=$11::jsonb, effect=$12::jsonb, judged_by=$13, judged_at=$14::timestamptz, source=$15, received_by=$16,
              revisions=revisions+1, updated_at=now()
        WHERE ref=$1`, args);
    return { status: 200, changed: true, id: Number(cur.id) };
  });
}

// ── 읽기(ERP 화면 · 플랫폼 응답) ──
const SELECT = `
  SELECT r.id, r.ref, r.sample_kind, r.sample_code, r.sample_label, r.sample_rows, r.result, r.result_label, r.ctr, r.note,
         r.spec, r.effect, r.judged_by, r.judged_at, r.source, r.received_by, r.revisions, r.created_at, r.updated_at,
         (SELECT p.id FROM products p WHERE r.ctr <> '' AND upper(btrim(p.code)) = upper(r.ctr) AND p.deleted_at IS NULL LIMIT 1) AS product_id,
         (SELECT COUNT(*)::int FROM pf_sample_result_hist h WHERE h.ref = r.ref) AS hist_n
    FROM pf_sample_result r`;
export function rowOut(r) {
  if (!r) return null;
  return {
    id: Number(r.id), ref: r.ref,
    sample: { kind: r.sample_kind, code: r.sample_code, label: r.sample_label, rows: Array.isArray(r.sample_rows) ? r.sample_rows : [] },
    result: r.result, result_label: r.result_label || (RESULTS[r.result] && RESULTS[r.result].label) || r.result,
    ctr: r.ctr || '', product_id: r.product_id == null ? null : Number(r.product_id),
    note: r.note || '', spec: r.spec || null, effect: r.effect || null,
    by: r.judged_by || null, at: r.judged_at || null, source: r.source || null, received_by: r.received_by || null,
    revisions: Number(r.revisions || 1), history: Number(r.hist_n || 0), created_at: r.created_at, updated_at: r.updated_at,
  };
}
export async function getById(id, exec = query) { return rowOut((await exec(`${SELECT} WHERE r.id=$1`, [id])).rows[0]); }

/** 목록 — 판정 종류 · 기간(판정일, 멕시코 날짜) · 판정자 · 검색(SYD · OE · CTR · 메모) */
export async function listSampleResults(f = {}, exec = query) {
  const where = ['TRUE'], a = [];
  const results = String(f.result || '').split(',').map(canonResult).filter(Boolean);
  if (results.length) { a.push(results); where.push(`r.result = ANY($${a.length}::text[])`); }
  const ymd = (s) => (/^\d{4}-\d{2}-\d{2}$/.test(String(s || '')) ? String(s) : null);
  const from = ymd(f.from), to = ymd(f.to);
  if (from) { a.push(from); where.push(`(COALESCE(r.judged_at, r.created_at) AT TIME ZONE 'America/Mexico_City')::date >= $${a.length}::date`); }
  if (to) { a.push(to); where.push(`(COALESCE(r.judged_at, r.created_at) AT TIME ZONE 'America/Mexico_City')::date <= $${a.length}::date`); }
  const by = String(f.by || '').trim();
  if (by) { a.push(by); where.push(`r.judged_by = $${a.length}`); }
  const qn = normSample(f.q);
  const qt = String(f.q || '').trim();
  if (qt) {
    a.push('%' + qn + '%'); const i = a.length;
    a.push('%' + qt.toLowerCase() + '%'); const j = a.length;
    where.push(`(($${i} <> '%%') AND (r.sample_norm LIKE $${i} OR regexp_replace(upper(r.ctr),'[^A-Z0-9]','','g') LIKE $${i}
               OR regexp_replace(upper(COALESCE(r.spec->>'oe','') || ' ' || COALESCE(r.spec->>'syd','')),'[^A-Z0-9]','','g') LIKE $${i})
               OR lower(r.note) LIKE $${j} OR lower(r.sample_rows::text) LIKE $${j})`);
  }
  const limit = Math.min(2000, Math.max(1, parseInt(f.limit, 10) || 500));
  const rows = (await exec(`${SELECT} WHERE ${where.join(' AND ')} ORDER BY COALESCE(r.judged_at, r.created_at) DESC, r.id DESC LIMIT ${limit}`, a)).rows;
  const counts = (await exec(`SELECT result, COUNT(*)::int AS n FROM pf_sample_result GROUP BY result`)).rows;
  const judges = (await exec(`SELECT DISTINCT judged_by FROM pf_sample_result WHERE judged_by IS NOT NULL ORDER BY judged_by`)).rows.map((x) => x.judged_by);
  const c = {}; for (const k of Object.keys(RESULTS)) c[k] = 0; for (const x of counts) c[x.result] = Number(x.n);
  return { items: rows.map(rowOut), counts: c, judges };
}

/** 같은 샘플의 판정 이력(최근 순) — 지금 값 + 이전 값들 */
export async function historyOf(id, exec = query) {
  const cur = (await exec(`${SELECT} WHERE r.id=$1`, [id])).rows[0];
  if (!cur) return null;
  const hist = (await exec(`SELECT id, body, at FROM pf_sample_result_hist WHERE ref=$1 ORDER BY id DESC`, [cur.ref])).rows;
  return {
    current: rowOut(cur),
    history: hist.map((h) => ({ replaced_at: h.at, ...rowOut({ ...h.body, product_id: null, hist_n: 0 }) })),
  };
}

/** 제품 상세 「샘플 판정」 — 이 CTR 로 판정된 샘플 + 이 제품이 샘플 신규 생성이면 그 출처 */
export async function forProduct(productId, exec = query) {
  const p = (await exec(`SELECT id, code FROM products WHERE id=$1`, [productId])).rows[0];
  if (!p) return null;
  const items = (await exec(`${SELECT} WHERE upper(r.ctr) = upper(btrim($1)) ORDER BY COALESCE(r.judged_at, r.created_at) DESC`, [p.code])).rows.map(rowOut);
  let created = null;
  try {
    const cr = (await exec(
      `SELECT source, sample, COALESCE(created_by_name, pf_user_name) AS by_name, created_at
         FROM pf_catalog_creates WHERE product_id=$1 ORDER BY created_at LIMIT 1`, [productId])).rows[0];
    if (cr) created = { source: cr.source, sample: cr.sample || null, by: cr.by_name || null, at: cr.created_at };
  } catch (_) { /* 0326 전 */ }
  return { code: p.code, items, created };
}

/** 개발요청 배지 — 샘플 코드(norm) → 최신 판정. 같은 코드가 여러 샘플이면 판정일 최신. */
export async function badgeIndex(exec = query) {
  const rows = (await exec(
    `SELECT DISTINCT ON (sample_norm) sample_norm, sample_kind, sample_label, result, ctr, id
       FROM pf_sample_result WHERE sample_norm <> ''
      ORDER BY sample_norm, COALESCE(judged_at, created_at) DESC, id DESC`)).rows;
  const out = {};
  for (const r of rows) out[r.sample_norm] = { id: Number(r.id), kind: r.sample_kind, label: r.sample_label, result: r.result, ctr: r.ctr || '' };
  return out;
}
