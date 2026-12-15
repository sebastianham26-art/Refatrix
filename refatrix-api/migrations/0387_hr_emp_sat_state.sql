-- 0387 · 주급 CFDI — 직원별 근무 주(ClaveEntFed). 비면 인사 › 설정 › CFDI 의 기본값(NLE)
-- 예: 메리다 근무 직원 = YUC (CONTPAQi 수령증과 같게)
ALTER TABLE hr_employees ADD COLUMN IF NOT EXISTS sat_state TEXT;
