-- =====================================================================
-- Refatrix ERP · 0367_hr_infonavit_avisos  (2026-12-07 디렉터 요청)
--   Infonavit 통지서(Aviso)대로 대출 공제를 자동 계산
--   alta(Retención) · modificacion(Modificación al factor) · suspension(Suspensión) 를 날짜별로 기록
--   하루 공제 = 월 공제액(Cuota mensual) × 2 ÷ 그 2개월(bimestre) 일수 → 주 공제 = 그 주의 해당 일수 합
--   (CONTPAQi 와 같음: 9,657.48 × 2 ÷ 61 × 7 = 2,216.47)
-- 멱등: IF NOT EXISTS.
-- =====================================================================
CREATE TABLE IF NOT EXISTS hr_infonavit_avisos (
  id            BIGSERIAL PRIMARY KEY,
  employee_id   BIGINT NOT NULL REFERENCES hr_employees(id) ON DELETE CASCADE,
  kind          TEXT NOT NULL CHECK (kind IN ('alta', 'modificacion', 'suspension')),
  effective_from DATE NOT NULL,                 -- 이 날부터 적용(정지면 이 날부터 공제 없음)
  cuota_mensual NUMERIC(12,2),                  -- 월 공제액(고정액 · Cuota fija en pesos) — 정지면 NULL
  credito       TEXT,                           -- 신용번호(Número de crédito)
  folio         TEXT,
  aviso_date    DATE,                           -- 통지서 날짜(Fecha)
  note          TEXT,
  created_by    BIGINT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS hr_infonavit_avisos_emp ON hr_infonavit_avisos (employee_id, effective_from);
