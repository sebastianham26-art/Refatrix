-- 0387 · 주급 CFDI — 직원별 근무 주(ClaveEntFed). 비면 인사 › 설정 › CFDI 의 기본값(NLE)
-- 다른 주에서 근무하는 직원이 생길 때만 입력
ALTER TABLE hr_employees ADD COLUMN IF NOT EXISTS sat_state TEXT;
