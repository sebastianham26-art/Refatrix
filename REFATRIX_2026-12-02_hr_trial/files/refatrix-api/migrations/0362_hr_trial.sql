-- =====================================================================
-- Refatrix ERP · 0362_hr_trial  (2026-12-02 디렉터 요청)
--   ① 기본 출근 처리: 지문기 시험 기간 동안 시작일부터 근무일을 모두 「출근」으로 강제 표시
--      (출근·퇴근 시각 고정 · 시작일 이후 입사자는 제외 · 수동 보정·승인 휴가는 그대로 우선 · 오늘까지만)
--   ② 급여 시험 운영: 결근·무급 허가·외출 공제와 자동 연장을 급여에 반영하지 않음(근태는 표시만)
--   디렉터 요청값으로 바로 켬: 2026-11-25 부터 · 07:30~17:06 · 시험 운영 ON (설정 화면에서 끌 수 있음)
-- 멱등: IF NOT EXISTS · 값은 처음 한 번만 넣음(이미 값이 있으면 건드리지 않음).
-- =====================================================================
ALTER TABLE hr_settings ADD COLUMN IF NOT EXISTS auto_present_from DATE;
ALTER TABLE hr_settings ADD COLUMN IF NOT EXISTS auto_present_to   DATE;
ALTER TABLE hr_settings ADD COLUMN IF NOT EXISTS auto_present_in   TEXT;
ALTER TABLE hr_settings ADD COLUMN IF NOT EXISTS auto_present_out  TEXT;
ALTER TABLE hr_settings ADD COLUMN IF NOT EXISTS pay_trial         BOOLEAN;
UPDATE hr_settings SET auto_present_from = DATE '2026-11-25', auto_present_in = '07:30', auto_present_out = '17:06'
 WHERE id = 1 AND auto_present_from IS NULL AND auto_present_in IS NULL;
UPDATE hr_settings SET pay_trial = true WHERE id = 1 AND pay_trial IS NULL;
ALTER TABLE hr_settings ALTER COLUMN pay_trial SET DEFAULT false;

-- 급여 주가 시험 운영으로 계산됐는지(주 화면 표시용)
ALTER TABLE hr_payroll_runs ADD COLUMN IF NOT EXISTS pay_trial BOOLEAN NOT NULL DEFAULT false;
