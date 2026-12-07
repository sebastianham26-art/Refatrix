-- =====================================================================
-- Refatrix ERP · 0368_hr_payroll_exclude  (2026-12-07 디렉터 요청)
--   CONTPAQi 주급 대상이 아닌 직원(커미션 등)을 ERP 주급 계산에서 빼는 표시
-- 멱등: IF NOT EXISTS.
-- =====================================================================
ALTER TABLE hr_employees ADD COLUMN IF NOT EXISTS payroll_exclude BOOLEAN NOT NULL DEFAULT false;

-- 월급 → 일급: 센트 아래 버림(CONTPAQi 와 같음 — 25,000 ÷ 30.4 = 822.36, 18,000 ÷ 30.4 = 592.10)
--   0366 은 반올림이었음 → 세전으로 넣은 월급·주급만 다시 계산(실수령 역산 기록은 그대로)
UPDATE hr_salaries SET daily_rate = TRUNC(amount / 30.4, 2)
 WHERE basis = 'monthly' AND COALESCE(note, '') NOT LIKE '%세전 역산%' AND daily_rate <> TRUNC(amount / 30.4, 2);
UPDATE hr_salaries SET daily_rate = TRUNC(amount / 7, 2)
 WHERE basis = 'weekly' AND COALESCE(note, '') NOT LIKE '%세전 역산%' AND daily_rate <> TRUNC(amount / 7, 2);
