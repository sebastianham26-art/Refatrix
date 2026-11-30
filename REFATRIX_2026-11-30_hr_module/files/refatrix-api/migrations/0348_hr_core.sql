-- =====================================================================
-- Refatrix ERP · 0348_hr_core  (2026-11-30 디렉터 요청 · 인사모듈 1단계)
--   ① 근로계약관리  — 직원 마스터 · 급여(일급) 이력 · 계약서 원본(PDF/스캔) · 갱신 이력 · 만료 알림
--   ② 출퇴근·휴가  — 지문기 기록(우선 파일 업로드) · 근무시간표 · 공휴일 · 수동 보정(사유 필수, 원본 보존)
--                    휴가는 전자결재 「휴가신청」(금액 없는 카테고리)로 기안 → 승인되면 잔여·근태·급여에 반영
--   ③ 급여(주급)    — 기간(주) 마감 → 근태·휴가·결근 반영 자동 계산 → 공제(ISR·IMSS) 입력 → 확정
--                    → 전자결재 「급여」 지급승인 문서 생성 → 승인·집행
--   담당: hr_admin(Mauricio) · 디렉터. 직원 본인은 ERP 로그인 + RFC 재입력으로 자기 급여만 조회.
--   (0344 hr_admin 역할 · 0346 pf_vehicles 는 별도 번호 — 이 파일은 0348)
-- 멱등: IF NOT EXISTS / NOT EXISTS / ON CONFLICT DO NOTHING.
-- =====================================================================

-- ── 설정(1행) ─────────────────────────────────────────────────────────
--   schedule: 요일(ISO 1=월 … 7=일) → [출근, 퇴근]. 키가 없는 요일 = 휴무.
CREATE TABLE IF NOT EXISTS hr_settings (
  id              INT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  schedule        TEXT NOT NULL DEFAULT '{"1":["08:30","17:30"],"2":["08:30","17:30"],"3":["08:30","17:30"],"4":["08:30","17:30"],"5":["08:30","17:30"]}',
  late_grace_min  INT  NOT NULL DEFAULT 10 CHECK (late_grace_min BETWEEN 0 AND 180),
  week_start_dow  INT  NOT NULL DEFAULT 1 CHECK (week_start_dow BETWEEN 1 AND 7),
  pay_offset_days INT  NOT NULL DEFAULT 0 CHECK (pay_offset_days BETWEEN -6 AND 14),   -- 지급일 = 기간 마지막 날 + N일
  prima_vac_pct   NUMERIC(5,2) NOT NULL DEFAULT 25 CHECK (prima_vac_pct >= 25),       -- LFT art. 80 최소 25%
  hours_per_day   NUMERIC(4,2) NOT NULL DEFAULT 8 CHECK (hours_per_day > 0),
  ot_min_minutes  INT  NOT NULL DEFAULT 60 CHECK (ot_min_minutes BETWEEN 1 AND 600),   -- 퇴근 후 이 분 이상이어야 연장 1시간
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_by      BIGINT REFERENCES users(id)
);
INSERT INTO hr_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

