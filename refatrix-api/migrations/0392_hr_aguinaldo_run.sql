-- 0392 · 급여 계산에 「WEEK AGUINALDO」(아기날도 · Nómina extraordinaria) 추가
--   kind: weekly(주급) · aguinaldo(아기날도 — 기간 = 지급일 하루, 그 해 1건)
--   cfdi_external: 이미 CONTPAQi 등 다른 곳에서 CFDI 를 발행한 회차 → ERP 는 발행하지 않음(이중 발행 방지)
ALTER TABLE hr_payroll_runs ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'weekly';
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'hr_payroll_runs_kind_chk') THEN
    ALTER TABLE hr_payroll_runs ADD CONSTRAINT hr_payroll_runs_kind_chk CHECK (kind IN ('weekly','aguinaldo'));
  END IF;
END $$;
ALTER TABLE hr_payroll_runs ADD COLUMN IF NOT EXISTS agui_year INT;
ALTER TABLE hr_payroll_runs ADD COLUMN IF NOT EXISTS cfdi_external BOOLEAN NOT NULL DEFAULT false;
-- 그 해 아기날도는 한 건(삭제분 제외)
CREATE UNIQUE INDEX IF NOT EXISTS uq_hr_payroll_runs_agui_year ON hr_payroll_runs(agui_year) WHERE kind = 'aguinaldo' AND deleted_at IS NULL;
-- 아기날도 줄: 일수 수동(빈 값 = 입사일로 자동)
ALTER TABLE hr_payroll_lines ADD COLUMN IF NOT EXISTS agui_days_manual NUMERIC(6,2);
