-- =====================================================================
-- Refatrix ERP · 0412_bizplan_meeting_days (2026-12-28)
-- 일정 › 사업계획 — 회의 메모를 "날짜별"로. 사업계획을 매일 추적하는 회의 기록.
--   bizplan_day_memos        : 날짜 × 사람 메모 (본인만 쓰기, 모두 읽기, 자동저장)
--   bizplan_day_transcripts  : 날짜 × 사람 녹음 받아쓰기 (메모와 분리)
--   bizplan_day_summaries    : 그날 회의 요약(Claude) — 사실 → 대안·해결·발전 방안 → 액션 플랜 → 펜딩
--   bizplan_day_reviews      : 요약을 누가 확인했는지 (회의 마무리 전 모두 점검)
-- 기존 연도 메모(0409)와 요약(0410)은 마지막 수정일(몬테레이 시간) 날짜로 옮겨 둔다(원본은 그대로 남김).
-- =====================================================================
CREATE TABLE IF NOT EXISTS bizplan_day_memos (
  year INT NOT NULL, day DATE NOT NULL, user_id BIGINT NOT NULL REFERENCES users(id),
  body TEXT NOT NULL DEFAULT '' CHECK (length(body) <= 20000),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (year, day, user_id)
);
CREATE TABLE IF NOT EXISTS bizplan_day_transcripts (
  year INT NOT NULL, day DATE NOT NULL, user_id BIGINT NOT NULL REFERENCES users(id),
  body TEXT NOT NULL DEFAULT '' CHECK (length(body) <= 80000),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (year, day, user_id)
);
CREATE TABLE IF NOT EXISTS bizplan_day_summaries (
  id BIGSERIAL PRIMARY KEY, year INT NOT NULL, day DATE NOT NULL,
  created_by BIGINT NOT NULL REFERENCES users(id), created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  model TEXT, source_chars INT, result JSONB NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_bizplan_day_summaries ON bizplan_day_summaries (year, day, created_at DESC);
CREATE TABLE IF NOT EXISTS bizplan_day_reviews (
  summary_id BIGINT NOT NULL REFERENCES bizplan_day_summaries(id) ON DELETE CASCADE,
  user_id BIGINT NOT NULL REFERENCES users(id), reviewed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (summary_id, user_id)
);
INSERT INTO bizplan_day_memos (year, day, user_id, body, created_at, updated_at)
SELECT m.year, (m.updated_at AT TIME ZONE 'America/Monterrey')::date, m.user_id, m.body, m.created_at, m.updated_at
  FROM bizplan_memos m WHERE length(trim(m.body)) > 0
ON CONFLICT DO NOTHING;
INSERT INTO bizplan_day_summaries (year, day, created_by, created_at, model, source_chars, result)
SELECT s.year, (s.created_at AT TIME ZONE 'America/Monterrey')::date, s.created_by, s.created_at, s.model, s.source_chars, s.result
  FROM bizplan_memo_summaries s
 WHERE NOT EXISTS (SELECT 1 FROM bizplan_day_summaries d WHERE d.year=s.year AND d.created_at=s.created_at AND d.created_by=s.created_by);