-- ── 공휴일(días de descanso obligatorio, LFT art. 74) ────────────────────
CREATE TABLE IF NOT EXISTS hr_holidays (
  holiday_date DATE PRIMARY KEY,
  name         TEXT NOT NULL,
  created_by   BIGINT REFERENCES users(id),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
INSERT INTO hr_holidays (holiday_date, name) VALUES
  ('2026-01-01','Año Nuevo'), ('2026-02-02','Día de la Constitución'), ('2026-03-16','Natalicio de Benito Juárez'),
  ('2026-05-01','Día del Trabajo'), ('2026-09-16','Día de la Independencia'), ('2026-11-16','Día de la Revolución'),
  ('2026-12-25','Navidad'),
  ('2027-01-01','Año Nuevo'), ('2027-02-01','Día de la Constitución'), ('2027-03-15','Natalicio de Benito Juárez'),
  ('2027-05-01','Día del Trabajo'), ('2027-09-16','Día de la Independencia'), ('2027-11-15','Día de la Revolución'),
  ('2027-12-25','Navidad')
ON CONFLICT (holiday_date) DO NOTHING;

-- ── 직원 마스터 ─────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS hr_employees (
  id                BIGSERIAL PRIMARY KEY,
  user_id           BIGINT REFERENCES users(id),        -- ERP 계정 연결(본인 조회용) · 없을 수 있음
  emp_no            TEXT,                               -- 지문기 사용자 번호
  name              TEXT NOT NULL,
  rfc               TEXT,
  curp              TEXT,
  nss               TEXT,
  hire_date         DATE NOT NULL,
  leave_date        DATE,                               -- 퇴사일(마지막 근무일) — 비면 재직
  dept              TEXT,
  position          TEXT,
  attendance_exempt BOOLEAN NOT NULL DEFAULT false,     -- 타각 제외(외근 영업 등): 근무일 = 출근 인정
  vac_base_date     DATE,                               -- 휴가 잔여 기준일(비우면 입사일부터 계산)
  vac_base_days     NUMERIC(6,1) NOT NULL DEFAULT 0,    -- 기준일 현재 남은 휴가일
  note              TEXT,
  created_by        BIGINT REFERENCES users(id),
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_by        BIGINT REFERENCES users(id),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at        TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_hr_employees_user ON hr_employees(user_id);
CREATE INDEX IF NOT EXISTS idx_hr_employees_empno ON hr_employees(emp_no);

-- ── 급여 기준(적용 시작일별 이력) ──────────────────────────────────────
--   basis: daily(일급) · weekly(주급 = 일급×7) · monthly(월급 = 일급×30)  → daily_rate 로 환산해 저장
CREATE TABLE IF NOT EXISTS hr_salaries (
  id              BIGSERIAL PRIMARY KEY,
  employee_id     BIGINT NOT NULL REFERENCES hr_employees(id),
  effective_from  DATE NOT NULL,
  basis           TEXT NOT NULL CHECK (basis IN ('daily','weekly','monthly')),
  amount          NUMERIC(12,2) NOT NULL CHECK (amount > 0),
  daily_rate      NUMERIC(12,4) NOT NULL CHECK (daily_rate > 0),
  note            TEXT,
  created_by      BIGINT REFERENCES users(id),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_hr_salaries_emp_from ON hr_salaries(employee_id, effective_from);

-- ── 근로계약(원본 파일 + 기간) — 행 하나 = 계약 1건(갱신은 새 행) ─────────
CREATE TABLE IF NOT EXISTS hr_contracts (
  id             BIGSERIAL PRIMARY KEY,
  employee_id    BIGINT NOT NULL REFERENCES hr_employees(id),
  contract_type  TEXT NOT NULL CHECK (contract_type IN ('indeterminado','determinado','prueba','capacitacion','otro')),
  start_date     DATE NOT NULL,
  end_date       DATE,                                  -- 기간 정함 없음 = NULL
  note           TEXT,
  file_name      TEXT,
  mime_type      TEXT,
  file_size      INT,
  sha256         TEXT,
  file_data      BYTEA,
  uploaded_by    BIGINT REFERENCES users(id),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at     TIMESTAMPTZ,
  deleted_by     BIGINT REFERENCES users(id)
);
CREATE INDEX IF NOT EXISTS idx_hr_contracts_emp ON hr_contracts(employee_id);

-- ── 출퇴근 기록(원본 — 지우거나 고치지 않는다) ───────────────────────────
CREATE TABLE IF NOT EXISTS hr_punch_batches (
  id          BIGSERIAL PRIMARY KEY,
  file_name   TEXT,
  total_rows  INT NOT NULL DEFAULT 0,
  inserted    INT NOT NULL DEFAULT 0,
  duplicates  INT NOT NULL DEFAULT 0,
  unmatched   INT NOT NULL DEFAULT 0,
  date_from   DATE,
  date_to     DATE,
  created_by  BIGINT REFERENCES users(id),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS hr_punches (
  id          BIGSERIAL PRIMARY KEY,
  emp_no      TEXT NOT NULL,
  punched_at  TIMESTAMP NOT NULL,                       -- 멕시코 현지 시각(기기 시각 그대로)
  source      TEXT NOT NULL DEFAULT 'upload' CHECK (source IN ('upload','device')),
  batch_id    BIGINT REFERENCES hr_punch_batches(id),
  created_by  BIGINT REFERENCES users(id),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_hr_punches ON hr_punches(emp_no, punched_at);

-- ── 일별 보정(누락 타각·결근 인정·무급 휴가 등) — 사유 필수, 원본 기록은 그대로 ──
CREATE TABLE IF NOT EXISTS hr_day_overrides (
  id           BIGSERIAL PRIMARY KEY,
  employee_id  BIGINT NOT NULL REFERENCES hr_employees(id),
  work_date    DATE NOT NULL,
  kind         TEXT NOT NULL CHECK (kind IN ('times','present','absent','rest','permiso_con_goce','permiso_sin_goce','incapacidad')),
  in_time      TEXT,
  out_time     TEXT,
  note         TEXT NOT NULL,
  created_by   BIGINT REFERENCES users(id),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_by   BIGINT REFERENCES users(id),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_hr_day_overrides ON hr_day_overrides(employee_id, work_date);

-- ── 휴가 신청(전자결재 연결) ─────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS hr_leave_requests (
  id            BIGSERIAL PRIMARY KEY,
  employee_id   BIGINT NOT NULL REFERENCES hr_employees(id),
  leave_type    TEXT NOT NULL CHECK (leave_type IN ('vacaciones','permiso_con_goce','permiso_sin_goce')),
  start_date    DATE NOT NULL,
  end_date      DATE NOT NULL,
  days          NUMERIC(5,1) NOT NULL CHECK (days > 0),
  reason        TEXT,
  document_id   BIGINT REFERENCES approval_documents(id),
  created_by    BIGINT REFERENCES users(id),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  cancelled_at  TIMESTAMPTZ,
  cancelled_by  BIGINT REFERENCES users(id),
  CHECK (end_date >= start_date)
);
CREATE INDEX IF NOT EXISTS idx_hr_leave_emp ON hr_leave_requests(employee_id, start_date);
CREATE INDEX IF NOT EXISTS idx_hr_leave_doc ON hr_leave_requests(document_id);

-- ── 급여(주급) ───────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS hr_payroll_runs (
  id            BIGSERIAL PRIMARY KEY,
  period_start  DATE NOT NULL,
  period_end    DATE NOT NULL,
  pay_date      DATE NOT NULL,
  status        TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','confirmed')),
  document_id   BIGINT REFERENCES approval_documents(id),   -- 지급승인 문서(재기안은 parent_id 로 따라감)
  note          TEXT,
  created_by    BIGINT REFERENCES users(id),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  confirmed_at  TIMESTAMPTZ,
  confirmed_by  BIGINT REFERENCES users(id),
  deleted_at    TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_hr_payroll_runs_period ON hr_payroll_runs(period_start);

CREATE TABLE IF NOT EXISTS hr_payroll_lines (
  id              BIGSERIAL PRIMARY KEY,
  run_id          BIGINT NOT NULL REFERENCES hr_payroll_runs(id) ON DELETE CASCADE,
  employee_id     BIGINT NOT NULL REFERENCES hr_employees(id),
  daily_rate      NUMERIC(12,4) NOT NULL DEFAULT 0,
  days_employed   INT NOT NULL DEFAULT 0,
  workdays        INT NOT NULL DEFAULT 0,
  worked_days     INT NOT NULL DEFAULT 0,
  absent_days     INT NOT NULL DEFAULT 0,
  unpaid_days     INT NOT NULL DEFAULT 0,
  vacation_days   INT NOT NULL DEFAULT 0,
  paid_leave_days INT NOT NULL DEFAULT 0,
  holiday_days    INT NOT NULL DEFAULT 0,
  late_count      INT NOT NULL DEFAULT 0,
  late_minutes    INT NOT NULL DEFAULT 0,
  incomplete_days INT NOT NULL DEFAULT 0,
  ot_auto_hours   NUMERIC(6,2) NOT NULL DEFAULT 0,
  ot_hours        NUMERIC(6,2) NOT NULL DEFAULT 0,
  ot_manual       BOOLEAN NOT NULL DEFAULT false,
  base_pay        NUMERIC(12,2) NOT NULL DEFAULT 0,
  absence_ded     NUMERIC(12,2) NOT NULL DEFAULT 0,
  unpaid_ded      NUMERIC(12,2) NOT NULL DEFAULT 0,
  ot_pay          NUMERIC(12,2) NOT NULL DEFAULT 0,
  prima_vac       NUMERIC(12,2) NOT NULL DEFAULT 0,
  other_earn      NUMERIC(12,2) NOT NULL DEFAULT 0,
  other_earn_memo TEXT,
  gross           NUMERIC(12,2) NOT NULL DEFAULT 0,
  isr             NUMERIC(12,2),                         -- NULL = 아직 입력 안 함(확정 불가)
  imss            NUMERIC(12,2),
  other_ded       NUMERIC(12,2) NOT NULL DEFAULT 0,
  other_ded_memo  TEXT,
  net             NUMERIC(12,2) NOT NULL DEFAULT 0,
  detail          TEXT,                                  -- JSON: 일자별 판정
  updated_by      BIGINT REFERENCES users(id),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_hr_payroll_lines ON hr_payroll_lines(run_id, employee_id);
CREATE INDEX IF NOT EXISTS idx_hr_payroll_lines_emp ON hr_payroll_lines(employee_id);

-- ── 본인 급여 열람(RFC 재입력) 시도 기록 — 5회 실패 시 30분 잠금 ────────────
CREATE TABLE IF NOT EXISTS hr_unlock_attempts (
  id        BIGSERIAL PRIMARY KEY,
  user_id   BIGINT NOT NULL REFERENCES users(id),
  ok        BOOLEAN NOT NULL,
  ip        TEXT,
  at        TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_hr_unlock_user ON hr_unlock_attempts(user_id, at);

-- ── 전자결재 연동 ───────────────────────────────────────────────────────
--   no_amount = 금액 없는 결재(휴가신청): 0원 상신 허용 · 승인 즉시 집행 단계 없음 · 자금계획 반영 없음
ALTER TABLE approval_categories ADD COLUMN IF NOT EXISTS no_amount BOOLEAN NOT NULL DEFAULT false;

INSERT INTO approval_categories (name, sort_order)
SELECT '휴가신청', 96 WHERE NOT EXISTS (SELECT 1 FROM approval_categories WHERE name = '휴가신청');
UPDATE approval_categories SET no_amount = true WHERE name = '휴가신청' AND no_amount = false;

INSERT INTO approval_categories (name, sort_order)
SELECT '급여', 97 WHERE NOT EXISTS (SELECT 1 FROM approval_categories WHERE name = '급여');
UPDATE approval_categories ac SET fin_category_code = '6010'
 WHERE ac.name = '급여' AND ac.fin_category_code IS NULL
   AND EXISTS (SELECT 1 FROM categories c WHERE c.code = '6010');
