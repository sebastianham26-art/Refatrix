-- =====================================================================
-- Refatrix ERP · 0405_bizplan_will (2026-12-20)
-- 일정 › 사업계획 — 디렉터 의지치(Meta propia del director)
--   - 고객 + 월별 금액만 입력. 영업사원 할당 목표(디렉터 목표 × 할당률)에는 합치지 않는다.
--   - bizplan_customers.kind = 'will' 행 (rep_id = 입력한 디렉터, items 비움, extra = 월별 금액)
--     → 같은 연도 같은 ERP 고객 중복 금지(uq_bizplan_customer_year)가 의지치에도 그대로 적용.
--   - bizplan_plans.will_flags: staff(영업사원 화면에 보이기) · scen(손익분기 그래프 포함) · purchase(구매 초안·자금 포함)
-- =====================================================================
ALTER TABLE bizplan_customers ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'rep';
ALTER TABLE bizplan_customers DROP CONSTRAINT IF EXISTS bizplan_customers_kind_chk;
ALTER TABLE bizplan_customers ADD CONSTRAINT bizplan_customers_kind_chk CHECK (kind IN ('rep','will'));
ALTER TABLE bizplan_plans ADD COLUMN IF NOT EXISTS will_flags JSONB NOT NULL DEFAULT '{"staff":false,"scen":true,"purchase":true}'::jsonb;
