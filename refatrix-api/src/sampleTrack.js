// =====================================================================
// Refatrix ERP · sampleTrack.js — 창고 📦 샘플 진행 → REFATRIX Platform (2026-12-11 · 0383)
//
//   플랫폼 v27(refatrix_sample_track_erp.sql)의 두 RPC 를 부른다.
//     app_ext_trk_list(p_key, p_from, p_to)  → 받을 샘플 목록(기본 ②~④)
//     app_ext_trk_recv(p_key, p_items)       → 입고 · 포장 · 발송 기록(줄마다 결과)
//
//   한 기록 = 플랫폼 줄 1개. ref = 'ERP-WS-<id>' — 플랫폼은 ref 기준 멱등이라 다시 보내도 한 번만 반영된다.
//   창고 작업은 절대 막지 않는다: 먼저 ERP 에 저장하고, 보내지 못하면 pending 으로 두고 재시도 큐가 다시 보낸다.
//     · 통신 오류 · 5xx · 키 거부(CLAVE_INVALIDA) · 함수 없음 → pending (1→2→4→…→60분 간격 재시도)
//     · 플랫폼이 그 줄을 거부(줄 error) · 413 → error (사람이 고쳐서 [다시 보내기])
//
//   비밀키: REFATRIX_SAMPLE_TRK_KEY (Railway 변수 또는 ERP 관리 › 외부 서비스 키). 없으면 저장만 하고 보내지 않는다.
//   플랫폼 주소 · 공개키는 devReqPush.js 와 같은 값(PLATFORM_SUPA_URL · PLATFORM_SUPA_KEY)을 쓴다.
//
//   사진 (2026-12-14 · 플랫폼 요청서 [REFATRIX-WH-PHOTO] 반영 · 0384)
//     · 각 줄의 photos = [{ name, mime, data }] — data = 접두어 없는 base64 본문. ERP DB(wh_sample_photos)에서 읽어 싣는다
//     · 한 번 호출에 3장까지. 더 많으면 같은 ref · 같은 코드로 나눠 보낸다(플랫폼은 두 번째부터 사진만 더한다)
//     · 1장 base64 6MB 초과는 싣지 않고 ERP 쪽 skipped 로 남긴다(화면에서 1600px로 줄여 저장하므로 보통 없음)
//     · 응답 photos_in · photos_added · photos_skipped 를 합쳐 기록에 남기고 창고 화면에 「사진 n장 전송」으로 보인다
//     · 로그에는 장수 · 크기만 남긴다(base64 본문 금지)
//     SAMPLE_TRK_PHOTO_FMT = obj(기본 · {name,mime,data}) | b64(문자열) | dataurl(data:image/…;base64,… 문자열)
//     ※ v1(2026-12-11)의 obj 는 {mime, b64} 모양이라 플랫폼이 data 칸을 찾지 못해 사진 0장으로 보였다 → 이번에 고침
// =====================================================================
import { query } from './db.js';

const PF_URL = () => (process.env.PLATFORM_SUPA_URL || 'https://hvwteeecvukddmurzlfm.supabase.co').replace(/\/$/, '');
const PF_ANON = () => process.env.PLATFORM_SUPA_KEY || 'sb_publishable_-hlx1MHlTNEwyif6nePYHA_ue_r8mV0';
const KEY = () => String(process.env.REFATRIX_SAMPLE_TRK_KEY || '').trim();
const PHOTO_FMT = () => { const f = String(process.env.SAMPLE_TRK_PHOTO_FMT || 'obj').trim().toLowerCase(); return ['obj', 'b64', 'dataurl'].includes(f) ? f : 'obj'; };
export const PHOTOS_PER_CALL = 3;
export const MAX_PHOTO_B64 = 6 * 1024 * 1024;           // 플랫폼 1장 상한(base64 기준)
export const sampleTrkEnabled = () => !!KEY() && process.env.SAMPLE_TRK_ENABLED !== '0';

export const EVENTS = ['received', 'packed', 'shipped'];
export const EVENT_STAGE = { received: 3, packed: 4, shipped: 5 };
export const KINDS = ['oe', 'syd', 'code'];
export const MAX_PHOTOS = 3;
export const MAX_PHOTO_CHARS = 8 * 1024 * 1024;        // data URL 1장 ≈ 6MB 원본
const RPC_TIMEOUT_MS = 30000;

