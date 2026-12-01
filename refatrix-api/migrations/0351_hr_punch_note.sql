-- Refatrix ERP · 0351_hr_punch_note  (2026-12-01 디렉터 요청)
-- 외출 사유 메모 — 외출(나가기) 기록에 붙인다
ALTER TABLE hr_punches ADD COLUMN IF NOT EXISTS note TEXT;
