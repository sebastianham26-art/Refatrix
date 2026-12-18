-- 0400 · 임원 보수 — 같은 달 같은 항목을 여러 번 나눠 지급한 기록(한 달 한 건 제한 해제)
DROP INDEX IF EXISTS uq_hr_exec_comp_pay;
CREATE INDEX IF NOT EXISTS idx_hr_exec_comp_pay_period ON hr_exec_comp_payments (period, kind, item_id);