export const refOf = (id) => 'ERP-WS-' + Number(id);
export const idOfRef = (ref) => { const m = /^ERP-WS-(\d+)$/.exec(String(ref || '')); return m ? Number(m[1]) : null; };

// ── 입력 검사 · 정규화(순수) ──
function cleanText(v, max) { const s = String(v == null ? '' : v).replace(/[\r\n\t]+/g, ' ').replace(/\s{2,}/g, ' ').trim(); return s ? s.slice(0, max) : null; }
export function normCodeInput(kind, raw) {
  // 스캐너 자판 문제로 하이픈이 ' 등으로 들어오는 경우(normScan 과 같은 규칙) · 공백 제거 · 대문자
  const s = String(raw == null ? '' : raw).trim().toUpperCase().replace(/[‘’´`']/g, '-').replace(/\s+/g, '');
  if (!s || s.length < 3 || s.length > 40 || !/^[A-Z0-9][A-Z0-9.\-/]*$/.test(s)) return null;
  return s;
}
function ymdOk(s) { return /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s + 'T00:00:00Z')); }

/** 본문 → {values} | {error, field}. today = 'YYYY-MM-DD'(멕시코) — 날짜 비면 오늘. */
export function parseRecord(b, today) {
  if (!b || typeof b !== 'object' || Array.isArray(b)) return { error: 'bad_body' };
  const kind = String(b.code_kind || '').trim().toLowerCase();
  if (!KINDS.includes(kind)) return { error: 'bad_code_kind', field: 'code_kind' };
  const code = normCodeInput(kind, b.code);
  if (!code) return { error: 'bad_code', field: 'code' };
  const event = String(b.event || '').trim().toLowerCase();
  if (!EVENTS.includes(event)) return { error: 'bad_event', field: 'event' };
  const date = String(b.date || '').trim() || today;
  if (!ymdOk(date)) return { error: 'bad_date', field: 'date' };
  if (today && date > today) return { error: 'future_date', field: 'date' };
  let weight = null;
  if (b.weight_kg !== undefined && b.weight_kg !== null && String(b.weight_kg).trim() !== '') {
    weight = Number(String(b.weight_kg).replace(',', '.'));
    if (!Number.isFinite(weight) || weight <= 0 || weight > 500) return { error: 'bad_weight', field: 'weight_kg' };
    weight = Math.round(weight * 1000) / 1000;
  }
  let qty = null;
  if (b.qty !== undefined && b.qty !== null && String(b.qty).trim() !== '') {
    qty = Number(b.qty);
    if (!Number.isInteger(qty) || qty <= 0 || qty > 100000) return { error: 'bad_qty', field: 'qty' };
  }
  const carrier = cleanText(b.carrier, 60);
  const tracking = b.tracking == null ? null : (String(b.tracking).replace(/\s+/g, '').toUpperCase().slice(0, 60) || null);
  if (event === 'shipped' && !tracking) return { error: 'tracking_required', field: 'tracking' };
  const photos = Array.isArray(b.photos) ? b.photos.filter((p) => typeof p === 'string' && p) : [];
  if (photos.length > MAX_PHOTOS) return { error: 'too_many_photos', field: 'photos' };
  for (const p of photos) {
    if (!/^data:image\/(jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=]{32,}$/i.test(p)) return { error: 'bad_photo', field: 'photos' };
    if (p.length > MAX_PHOTO_CHARS) return { error: 'photo_too_big', field: 'photos' };
  }
  return { values: { code_kind: kind, code, event, event_date: date, weight_kg: weight, qty, carrier, tracking,
    note: cleanText(b.note, 500) }, photos };
}

/** ERP 기록 + 사진 → 플랫폼 줄(app_ext_trk_recv p_items 의 한 칸). 형식을 바꿀 곳은 여기 한 곳. */
export function buildItem(rec, photos = [], fmt = PHOTO_FMT()) {
  const it = { ref: refOf(rec.id), event: rec.event };
  it[rec.code_kind] = rec.code;
  const d = typeof rec.event_date === 'string' ? rec.event_date.slice(0, 10) : rec.event_date;
  if (d) { it.date = d; it.at = d; }
  if (rec.weight_kg != null) it.weight_kg = Number(rec.weight_kg);
  if (rec.qty != null) it.qty = Number(rec.qty);
  if (rec.carrier) it.carrier = rec.carrier;
  if (rec.tracking) it.tracking = rec.tracking;
  if (rec.note) it.note = rec.note;
  if (rec.by_name) it.by = rec.by_name;
  const ph = (photos || []).map((p, i) => (typeof p === 'string' ? { image_data: p, seq: i + 1 } : p)).filter((p) => p && p.image_data);
  if (ph.length) {
    const stem = String(rec.code || 'foto').replace(/[^A-Za-z0-9]+/g, '').toUpperCase() || 'FOTO';
    it.photos = ph.map((p, i) => {
      const u = String(p.image_data);
      const m = /^data:(image\/[a-z0-9.+-]+);base64,(.*)$/is.exec(u);
      const mime = m ? m[1].toLowerCase() : 'image/jpeg', b64 = (m ? m[2] : u).replace(/\s+/g, '');
      if (fmt === 'dataurl') return 'data:' + mime + ';base64,' + b64;
      if (fmt === 'b64') return b64;
      const ext = mime === 'image/png' ? 'png' : mime === 'image/webp' ? 'webp' : 'jpg';
      return { name: `${stem}_${Number(p.seq) || i + 1}.${ext}`, mime, data: b64 };
    });
  }
  return it;
}

// ── 플랫폼 호출 ──
export async function callRpc(fn, args, { timeoutMs = RPC_TIMEOUT_MS, fetchImpl = fetch } = {}) {
  const ctrl = new AbortController(); const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await fetchImpl(PF_URL() + '/rest/v1/rpc/' + fn, {
      method: 'POST', signal: ctrl.signal,
      headers: { 'Content-Type': 'application/json', apikey: PF_ANON(), Authorization: 'Bearer ' + PF_ANON() },
      body: JSON.stringify(args),
    });
    const txt = await r.text().catch(() => '');
    let body = null; try { body = txt ? JSON.parse(txt) : null; } catch (_) { body = txt.slice(0, 500); }
    return { ok: r.ok, status: r.status, body };
  } catch (e) {
    const aborted = e && e.name === 'AbortError';
    return { ok: false, status: 0, error: aborted ? 'timeout' : 'network', detail: aborted ? null : String((e && e.message) || e).slice(0, 200) };
  } finally { clearTimeout(t); }
}

function errText(x) {
  if (x == null) return '';
  if (typeof x === 'string') return x;
  return String(x.error || x.message || x.code || x.hint || x.details || JSON.stringify(x)).slice(0, 300);
}
export const isKeyError = (s) => /CLAVE_INVALIDA|KEY_INVALID|clave.*inv[aá]lida/i.test(String(s || ''));

function linesOf(body) {
  if (Array.isArray(body)) return body;
  if (body && typeof body === 'object') for (const k of ['results', 'items', 'lines', 'rows', 'result']) if (Array.isArray(body[k])) return body[k];
  return null;
}
export function parseStage(v) {
  if (v == null || v === '') return null;
  if (typeof v === 'number') return v >= 1 && v <= 9 ? Math.trunc(v) : null;
  const s = String(v);
  const c = s.codePointAt(0);
  if (c >= 0x2460 && c <= 0x2468) return c - 0x245f;            // ① ~ ⑨
  const m = /\d/.exec(s); return m ? Number(m[0]) : null;
}

/** RPC 응답 → {status:'sent'|'pending'|'error', error, line} — 순수 함수 */
export function interpretRecv(res, ref) {
  if (!res) return { status: 'pending', error: 'no_response' };
  if (res.error) return { status: 'pending', error: res.error === 'timeout' ? '플랫폼 응답 없음(30초)' : '플랫폼 연결 실패' + (res.detail ? ' — ' + res.detail : '') };
  const body = res.body;
  const bodyErr = errText(body && typeof body === 'object' && !Array.isArray(body) ? (body.error || body.message) : (typeof body === 'string' ? body : null));
  if (!res.ok) {
    if (isKeyError(bodyErr)) return { status: 'pending', error: '연동 키 거부(CLAVE_INVALIDA) — 관리 › 외부 서비스 키 확인', key_error: true };
    if (res.status === 413) return { status: 'error', error: '사진이 너무 큽니다(413) — 사진을 줄여 다시 보내세요' };
    return { status: 'pending', error: `플랫폼 오류 ${res.status}` + (bodyErr ? ' — ' + bodyErr : '') };
  }
  if (body && typeof body === 'object' && !Array.isArray(body) && body.ok === false) {
    if (isKeyError(bodyErr)) return { status: 'pending', error: '연동 키 거부(CLAVE_INVALIDA) — 관리 › 외부 서비스 키 확인', key_error: true };
    if (!linesOf(body)) return { status: 'error', error: bodyErr || '플랫폼이 거부했습니다' };
  }
  const lines = linesOf(body);
  if (!lines) return { status: 'sent', line: null };
  const line = lines.find((l) => l && String(l.ref || '') === ref) || (lines.length === 1 ? lines[0] : null);
  if (!line) return { status: 'pending', error: '플랫폼 응답에 이 기록(' + ref + ')이 없습니다' };
  if (line.error || line.ok === false) return { status: 'error', error: errText(line.error) || '플랫폼이 이 줄을 거부했습니다', line };
  return { status: 'sent', line };
}

// 재시도 간격(분): 1 2 4 8 16 32 60 60 …
export const backoffMin = (attempts) => Math.min(60, 2 ** Math.max(0, Number(attempts || 1) - 1));

export const b64Len = (u) => { const s = String(u || ''); const k = s.indexOf(','); return s.startsWith('data:') && k > 0 ? s.length - k - 1 : s.length; };
/** 사진 n장 → 3장씩 묶음. 사진이 없으면 빈 묶음 1개(사진 없이 한 번 호출). */
export function chunkPhotos(arr, n = PHOTOS_PER_CALL) {
  const a = Array.isArray(arr) ? arr : [];
  if (!a.length) return [[]];
  const out = []; for (let i = 0; i < a.length; i += n) out.push(a.slice(i, i + n)); return out;
}

const INFLIGHT = new Set();
const LOG = [];
function note(e) { LOG.unshift({ at: new Date().toISOString(), ...e }); LOG.length = Math.min(LOG.length, 30); }

async function loadRecord(id, exec) {
  const rec = (await exec(
    `SELECT id, code_kind, code, event, to_char(event_date,'YYYY-MM-DD') AS event_date, weight_kg, qty, carrier, tracking,
            note, by_name, push_status, push_attempts, deleted_at
       FROM wh_sample_records WHERE id=$1`, [id])).rows[0];
  if (!rec) return null;
  const photos = (await exec(`SELECT id, seq, image_data FROM wh_sample_photos WHERE record_id=$1 ORDER BY seq, id`, [id])).rows;
  return { rec, photos };
}

/** 기록 1건 전송. → {status, error, line} — 예외를 던지지 않는다. */
export async function pushRecord(id, { exec = query, fetchImpl } = {}) {
  id = Number(id);
  if (!sampleTrkEnabled()) return { status: 'pending', error: 'no_key', skipped: true };
  if (INFLIGHT.has(id)) return { status: 'pending', error: 'in_flight', skipped: true };
  INFLIGHT.add(id);
  try {
    const got = await loadRecord(id, exec);
    if (!got || got.rec.deleted_at) return { status: 'error', error: 'not_found', skipped: true };
    if (got.rec.push_status === 'sent') return { status: 'sent', skipped: true };
    const ref = refOf(id);
    // 사진 묶음 — 6MB 넘는 사진은 싣지 않고(ERP skipped) 나머지를 3장씩
    const local = got.photos.map((p, i) => ({ ...p, seq: Number(p.seq) || i + 1 }));
    const tooBig = local.filter((p) => b64Len(p.image_data) > MAX_PHOTO_B64);
    const okPh = local.filter((p) => b64Len(p.image_data) <= MAX_PHOTO_B64);
    const groups = chunkPhotos(okPh, PHOTOS_PER_CALL);
    const agg = { photos_sent: 0, photos_in: 0, photos_added: 0, photos_skipped: tooBig.map((p) => ({ name: 'foto_' + p.seq, reason: 'erp_too_big_6mb' })) };
    let out = null, lastRes = null, lines = [];
    for (let g = 0; g < groups.length; g += 1) {
      const item = buildItem(got.rec, groups[g]);
      const res = await callRpc('app_ext_trk_recv', { p_key: KEY(), p_items: [item] }, { fetchImpl });
      lastRes = res;
      const o = interpretRecv(res, ref);
      note({ ref, part: groups.length > 1 ? `${g + 1}/${groups.length}` : null, status: o.status, http: res.status ?? null,
        photos: groups[g].length, kb: Math.round(groups[g].reduce((n, p) => n + b64Len(p.image_data), 0) / 1024),
        photos_in: o.line && o.line.photos_in != null ? Number(o.line.photos_in) : null,
        photos_added: o.line && o.line.photos_added != null ? Number(o.line.photos_added) : null, error: o.error || null });
      out = o;
      if (o.status !== 'sent') break;                       // 나머지 묶음은 다음 시도에 처음부터(플랫폼이 같은 사진을 걸러 준다)
      agg.photos_sent += groups[g].length;
      if (o.line) {
        lines.push(o.line);
        agg.photos_in += Number(o.line.photos_in || 0);
        agg.photos_added += Number(o.line.photos_added || 0);
        if (Array.isArray(o.line.photos_skipped)) agg.photos_skipped.push(...o.line.photos_skipped.slice(0, 20));
      }
    }
    const attempts = Number(got.rec.push_attempts || 0) + 1;
    const line = lines.length ? { ...lines[lines.length - 1], ...agg, parts: groups.length, created: lines.some((l) => l && l.created) || undefined } : (out && out.line) || null;
    const sent = out.status === 'sent';
    await exec(
      `UPDATE wh_sample_records
          SET push_status=$2, push_attempts=$3, last_error=$4,
              result=COALESCE($5::jsonb, result),
              pushed_at=CASE WHEN $2='sent' THEN now() ELSE pushed_at END,
              next_try_at=now() + make_interval(mins => $6::int),
              photos_sent=CASE WHEN $2='sent' THEN $7::int ELSE photos_sent END,
              photos_in=CASE WHEN $2='sent' THEN $8::int ELSE photos_in END,
              photos_added=CASE WHEN $2='sent' THEN COALESCE(photos_added,0) + $9::int ELSE photos_added END,
              photos_skipped=CASE WHEN $2='sent' THEN $10::jsonb ELSE photos_skipped END
        WHERE id=$1 AND push_status<>'sent'`,
      [id, out.status, attempts, sent ? null : (out.error || null),
        line ? JSON.stringify(line) : null, backoffMin(attempts),
        agg.photos_sent, agg.photos_in, agg.photos_added, JSON.stringify(agg.photos_skipped)]);
    void lastRes;
    out = { ...out, line, photos: local.length, photos_sent: agg.photos_sent, photos_in: agg.photos_in, photos_added: agg.photos_added, photos_skipped: agg.photos_skipped };
    return out;
  } catch (e) {
    note({ ref: refOf(id), status: 'pending', error: 'exception: ' + String((e && e.message) || e).slice(0, 200) });
    return { status: 'pending', error: 'exception' };
  } finally { INFLIGHT.delete(id); }
}

/** 재시도 큐 1회 — 보낼 차례가 된 pending 을 오래된 순으로. */
export async function runQueue({ exec = query, limit = 10, fetchImpl } = {}) {
  if (!sampleTrkEnabled()) return { ran: 0, skipped: 'no_key' };
  const ids = (await exec(
    `SELECT id FROM wh_sample_records
      WHERE deleted_at IS NULL AND push_status='pending' AND next_try_at <= now()
      ORDER BY id LIMIT $1`, [limit])).rows.map((r) => Number(r.id));
  const out = { ran: 0, sent: 0, pending: 0, error: 0 };
  for (const id of ids) {
    const r = await pushRecord(id, { exec, fetchImpl });
    if (r.skipped) continue;
    out.ran += 1; out[r.status] = (out[r.status] || 0) + 1;
    if (r.key_error) break;                         // 키가 틀렸으면 나머지도 같다 — 다음 회차에
  }
  return out;
}

/** 키를 새로 넣었을 때 — 대기 중인 기록을 곧바로 보낼 수 있게 시각을 당긴다. */
export async function wakeQueue(exec = query) {
  try { await exec(`UPDATE wh_sample_records SET next_try_at=now() WHERE push_status='pending' AND deleted_at IS NULL`); } catch (_) {}
  setTimeout(() => { runQueue().catch(() => {}); }, 500);
  return true;
}

let WORKER = null;
export function startSampleTrackWorker(app, { everyMs = 3 * 60 * 1000 } = {}) {
  if (WORKER || process.env.NODE_ENV === 'test') return;
  const tick = async () => {
    try { await runQueue(); } catch (e) {
      if (!/wh_sample_records/.test(String(e && e.message))) app && app.log && app.log.warn({ err: String(e && e.message) }, '[sample-trk] queue');
    }
  };
  setTimeout(tick, 40000);
  WORKER = setInterval(tick, everyMs);
  if (WORKER.unref) WORKER.unref();
}

// ── 받을 샘플 목록(플랫폼) ──
const first = (...xs) => { for (const x of xs) if (x !== undefined && x !== null && String(x).trim() !== '') return x; return null; };
export function normalizeListItem(x) {
  if (!x || typeof x !== 'object') return null;
  const photos = first(x.photos_n, x.photo_count, x.photos_count, Array.isArray(x.photos) ? x.photos.length : null);
  const it = {
    id: first(x.id, x.sample_id, x.trk_id),
    oe: first(x.oe, x.oe_code, x.oe_no),
    syd: first(x.syd, x.syd_code, x.scode),
    code: first(x.code, x.ctr, x.ctr_code),
    stage: parseStage(first(x.stage, x.step, x.stage_no, x.status)),
    stage_label: first(x.stage_label, x.stage_name, x.status_label),
    title: first(x.name, x.title, x.part, x.part_name, x.desc, x.description, x.category, x.item),
    app: first(x.app, x.vehicle, x.vehicles, x.application),
    qty: first(x.qty, x.plan_qty, x.quantity),
    weight_kg: first(x.weight_kg, x.weight),
    carrier: first(x.carrier),
    tracking: first(x.tracking, x.tracking_no),
    photos: photos == null ? null : Number(photos),
    erp: !!(x.from_erp || x.erp || String(x.src || x.source || '').toLowerCase() === 'erp'),
    updated_at: first(x.updated_at, x.last_at, x.at, x.received_at, x.created_at),
    note: first(x.note, x.memo),
  };
  for (const k of ['oe', 'syd', 'code', 'title', 'app', 'stage_label', 'carrier', 'tracking', 'note']) if (it[k] != null) it[k] = String(it[k]).slice(0, 200);
  if (it.qty != null && !Number.isFinite(Number(it.qty))) it.qty = null; else if (it.qty != null) it.qty = Number(it.qty);
  if (it.weight_kg != null && !Number.isFinite(Number(it.weight_kg))) it.weight_kg = null; else if (it.weight_kg != null) it.weight_kg = Number(it.weight_kg);
  if (!it.oe && !it.syd && !it.code) return null;
  return it;
}

const LIST_CACHE = { key: null, at: 0, data: null };
export function _resetSampleTrack() { LIST_CACHE.key = null; LIST_CACHE.at = 0; LIST_CACHE.data = null; LOG.length = 0; INFLIGHT.clear(); }

/** → {ok, items, error} — 20초 캐시(창고 화면 여러 대가 폴링해도 플랫폼 호출은 한 번). */
export async function fetchPlatformList({ from = null, to = null, force = false, fetchImpl } = {}) {
  if (!sampleTrkEnabled()) return { ok: false, error: 'no_key', items: [] };
  const ck = (from || '') + '|' + (to || '');
  if (!force && LIST_CACHE.key === ck && Date.now() - LIST_CACHE.at < 20000) return LIST_CACHE.data;
  const res = await callRpc('app_ext_trk_list', { p_key: KEY(), p_from: from, p_to: to }, { timeoutMs: 15000, fetchImpl });
  let out;
  if (res.error) out = { ok: false, error: res.error, items: [] };
  else {
    const be = errText(res.body && typeof res.body === 'object' && !Array.isArray(res.body) ? (res.body.error || (res.ok ? null : res.body.message)) : (res.ok ? null : res.body));
    if (!res.ok || (res.body && res.body.ok === false)) out = { ok: false, error: isKeyError(be) ? 'key_invalid' : ('http_' + res.status), detail: be || null, items: [] };
    else {
      const arr = linesOf(res.body) || [];
      const items = arr.map(normalizeListItem).filter(Boolean)
        .sort((a, b) => (Number(a.stage) || 9) - (Number(b.stage) || 9) || String(a.oe || a.syd || a.code).localeCompare(String(b.oe || b.syd || b.code)));
      out = { ok: true, items };
    }
  }
  note({ list: true, ok: out.ok, n: out.items.length, error: out.error || null });
  LIST_CACHE.key = ck; LIST_CACHE.at = Date.now(); LIST_CACHE.data = out;
  return out;
}

export function sampleTrackState() { return { enabled: sampleTrkEnabled(), photo_fmt: PHOTO_FMT(), log: LOG.slice() }; }
