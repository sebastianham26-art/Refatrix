// =====================================================================
// sampleTrackRoutes.js — 2026-12-11 · 창고 📦 샘플 진행 → REFATRIX Platform (0383)
//   화면: refatrix-warehouse.html 「📦 샘플 진행 (플랫폼)」 · 권한: 창고 화면(warehouse) — 디렉터는 항상 통과
//
//   GET  /api/warehouse/samples                     받을 샘플 목록(플랫폼 app_ext_trk_list 그대로 · 20초 캐시)
//   GET  /api/warehouse/samples/records             ERP 가 보낸 기록(사진 개수만) ?days=30&status=pending|sent|error&code=
//   GET  /api/warehouse/samples/photo/:pid          사진 1장(data URL)
//   POST /api/warehouse/samples/records             기록 저장 → 곧바로 전송(실패해도 저장은 남고 재시도 큐가 보낸다)
//   POST /api/warehouse/samples/records/:id/resend  다시 보내기(오류 건은 코드 · 코드종류를 고쳐서 보낼 수 있다)
//   POST /api/warehouse/samples/records/:id/remove  보내기 전(pending · error) 기록 삭제
//   GET  /api/warehouse/samples/state               연동 상태 · 대기 · 오류 수 · 최근 호출
// =====================================================================
import { query } from '../db.js';
import { authGuard, requirePage, requirePageEdit } from '../middleware/authGuard.js';
import { mxTodayStr } from '../workingHours.js';
import {
  parseRecord, pushRecord, fetchPlatformList, sampleTrackState, sampleTrkEnabled, normCodeInput, KINDS, refOf,
} from '../sampleTrack.js';

const NOTE = {
  bad_body: '입력이 비었습니다.',
  bad_code_kind: '코드 종류(OE · SYD · CTR)를 고르세요.',
  bad_code: '코드를 확인하세요 — 영문 · 숫자 · 하이픈 3~40자.',
  bad_event: '입고 · 포장 · 발송 중 하나를 고르세요.',
  bad_date: '날짜 형식이 틀렸습니다.',
  future_date: '오늘 이후 날짜는 넣을 수 없습니다.',
  bad_weight: '무게는 0보다 크고 500kg 이하로 넣으세요.',
  bad_qty: '수량은 1 이상의 정수로 넣으세요.',
  tracking_required: '발송은 운송장 번호가 필요합니다.',
  too_many_photos: '사진은 한 번에 3장까지입니다.',
  bad_photo: '사진 형식을 읽을 수 없습니다(JPEG · PNG · WEBP).',
  photo_too_big: '사진이 너무 큽니다 — 다시 찍어 주세요.',
  migration_required: '0383 · 0384 마이그레이션이 필요합니다 — Railway 콘솔에서 npm run migrate.',
};
const isMissingTable = (e) => e && (e.code === '42P01'
  || (e.code === '42703' && /photos_(sent|in|added|skipped)|photo_resend_at/.test(String(e.message || '')))   // 0384 전
  || (/wh_sample_(records|photos)/.test(String(e.message || '')) && /does not exist/.test(String(e.message || ''))));
const toNum = (v) => (v == null ? null : Number(v));

function rowOut(r) {
  return {
    id: Number(r.id), ref: refOf(r.id), code_kind: r.code_kind, code: r.code, event: r.event, event_date: r.event_date,
    weight_kg: toNum(r.weight_kg), qty: toNum(r.qty), carrier: r.carrier, tracking: r.tracking, note: r.note,
    by_name: r.by_name, created_at: r.created_at, push_status: r.push_status, push_attempts: Number(r.push_attempts || 0),
    next_try_at: r.next_try_at, pushed_at: r.pushed_at, last_error: r.last_error, result: r.result || null,
    photo_ids: (r.photo_ids || []).map(Number),
    photos_sent: toNum(r.photos_sent), photos_in: toNum(r.photos_in), photos_added: toNum(r.photos_added),
    photos_skipped: Array.isArray(r.photos_skipped) ? r.photos_skipped : [],
  };
}
const SELECT = `
  SELECT r.id, r.code_kind, r.code, r.event, to_char(r.event_date,'YYYY-MM-DD') AS event_date, r.weight_kg, r.qty,
         r.carrier, r.tracking, r.note, r.by_name, r.created_at, r.push_status, r.push_attempts, r.next_try_at,
         r.pushed_at, r.last_error, r.result, r.photos_sent, r.photos_in, r.photos_added, r.photos_skipped,
         COALESCE((SELECT array_agg(p.id ORDER BY p.seq, p.id) FROM wh_sample_photos p WHERE p.record_id=r.id), '{}') AS photo_ids
    FROM wh_sample_records r`;

