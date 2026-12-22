-- =====================================================================
-- Refatrix ERP · 0409_bizplan_memos (2026-12-22)
-- 일정 › 사업계획 — 회의 메모 창(항상 떠 있는 팝업)
--   - 사람마다 메모 1개(연도별) · 자동저장 · 로그인한 모두가 전원의 메모를 읽음 · 쓰기는 본인 메모만
--   - bizplan_memo_revs: 나중에 인사이트를 만들 때 쓸 변경 이력(같은 사람은 10분에 1번만 스냅샷)
-- =====================================================================
CREATE TABLE IF NOT EXISTS bizplan_memos (
  year        INT    NOT NULL,
  user_id     BIGINT NOT NULL REFERENCES users(id),
  body        TEXT   NOT NULL DEFAULT '' CHECK (length(body) <= 20000),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (year, user_id)
);
CREATE TABLE IF NOT EXISTS bizplan_memo_revs (
  id          BIGSERIAL PRIMARY KEY,
  year        INT    NOT NULL,
  user_id     BIGINT NOT NULL REFERENCES users(id),
  body        TEXT   NOT NULL,
  saved_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_bizplan_memo_revs ON bizplan_memo_revs (year, user_id, saved_at DESC);
