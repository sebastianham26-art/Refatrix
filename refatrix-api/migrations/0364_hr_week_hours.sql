-- =====================================================================
-- Refatrix ERP · 0364_hr_week_hours  (2026-12-03 디렉터 요청)
--   시급 = 주급 ÷ 주 기준 근무시간. 기준 = 출근~퇴근(점심 포함) 합계 — 07:30~17:06 × 월~금 = 48h
--   NULL 이면 근무시간표로 자동 계산. 연장수당·외출 공제·급여 시뮬레이션이 이 값을 씀.
-- 멱등: IF NOT EXISTS.
-- =====================================================================
ALTER TABLE hr_settings ADD COLUMN IF NOT EXISTS week_hours NUMERIC(5,2);
UPDATE hr_settings SET week_hours = 48 WHERE id = 1 AND week_hours IS NULL;
