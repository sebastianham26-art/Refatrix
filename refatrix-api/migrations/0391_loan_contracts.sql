-- =====================================================================
-- Refatrix ERP · 0391_loan_contracts  (2026-12-15 디렉터 요청)
--   차입 계약 = 차입금 계획. 재무 › 「차입금」 탭에서 양식(①~㉑)을 채우고 「발행」을 누르면
--     ① 계약 기록(번호 MUT-연도-순번) ② 재무 일정(예정 거래: 입금 · 이자 · 원금 상환) ③ 계약서 PDF(영문·국문 또는 스페인어)
--   가 한 번에 만들어진다. 예정 거래는 「예정 내역」에서 실적 처리한다.
--   · loan_parties   : 대여자 정보(한 번 넣으면 다음부터 자동)
--   · loan_settings  : Refatrix 서명자·기본값
--   · loan_contracts : 계약(조건 전부)
--   · loan_schedule  : 계약이 만든 일정 행 ↔ 거래(transactions) 연결
--   과거 「기타수입」 등으로 들어간 차입금 재분류는 transactions(move_type·move_meta)만 쓴다.
--   멱등: IF NOT EXISTS · ON CONFLICT.
-- =====================================================================

CREATE TABLE IF NOT EXISTS loan_parties (
  id           BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name         TEXT NOT NULL,                          -- ②
  person_type  TEXT NOT NULL DEFAULT 'PM' CHECK (person_type IN ('PF','PM')),   -- 개인 / 법인
  country      TEXT,                                   -- ③ 설립국(법인) · 국적(개인)
  reg_no       TEXT,                                   -- ③ 법인(사업자)등록번호 · 외국 납세번호
  rfc          TEXT,                                   -- 멕시코 RFC(있을 때)
  address      TEXT,                                   -- ④
  rep_name     TEXT,                                   -- ⑤ 대표자
  rep_title    TEXT,                                   -- ⑤ 직위
  repay_account TEXT,                                  -- ㉑ 상환받을 계좌(은행·계좌번호·SWIFT)
  email        TEXT,
  updated_by   BIGINT REFERENCES users(id),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_loan_parties_name ON loan_parties (lower(name));

CREATE TABLE IF NOT EXISTS loan_settings (
  id                 INT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  borrower_rep       TEXT,                                  -- ⑨ Refatrix 서명자
  borrower_rep_title TEXT NOT NULL DEFAULT 'President',
  default_rate       NUMERIC(6,3) NOT NULL DEFAULT 6.000,   -- ⑬ 연 %
  default_years      INT NOT NULL DEFAULT 1,
  default_interest   TEXT NOT NULL DEFAULT 'annual',
  sign_place         TEXT NOT NULL DEFAULT 'Monterrey, Nuevo León, Mexico',   -- ⑳
  updated_by         BIGINT REFERENCES users(id),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);
INSERT INTO loan_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS loan_contracts (
  id               BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  contract_no      TEXT NOT NULL UNIQUE,
  lang             TEXT NOT NULL DEFAULT 'en_ko' CHECK (lang IN ('en_ko','es')),
  status           TEXT NOT NULL DEFAULT 'issued' CHECK (status IN ('issued','cancelled')),
  party_id         BIGINT REFERENCES loan_parties(id),
  txn_id           BIGINT REFERENCES transactions(id),      -- 대부금 입금 거래(예정 또는 실적)
  account_id       BIGINT REFERENCES accounts(id),          -- ⑫ 받는 계좌 = 이자·원금 나가는 계좌
  borrower_account_text TEXT,                               -- ⑫ 계좌 상세(은행·계좌번호·SWIFT)
  amount           NUMERIC(16,2) NOT NULL,                  -- ⑩
  currency         TEXT NOT NULL DEFAULT 'MXN',
  rate_pct         NUMERIC(6,3) NOT NULL,                   -- ⑬
  agreement_date   DATE NOT NULL,                           -- ①
  disburse_date    DATE NOT NULL,                           -- ⑪
  term_start       DATE NOT NULL,                           -- ⑭
  maturity_date    DATE NOT NULL,                           -- ⑭
  interest_schedule TEXT NOT NULL DEFAULT 'annual'
                   CHECK (interest_schedule IN ('maturity','monthly','quarterly','semiannual','annual')),   -- ⑮
  repayment        TEXT NOT NULL DEFAULT 'bullet' CHECK (repayment IN ('bullet','installments')),          -- ⑯
  default_rate_pct NUMERIC(6,3),                            -- ⑰
  governing_law_en TEXT, governing_law_ko TEXT,             -- ⑱
  forum_en         TEXT, forum_ko TEXT,                     -- ⑲
  sign_place       TEXT,                                    -- ⑳
  lender_repay_account TEXT,                                -- ㉑
  file_id          BIGINT,                                  -- transaction_files.id (최근 PDF)
  snapshot         JSONB,                                   -- 인쇄에 쓴 당사자·회사 정보
  created_by       BIGINT REFERENCES users(id),
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  cancelled_at     TIMESTAMPTZ,
  cancelled_by     BIGINT REFERENCES users(id)
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_loan_contracts_txn_live ON loan_contracts (txn_id) WHERE status='issued' AND txn_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_loan_contracts_party ON loan_contracts (party_id);

CREATE TABLE IF NOT EXISTS loan_schedule (
  id           BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  contract_id  BIGINT NOT NULL REFERENCES loan_contracts(id),
  seq          INT NOT NULL,
  kind         TEXT NOT NULL CHECK (kind IN ('disburse','interest','principal')),
  due_date     DATE NOT NULL,
  amount       NUMERIC(16,2) NOT NULL,
  txn_id       BIGINT REFERENCES transactions(id),
  UNIQUE (contract_id, seq)
);
CREATE INDEX IF NOT EXISTS idx_loan_schedule_txn ON loan_schedule (txn_id);
