-- =====================================================================
-- Refatrix ERP · 0404_bizplan (2026-12-19)
-- 일정 › 사업계획 — 연도별 매출계획(영업사원 × 고객 × 품목 × 월) · 디렉터 목표 · 가정값
--   - 화면: refatrix-bizplan.html · API: src/routes/bizplanRoutes.js
--   - 할인율·외상일은 계획용 값 — customers 마스터는 바꾸지 않는다.
--   - 같은 연도에 같은 ERP 고객은 한 영업사원만(부분 유니크 인덱스).
-- =====================================================================

CREATE TABLE IF NOT EXISTS bizplan_plans (
  year          INT PRIMARY KEY,
  dir_total     NUMERIC(16,2) NOT NULL DEFAULT 0,          -- 디렉터 연간 목표(MXN, IVA 제외)
  dir_pct       JSONB NOT NULL DEFAULT '[]'::jsonb,         -- 월별 할당률 12개(%)
  rep_alloc     JSONB NOT NULL DEFAULT '{}'::jsonb,         -- {user_id: %} 영업사원별 할당률
  params        JSONB NOT NULL DEFAULT '{}'::jsonb,         -- 자금계획 가정값(고정비·변동비·원가율·안전재고·지급시점·기초현금·미수금)
  scenario      JSONB NOT NULL DEFAULT '{}'::jsonb,         -- 손익분기 시나리오(1월 매출·성장률·도달월·고객당 구매)
  confirmed_at  TIMESTAMPTZ,
  confirmed_by  BIGINT REFERENCES users(id),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_by    BIGINT REFERENCES users(id)
);

CREATE TABLE IF NOT EXISTS bizplan_reps (
  year     INT NOT NULL,
  user_id  BIGINT NOT NULL REFERENCES users(id),
  color    TEXT,
  sort     INT NOT NULL DEFAULT 0,
  PRIMARY KEY (year, user_id)
);

CREATE SEQUENCE IF NOT EXISTS bizplan_tmp_seq;

CREATE TABLE IF NOT EXISTS bizplan_customers (
  id           BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  year         INT NOT NULL,
  rep_id       BIGINT NOT NULL REFERENCES users(id),
  customer_id  BIGINT REFERENCES customers(id),            -- ERP 등록 고객
  tmp_no       INT,                                         -- 임시 신규고객 번호(전 영업사원 공통 일련번호)
  note         TEXT,                                        -- 신규고객 참고(상호·지역)
  level        TEXT,                                        -- Platino/Oro/Plata/Bronce/Otro (계획용)
  discount     NUMERIC(5,2) NOT NULL DEFAULT 0,             -- 계획용 할인율(%)
  pay_days     INT NOT NULL DEFAULT 0,                      -- 계획용 외상일
  items        JSONB NOT NULL DEFAULT '[]'::jsonb,          -- [{code, qty:[12], list?}]
  extra        JSONB NOT NULL DEFAULT '[0,0,0,0,0,0,0,0,0,0,0,0]'::jsonb,   -- 품목 외 추가 판매(월별 MXN)
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_by   BIGINT REFERENCES users(id),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_by   BIGINT REFERENCES users(id),
  deleted_at   TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_bizplan_customers_year ON bizplan_customers (year) WHERE deleted_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_bizplan_customer_year
  ON bizplan_customers (year, customer_id) WHERE customer_id IS NOT NULL AND deleted_at IS NULL;

DROP TRIGGER IF EXISTS trg_bizplan_customers_upd ON bizplan_customers;
CREATE TRIGGER trg_bizplan_customers_upd BEFORE UPDATE ON bizplan_customers
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- 2027 계획 참여 영업사원 기본값 (디렉터 결정 2026-12-19) — ERP 계정(login_id)이 있는 사람만, 화면에서 추가·삭제 가능
INSERT INTO bizplan_reps (year, user_id, color, sort)
SELECT 2027, u.id, v.color, v.ord
  FROM (VALUES ('oscar','#0058a3',0), ('palomino','#ffdb00',1), ('gabriel','#0a8a00',2), ('emmanuel','#cc0008',3),
               ('maria','#8c8c8c',4), ('dante','#7a3fd1',5), ('veronica','#f28c00',6)) AS v(login, color, ord)
  JOIN users u ON lower(u.login_id) = v.login AND u.deleted_at IS NULL
ON CONFLICT (year, user_id) DO NOTHING;
