-- 0411 · 급여 회차별 CFDI 자동 발행 날짜 지정 — 비우면 설정의 매주 요일·시각, 넣으면 그 날짜·시각에(결재 완료 시) 자동 발행
ALTER TABLE hr_payroll_runs ADD COLUMN IF NOT EXISTS cfdi_auto_date DATE;
ALTER TABLE hr_payroll_runs ADD COLUMN IF NOT EXISTS cfdi_auto_time TEXT;
