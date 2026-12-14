-- =====================================================================
-- 0384_wh_sample_photo_resend.sql — 2026-12-14 · 창고 샘플 사진 전송 고침 ([REFATRIX-WH-PHOTO])
--   v1(0383)은 사진을 {mime, b64} 모양으로 실어 플랫폼이 data 칸을 찾지 못했다 → 플랫폼에 사진 0장.
--   1) 사진 전송 결과 칸: photos_sent(ERP가 실은 장수) · photos_in(플랫폼이 받은 장수 합)
--      · photos_added(새로 저장한 장수 누계) · photos_skipped(못 읽은 사진 이유)
--   2) 이미 「반영」된 기록 중 사진이 있는 것 → 같은 ref 로 한 번 다시 보내도록 대기(pending)로 되돌린다.
--      플랫폼은 단계는 앞으로만 · 무게/메모 중복 없이 사진만 더한다. 재시도 큐(3분)가 보낸다.
--      두 번 실행해도 photos_in 이 이미 찬 기록은 건드리지 않는다(멱등).
-- =====================================================================
ALTER TABLE wh_sample_records ADD COLUMN IF NOT EXISTS photos_sent    INTEGER;
ALTER TABLE wh_sample_records ADD COLUMN IF NOT EXISTS photos_in      INTEGER;
ALTER TABLE wh_sample_records ADD COLUMN IF NOT EXISTS photos_added   INTEGER;
ALTER TABLE wh_sample_records ADD COLUMN IF NOT EXISTS photos_skipped JSONB;
ALTER TABLE wh_sample_records ADD COLUMN IF NOT EXISTS photo_resend_at TIMESTAMPTZ;   -- 0384 재전송 대상으로 되돌린 시각

UPDATE wh_sample_records r
   SET push_status = 'pending',
       next_try_at = now(),
       last_error  = '사진 재전송 대기(0384)',
       photo_resend_at = now()
 WHERE r.deleted_at IS NULL
   AND r.push_status = 'sent'
   AND r.photos_in IS NULL
   AND r.photo_resend_at IS NULL
   AND r.created_at >= TIMESTAMPTZ '2026-12-11 00:00:00-06'
   AND r.id IN (SELECT p.record_id FROM wh_sample_photos p);
