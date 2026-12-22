-- =====================================================================
-- Refatrix ERP · 0408_bizplan_actions (2026-12-21)
-- 일정 › 사업계획 — 액션 메뉴판 + 고객별 월별 액션 플랜
--   - bizplan_customers.actions: 12칸(월) 배열, 칸마다 [{m:메뉴ID, n:무엇·누가·자원 메모}]
--   - bizplan_plans.action_menu: 디렉터가 기본 메뉴에 더한 메뉴 [{id,t:def|kit|new,es,ko,res}]
-- =====================================================================
ALTER TABLE bizplan_customers ADD COLUMN IF NOT EXISTS actions JSONB NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE bizplan_plans ADD COLUMN IF NOT EXISTS action_menu JSONB NOT NULL DEFAULT '[]'::jsonb;
