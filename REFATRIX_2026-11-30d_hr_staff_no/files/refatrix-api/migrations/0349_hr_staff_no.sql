-- =====================================================================
-- Refatrix ERP · 0349_hr_staff_no  (2026-11-30 디렉터 요청)
--   직원 등록 때 회사 「직원번호」(No. de empleado)를 넣을 수 있게.
--   지문기 번호(emp_no)와는 별도 — 같은 번호를 쓰면 두 칸에 같은 값을 넣으면 된다.
--   중복은 화면·API 에서 막는다(삭제된 직원 번호는 재사용 가능하도록 유니크 인덱스는 걸지 않음).
-- 멱등: IF NOT EXISTS.
-- =====================================================================
ALTER TABLE hr_employees ADD COLUMN IF NOT EXISTS staff_no TEXT;
CREATE INDEX IF NOT EXISTS idx_hr_employees_staff_no ON hr_employees(staff_no);
