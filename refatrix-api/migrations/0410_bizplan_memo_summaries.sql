-- =====================================================================
-- Refatrix ERP · 0410_bizplan_memo_summaries (2026-12-22)
-- 일정 › 사업계획 — 회의 메모 「✨ 요약」 결과(Claude) · 모두가 최신 요약을 본다
--   result: {resumen, decisiones, pendientes, acciones:[{plan_id, mes, menu, nota}], ko:{…}}
-- =====================================================================
CREATE TABLE IF NOT EXISTS bizplan_memo_summaries (
  id          BIGSERIAL PRIMARY KEY,
  year        INT    NOT NULL,
  created_by  BIGINT NOT NULL REFERENCES users(id),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  model       TEXT,
  source_chars INT,
  result      JSONB  NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_bizplan_memo_summaries ON bizplan_memo_summaries (year, created_at DESC);
