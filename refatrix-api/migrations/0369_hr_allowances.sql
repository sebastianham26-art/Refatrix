-- =====================================================================
-- Refatrix ERP · 0369_hr_allowances  (2026-12-07 디렉터 요청)
--   영업 지원금(Apoyos a vendedores) — 주유비 3,000 · 차량 정비 1,000 · 전화비 500 (월)
--   설정에서 금액·대상 직원을 고르면 주급에 지급 항목으로 자동 포함(월 × 7 ÷ 30.4, 재직일 비례)
--   items: [{key, label, monthly, taxable(ISR 과세), sbc(IMSS SBC 포함)}] · employees: [직원 id]
-- 멱등: IF NOT EXISTS.
-- =====================================================================
ALTER TABLE hr_settings ADD COLUMN IF NOT EXISTS allowances jsonb NOT NULL DEFAULT
  '{"items":[{"key":"gasolina","label":"Ayuda gasolina","monthly":3000,"taxable":true,"sbc":false},{"key":"mantenimiento","label":"Mantenimiento vehicular","monthly":1000,"taxable":true,"sbc":false},{"key":"telefono","label":"Ayuda teléfono","monthly":500,"taxable":true,"sbc":false}],"employees":[]}'::jsonb;
