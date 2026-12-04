-- =====================================================================
-- Refatrix ERP · 0365_hr_infonavit_week  (2026-12-03 디렉터 요청)
--   Infonavit 주택보험(Seguro de vivienda)·대출(CF) 을 그 주만 다른 금액으로 고칠 수 있게(예: 15 → 20)
--   NULL = 직원 정보의 주당 금액(자동) · 값 = 그 주만 수동
-- 멱등: IF NOT EXISTS.
-- =====================================================================
ALTER TABLE hr_payroll_lines ADD COLUMN IF NOT EXISTS inf_seguro_manual  NUMERIC(12,2);
ALTER TABLE hr_payroll_lines ADD COLUMN IF NOT EXISTS inf_credito_manual NUMERIC(12,2);
