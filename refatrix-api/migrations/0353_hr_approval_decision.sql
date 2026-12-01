-- Refatrix ERP · 0353_hr_approval_decision  (2026-12-01 디렉터 요청)
-- 휴가·외출 신청: 본인이 공제 희망/불공제 희망과 대체 방안을 먼저 쓰고, 승인자가 급여 공제 여부를 결정한다.
ALTER TABLE hr_leave_requests  ADD COLUMN IF NOT EXISTS deduct_pref TEXT;
ALTER TABLE hr_leave_requests  ADD COLUMN IF NOT EXISTS alt_plan TEXT;
ALTER TABLE hr_leave_requests  ADD COLUMN IF NOT EXISTS decided_deduct BOOLEAN;
ALTER TABLE hr_leave_requests  ADD COLUMN IF NOT EXISTS decided_by BIGINT;
ALTER TABLE hr_leave_requests  ADD COLUMN IF NOT EXISTS decided_at TIMESTAMPTZ;
ALTER TABLE hr_outing_requests ADD COLUMN IF NOT EXISTS alt_plan TEXT;
ALTER TABLE hr_outing_requests ADD COLUMN IF NOT EXISTS decided_deduct BOOLEAN;
ALTER TABLE hr_outing_requests ADD COLUMN IF NOT EXISTS decided_by BIGINT;
ALTER TABLE hr_outing_requests ADD COLUMN IF NOT EXISTS decided_at TIMESTAMPTZ;
