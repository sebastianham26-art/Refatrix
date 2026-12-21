-- =====================================================================
-- Refatrix ERP · 0407_bizplan_extra_notes (2026-12-21)
-- 일정 › 사업계획 — 「Venta adicional」(품목 없이 금액만) 월별 활동 내용
--   - extra_notes: 12개 문자열(월별). 금액이 있는 달은 활동을 반드시 적어야 계획 확정 가능.
-- =====================================================================
ALTER TABLE bizplan_customers ADD COLUMN IF NOT EXISTS extra_notes JSONB NOT NULL DEFAULT '[]'::jsonb;
