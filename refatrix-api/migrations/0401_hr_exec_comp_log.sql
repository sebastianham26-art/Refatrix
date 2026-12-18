-- 0401 · 임원 보수 수정 기록 — 바뀔 때마다 디렉터 PIN 확인 후 전/후 내용을 남김(Sebastian 2026-12-18)
CREATE TABLE IF NOT EXISTS hr_exec_comp_log (
  id         BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  user_id    BIGINT,
  action     TEXT NOT NULL,        -- item_add · item_edit · item_del · pay_add · pay_del · settings · pin_fail
  target     TEXT,
  before     JSONB,
  after      JSONB
);
CREATE INDEX IF NOT EXISTS idx_hr_exec_comp_log_at ON hr_exec_comp_log (at DESC);
