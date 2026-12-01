-- Refatrix ERP · 0352_hr_outing  (2026-12-01 디렉터 요청)
-- 외출 사유 구분·공제 여부 + 전자결재 「외출신청」 + 급여 외출 공제
ALTER TABLE hr_punches ADD COLUMN IF NOT EXISTS note TEXT;
ALTER TABLE hr_punches ADD COLUMN IF NOT EXISTS out_cat TEXT;        -- comida · ventas · entrega · personal · aprobado
ALTER TABLE hr_punches ADD COLUMN IF NOT EXISTS out_deduct BOOLEAN;  -- 개인·전자결재 사유의 수동 판단(NULL = 미정)
CREATE TABLE IF NOT EXISTS hr_outing_requests (
  id           BIGSERIAL PRIMARY KEY,
  employee_id  BIGINT NOT NULL REFERENCES hr_employees(id),
  work_date    DATE NOT NULL,
  time_from    TIME NOT NULL,
  time_to      TIME,
  reason       TEXT,
  deduct_pref  TEXT NOT NULL CHECK (deduct_pref IN ('deduct','no_deduct')),
  document_id  BIGINT,
  created_by   BIGINT REFERENCES users(id),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  cancelled_at TIMESTAMPTZ,
  cancelled_by BIGINT REFERENCES users(id)
);
CREATE INDEX IF NOT EXISTS idx_hr_outing_emp_date ON hr_outing_requests(employee_id, work_date);
ALTER TABLE hr_payroll_lines ADD COLUMN IF NOT EXISTS outing_minutes INT NOT NULL DEFAULT 0;
ALTER TABLE hr_payroll_lines ADD COLUMN IF NOT EXISTS outing_ded NUMERIC(12,2) NOT NULL DEFAULT 0;
INSERT INTO approval_categories (name, sort_order)
SELECT '외출신청', 98 WHERE NOT EXISTS (SELECT 1 FROM approval_categories WHERE name = '외출신청');
UPDATE approval_categories SET no_amount = true WHERE name = '외출신청' AND no_amount = false;