const pushOut = (p) => ({ status: p.status, error: p.error || null, skipped: !!p.skipped,
  photos: p.photos ?? null, photos_sent: p.photos_sent ?? null, photos_in: p.photos_in ?? null,
  photos_added: p.photos_added ?? null, photos_skipped: p.photos_skipped || [] });

export default async function sampleTrackRoutes(app) {
  const view = { preHandler: [authGuard, requirePage('warehouse')] };
  const edit = { preHandler: [authGuard, requirePageEdit('warehouse')] };

  app.get('/api/warehouse/samples', view, async (req) => {
    const q = req.query || {};
    const ymd = (s) => (/^\d{4}-\d{2}-\d{2}$/.test(String(s || '')) ? String(s) : null);
    const r = await fetchPlatformList({ from: ymd(q.from), to: ymd(q.to), force: q.force === '1' });
    return { enabled: sampleTrkEnabled(), ...r };
  });

  app.get('/api/warehouse/samples/records', view, async (req, reply) => {
    const q = req.query || {};
    const days = Math.min(365, Math.max(1, Number(q.days) || 30));
    const where = [`r.deleted_at IS NULL`, `r.created_at >= now() - make_interval(days => $1::int)`];
    const args = [days];
    if (['pending', 'sent', 'error'].includes(String(q.status || ''))) { args.push(String(q.status)); where.push(`r.push_status = $${args.length}`); }
    const code = String(q.code || '').trim().toUpperCase().replace(/[\s-]+/g, '');
    if (code) {
      args.push('%' + code + '%');
      where.push(`(replace(upper(r.code),'-','') LIKE $${args.length} OR replace(upper(COALESCE(r.tracking,'')),'-','') LIKE $${args.length})`);
    }
    try {
      const rows = (await query(`${SELECT} WHERE ${where.join(' AND ')} ORDER BY r.id DESC LIMIT 300`, args)).rows;
      const cnt = (await query(
        `SELECT SUM(CASE WHEN push_status='pending' THEN 1 ELSE 0 END)::int AS pending,
                SUM(CASE WHEN push_status='error' THEN 1 ELSE 0 END)::int AS error
           FROM wh_sample_records WHERE deleted_at IS NULL`)).rows[0] || {};
      return { enabled: sampleTrkEnabled(), items: rows.map(rowOut), pending: Number(cnt.pending || 0), error: Number(cnt.error || 0) };
    } catch (e) {
      if (isMissingTable(e)) return reply.code(503).send({ error: 'migration_required', note: NOTE.migration_required });
      throw e;
    }
  });

  app.get('/api/warehouse/samples/photo/:pid', view, async (req, reply) => {
    const pid = Number(req.params.pid);
    if (!Number.isInteger(pid) || pid <= 0) return reply.code(400).send({ error: 'bad_id' });
    const row = (await query(`SELECT image_data FROM wh_sample_photos WHERE id=$1`, [pid])).rows[0];
    if (!row) return reply.code(404).send({ error: 'not_found' });
    reply.header('Cache-Control', 'private, max-age=86400');
    return { id: pid, image_data: row.image_data };
  });

  app.post('/api/warehouse/samples/records', { ...edit, bodyLimit: 30 * 1024 * 1024 }, async (req, reply) => {
    const p = parseRecord(req.body, mxTodayStr(new Date()));
    if (p.error) return reply.code(400).send({ error: p.error, field: p.field || null, note: NOTE[p.error] || null });
    const v = p.values, perm = req.ctx.perm;
    let id;
    try {
      // 기록 + 사진을 한 문장으로 — 사진 저장이 실패하면 기록도 남지 않는다
      const r = (await query(
        `WITH rec AS (
           INSERT INTO wh_sample_records (code_kind, code, event, event_date, weight_kg, qty, carrier, tracking, note, by_name, created_by)
           VALUES ($1,$2,$3,$4::date,$5,$6,$7,$8,$9,$10,$11) RETURNING id),
         ph AS (
           INSERT INTO wh_sample_photos (record_id, seq, image_data, bytes)
           SELECT rec.id, x.ord::int, x.img, length(x.img) FROM rec, unnest($12::text[]) WITH ORDINALITY AS x(img, ord)
           RETURNING id)
         SELECT rec.id, (SELECT COUNT(*)::int FROM ph) AS n FROM rec`,
        [v.code_kind, v.code, v.event, v.event_date, v.weight_kg, v.qty, v.carrier, v.tracking, v.note,
          String(perm.name || '').trim() || null, perm.userId, p.photos])).rows[0];
      id = Number(r.id);
    } catch (e) {
      if (isMissingTable(e)) return reply.code(503).send({ error: 'migration_required', note: NOTE.migration_required });
      throw e;
    }
    const push = await pushRecord(id);
    let row;
    try { row = (await query(`${SELECT} WHERE r.id=$1`, [id])).rows[0]; } catch (e) {
      if (isMissingTable(e)) return reply.code(503).send({ error: 'migration_required', note: NOTE.migration_required });
      throw e;
    }
    return { ok: true, record: rowOut(row), push: pushOut(push) };
  });

  app.post('/api/warehouse/samples/records/:id/resend', edit, async (req, reply) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) return reply.code(400).send({ error: 'bad_id' });
    const cur = (await query(
      `SELECT r.id, r.push_status, r.code_kind, (SELECT COUNT(*)::int FROM wh_sample_photos p WHERE p.record_id=r.id) AS n_photos
         FROM wh_sample_records r WHERE r.id=$1 AND r.deleted_at IS NULL`, [id])).rows[0];
    if (!cur) return reply.code(404).send({ error: 'not_found' });
    const b = req.body || {};
    if (cur.push_status === 'sent') {
      // 반영된 기록은 「사진만 다시 보내기」만 — 같은 ref 로 보내면 플랫폼은 사진만 더한다(중복 사진은 걸러 줌)
      if (b.photos_only !== true) return reply.code(409).send({ error: 'already_sent', note: '이미 플랫폼에 반영된 기록입니다.' });
      if (!Number(cur.n_photos)) return reply.code(409).send({ error: 'no_photos', note: '이 기록에는 사진이 없습니다.' });
      await query(`UPDATE wh_sample_records SET push_status='pending', next_try_at=now() WHERE id=$1 AND push_status='sent'`, [id]);
      const push = await pushRecord(id);
      const row = (await query(`${SELECT} WHERE r.id=$1`, [id])).rows[0];
      return { ok: true, record: rowOut(row), push: pushOut(push) };
    }
    if (b.code != null || b.code_kind != null) {
      const kind = String(b.code_kind || cur.code_kind).toLowerCase();
      if (!KINDS.includes(kind)) return reply.code(400).send({ error: 'bad_code_kind', note: NOTE.bad_code_kind });
      const code = normCodeInput(kind, b.code);
      if (!code) return reply.code(400).send({ error: 'bad_code', note: NOTE.bad_code });
      await query(`UPDATE wh_sample_records SET code_kind=$2, code=$3 WHERE id=$1 AND push_status<>'sent'`, [id, kind, code]);
    }
    await query(`UPDATE wh_sample_records SET push_status='pending', next_try_at=now() WHERE id=$1 AND push_status<>'sent'`, [id]);
    const push = await pushRecord(id);
    const row = (await query(`${SELECT} WHERE r.id=$1`, [id])).rows[0];
    return { ok: true, record: rowOut(row), push: pushOut(push) };
  });

  app.post('/api/warehouse/samples/records/:id/remove', edit, async (req, reply) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) return reply.code(400).send({ error: 'bad_id' });
    const r = (await query(
      `UPDATE wh_sample_records SET deleted_at=now() WHERE id=$1 AND deleted_at IS NULL AND push_status<>'sent' AND pushed_at IS NULL RETURNING id`, [id])).rows[0];
    if (!r) return reply.code(409).send({ error: 'cannot_remove', note: '이미 플랫폼에 반영된 기록은 지울 수 없습니다.' });
    return { ok: true };
  });

  app.get('/api/warehouse/samples/state', view, async () => {
    let pending = null, error = null;
    try {
      const c = (await query(
        `SELECT SUM(CASE WHEN push_status='pending' THEN 1 ELSE 0 END)::int AS pending,
                SUM(CASE WHEN push_status='error' THEN 1 ELSE 0 END)::int AS error
           FROM wh_sample_records WHERE deleted_at IS NULL`)).rows[0] || {};
      pending = Number(c.pending || 0); error = Number(c.error || 0);
    } catch (_) {}
    return { ...sampleTrackState(), pending, error };
  });
}
