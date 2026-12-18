-- 0399 · 임원 보수 지급 기록 — 지급 방식(현금 · 은행송금)
ALTER TABLE hr_exec_comp_payments ADD COLUMN IF NOT EXISTS method TEXT NOT NULL DEFAULT 'transfer';
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'hr_exec_comp_payments_method_chk') THEN
    ALTER TABLE hr_exec_comp_payments ADD CONSTRAINT hr_exec_comp_payments_method_chk CHECK (method IN ('cash','transfer'));
  END IF;
END $$;
