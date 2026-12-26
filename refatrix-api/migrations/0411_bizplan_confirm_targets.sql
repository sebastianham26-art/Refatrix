-- =====================================================================
-- Refatrix ERP · 0411_bizplan_confirm_targets (2026-12-26)
-- 일정 › 사업계획
--   1) 확정은 「숫자」 확정 — 활동 메모가 비어 있어도 확정 가능.
--      확정 뒤에도 활동 메모·액션 플랜은 계속 입력 가능하고, 누가 언제 썼는지 남긴다.
--        bizplan_customers.extra_notes_meta: 12칸 [{by, by_name, at}] (활동 메모별 작성자·시각)
--        액션 플랜 항목은 actions JSON 안에 by·by_name·at 을 함께 저장
--   2) 확정하면 숫자를 영업 › 매출목표(회사·팀·고객 월 목표)에 반영. 오더·자금계획에는 반영하지 않음.
--        bizplan_plans.targets_synced_at / targets_sync: 마지막 반영 시각·결과
-- =====================================================================
ALTER TABLE bizplan_customers ADD COLUMN IF NOT EXISTS extra_notes_meta JSONB NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE bizplan_plans ADD COLUMN IF NOT EXISTS targets_synced_at TIMESTAMPTZ;
ALTER TABLE bizplan_plans ADD COLUMN IF NOT EXISTS targets_sync JSONB;
