-- =====================================================================
-- Refatrix ERP · 0366_hr_month_304  (2026-12-07 디렉터 결정)
--   월급 → 일급 환산을 ÷30 → ÷30.4 로 (CONTPAQi 와 같게: 22,000 ÷ 30.4 = 723.68)
--   ① 세전으로 넣은 월급: 일급 = 월급 ÷ 30.4 (센트까지, CONTPAQi SD 와 같음) 로 다시 계산
--   ② 실수령으로 넣어 세전을 역산한 월급(메모 「세전 역산」): 일급은 그대로, 저장된 세전 월급 = 일급 × 30.4
--   계산 중(draft) 급여 주는 「근태 다시 반영」 때 새 일급으로 바뀜 · 확정된 주는 그대로
-- 멱등: 이미 30.4 로 맞은 행은 값이 바뀌지 않음.
-- =====================================================================
UPDATE hr_salaries
   SET amount = ROUND(daily_rate * 30.4, 2)
 WHERE basis = 'monthly' AND COALESCE(note, '') LIKE '%세전 역산%'
   AND amount <> ROUND(daily_rate * 30.4, 2);

UPDATE hr_salaries
   SET daily_rate = ROUND(amount / 30.4, 2)
 WHERE basis = 'monthly' AND COALESCE(note, '') NOT LIKE '%세전 역산%'
   AND daily_rate <> ROUND(amount / 30.4, 2);
