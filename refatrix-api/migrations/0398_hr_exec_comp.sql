-- 0398 · 인사 › 🔒 임원 보수(디렉터 본인 급여·학비·주택보조·아기날도) — Sebastian 2026-12-18
--   디렉터 + 디렉터가 지정한 사람만 볼 수 있음(인사 담당 hr_admin 도 기본은 못 봄) · 미래자금계획에는 올리지 않음
CREATE TABLE IF NOT EXISTS hr_exec_comp_settings (
  id              INT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  recipient_name  TEXT,
  start_date      DATE,                    -- 입사일(아기날도 재직일)
  agui_days       NUMERIC(5,2) NOT NULL DEFAULT 15,
  agui_md         TEXT NOT NULL DEFAULT '12-17',   -- 아기날도 지급일(월-일)
  viewer_ids      BIGINT[] NOT NULL DEFAULT '{}',  -- 디렉터 외 열람 허용 사용자
  updated_by      BIGINT,
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
INSERT INTO hr_exec_comp_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

-- 보수 항목 — 급여(월 실수령 고정액) · 학비(자녀별) · 주택보조 · 기타 · 통화·주기 항목마다
CREATE TABLE IF NOT EXISTS hr_exec_comp_items (
  id           BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  kind         TEXT NOT NULL CHECK (kind IN ('salary','tuition','housing','other')),
  label        TEXT NOT NULL,
  child_name   TEXT,
  currency     TEXT NOT NULL DEFAULT 'MXN' CHECK (currency IN ('MXN','USD','KRW')),
  amount       NUMERIC(14,2) NOT NULL CHECK (amount >= 0),
  freq         TEXT NOT NULL DEFAULT 'monthly' CHECK (freq IN ('monthly','bimonthly','quarterly','semiannual','annual','once')),
  start_month  TEXT NOT NULL CHECK (start_month ~ '^\d{4}-\d{2}$'),
  end_month    TEXT CHECK (end_month IS NULL OR end_month ~ '^\d{4}-\d{2}$'),
  note         TEXT,
  deleted_at   TIMESTAMPTZ,
  created_by   BIGINT,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 지급 기록 — 항목 × 월(아기날도는 item_id NULL · kind 'aguinaldo')
CREATE TABLE IF NOT EXISTS hr_exec_comp_payments (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  item_id     BIGINT REFERENCES hr_exec_comp_items(id),
  kind        TEXT NOT NULL DEFAULT 'item' CHECK (kind IN ('item','aguinaldo')),
  period      TEXT NOT NULL CHECK (period ~ '^\d{4}-\d{2}$'),
  amount      NUMERIC(14,2) NOT NULL,
  currency    TEXT NOT NULL DEFAULT 'MXN',
  fx_mxn      NUMERIC(15,6) NOT NULL DEFAULT 1,     -- 1 통화 = ? MXN (기록 당시)
  amount_mxn  NUMERIC(14,2) NOT NULL,
  paid_date   DATE NOT NULL,
  note        TEXT,
  created_by  BIGINT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_hr_exec_comp_pay ON hr_exec_comp_payments (COALESCE(item_id, 0), kind, period);
