-- Refatrix ERP · 0413_bizplan_facilitators (2026-12-28)
-- 사업계획 "회의 진행자": 디렉터가 지정한 영업사원은 디렉터와 같은 화면(전체 보기)을 보고,
-- 모든 고객의 활동 메모 · 품목 메모 · 액션 플랜을 쓸 수 있다. 숫자(수량·목표)와 확정은 그대로 디렉터/담당자만.
ALTER TABLE bizplan_plans ADD COLUMN IF NOT EXISTS facilitators JSONB NOT NULL DEFAULT '[]'::jsonb;
