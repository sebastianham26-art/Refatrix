-- Refatrix ERP · 0350_hr_punch_state  (2026-12-01 디렉터 요청)
-- 지문기 상태 키: 0=출근 1=퇴근 2=외출 3=복귀 4=연장 시작 5=연장 끝 · NULL=파일 업로드(상태 모름)
ALTER TABLE hr_punches ADD COLUMN IF NOT EXISTS punch_state SMALLINT;
