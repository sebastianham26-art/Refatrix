-- =====================================================================
-- 0383_wh_sample_track.sql — 2026-12-11 · 창고 📦 샘플 진행 → REFATRIX Platform 전송
--   창고 담당자가 샘플의 입고 · 포장 · 발송을 기록하면 플랫폼 RPC app_ext_trk_recv 로 보낸다.
--   wh_sample_records : ERP 기록 1건 = 플랫폼 줄 1개. ref = 'ERP-WS-' || id (플랫폼 멱등 기준)
--   wh_sample_photos  : 기록에 붙은 사진(data:image/jpeg;base64,…) — 최대 3장
--   전송 상태: pending(보낼 차례 · 재시도 대기) → sent(플랫폼 반영) | error(플랫폼이 거부 — 사람이 고쳐야 함)
-- =====================================================================
CREATE TABLE IF NOT EXISTS wh_sample_records (
  id             BIGSERIAL PRIMARY KEY,
  code_kind      TEXT NOT NULL CHECK (code_kind IN ('oe','syd','code')),
  code           TEXT NOT NULL,
  event          TEXT NOT NULL CHECK (event IN ('received','packed','shipped')),
  event_date     DATE NOT NULL,
  weight_kg      NUMERIC(10,3),
  qty            INTEGER,
  carrier        TEXT,
  tracking       TEXT,
  note           TEXT,
  by_name        TEXT,
  created_by     INTEGER,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  push_status    TEXT NOT NULL DEFAULT 'pending' CHECK (push_status IN ('pending','sent','error')),
  push_attempts  INTEGER NOT NULL DEFAULT 0,
  next_try_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  pushed_at      TIMESTAMPTZ,
  last_error     TEXT,
  result         JSONB,
  deleted_at     TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS wh_sample_records_queue_idx ON wh_sample_records (push_status, next_try_at) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS wh_sample_records_created_idx ON wh_sample_records (created_at DESC);
CREATE INDEX IF NOT EXISTS wh_sample_records_code_idx ON wh_sample_records (upper(code));

CREATE TABLE IF NOT EXISTS wh_sample_photos (
  id          BIGSERIAL PRIMARY KEY,
  record_id   BIGINT NOT NULL REFERENCES wh_sample_records(id) ON DELETE CASCADE,
  seq         INTEGER NOT NULL DEFAULT 1,
  image_data  TEXT NOT NULL,
  bytes       INTEGER,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS wh_sample_photos_record_idx ON wh_sample_photos (record_id, seq);
