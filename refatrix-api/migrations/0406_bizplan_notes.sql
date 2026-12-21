-- =====================================================================
-- Refatrix ERP · 0406_bizplan_notes (2026-12-21)
-- 일정 › 사업계획 — 2027 캘린더 월별 메모(행사·이벤트 계획)
--   - 로그인한 누구나 작성 · 작성자 이름 표시 · 수정/삭제는 작성자 본인 또는 디렉터
--   - 계획 확정(confirmed) 여부와 무관하게 작성 가능
-- =====================================================================
CREATE TABLE IF NOT EXISTS bizplan_notes (
  id          BIGSERIAL PRIMARY KEY,
  year        INT  NOT NULL,
  month       INT  NOT NULL CHECK (month BETWEEN 1 AND 12),
  body        TEXT NOT NULL CHECK (length(body) BETWEEN 1 AND 500),
  created_by  BIGINT NOT NULL REFERENCES users(id),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_by  BIGINT REFERENCES users(id),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at  TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS ix_bizplan_notes_year ON bizplan_notes (year, month) WHERE deleted_at IS NULL;
