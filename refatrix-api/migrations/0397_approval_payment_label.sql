-- 0397 · 결재 회차 이름(label) — 급여·아기날도 지급승인 문서를 직원별 회차로 나눠 미래자금계획에 사람별 예정으로 보이게(Sebastian 2026-12-17)
--   예: 「Nómina W51 · #005 Luis Guzman」 · 비면 지금처럼 문서 제목 (n/N회차)
ALTER TABLE approval_payments ADD COLUMN IF NOT EXISTS label TEXT;
