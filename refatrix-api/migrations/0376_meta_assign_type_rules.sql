-- =====================================================================
-- 0376 · 영업 할당 — 고객유형별 고정 담당 (2026-12-09 디렉터)
--   「meta 광고 문의 중 고객유형이 구분되어 들어오는데, refaccionaria 로부터 들어오는 문의는 특정 사람에게 할당하고 싶다」
--   type_rules = [{"tipo":"Refaccionaria","user_id":12}, …]
--     · 그 유형의 문의는 비율 · 하루 목표와 관계없이 지정한 사람에게(meta_assignments.how='type')
--     · 자동으로 다른 사람에게 갔지만 아직 대화 전인 문의도 유형이 확인되면 지정한 사람에게 옮김
--     · 'type' 할당은 그 사람의 하루 목표 · 비율 계산에 넣지 않음(일반 분배는 따로 그대로)
-- =====================================================================
ALTER TABLE meta_assign_settings ADD COLUMN IF NOT EXISTS type_rules JSONB NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE meta_assignments DROP CONSTRAINT IF EXISTS meta_assignments_how_check;
ALTER TABLE meta_assignments ADD CONSTRAINT meta_assignments_how_check CHECK (how IN ('auto','manual','type'));
