-- =====================================================================
-- Refatrix ERP · 0371_cfdi  (2026-12-08)
--   CFDI 4.0 발행 — PAC = FiscalAPI (REST)
--   1단계: Ingreso(판매) 발행 · 취소 · Egreso(Nota de crédito) · Pago(REP 2.0)
--
--   · 발행자(Emisor) CSD(.cer/.key·비밀번호)는 ERP 에 저장하지 않는다 — FiscalAPI 대시보드에 등록하고
--     ERP 는 그 발행자 ID(cfdi_settings.issuer_id)만 보낸다.
--   · API Key·Tenant·환경(test/live)은 관리 › 외부 서비스 키(service_secrets)에 둔다.
--   · SAT 취소가 확정돼도 매출·재고·AR 은 자동으로 되돌리지 않는다(삭제요청 → 디렉터 승인 그대로).
-- =====================================================================

-- 1) 고객 세무정보 (CFDI 4.0 수신자 필수 항목) ------------------------
ALTER TABLE customers ADD COLUMN IF NOT EXISTS fiscal_name        TEXT;          -- SAT 등록 Razón social (회사형태 제외)
ALTER TABLE customers ADD COLUMN IF NOT EXISTS tax_regime         TEXT;          -- c_RegimenFiscal 3자리 (601·612·626…)
ALTER TABLE customers ADD COLUMN IF NOT EXISTS fiscal_zip         TEXT;          -- 도미실리오 피스칼 CP 5자리
ALTER TABLE customers ADD COLUMN IF NOT EXISTS cfdi_use           TEXT;          -- 기본 Uso CFDI (비면 G01)
ALTER TABLE customers ADD COLUMN IF NOT EXISTS cfdi_email         TEXT;          -- CFDI XML·PDF 받는 메일
ALTER TABLE customers ADD COLUMN IF NOT EXISTS fiscal_updated_at  TIMESTAMPTZ;
ALTER TABLE customers ADD COLUMN IF NOT EXISTS fiscal_updated_by  BIGINT REFERENCES users(id);

-- 2) 제품 단위 (ClaveUnidad) — Clave SAT(ClaveProdServ)는 기존 products.sat_code -------------
ALTER TABLE products ADD COLUMN IF NOT EXISTS sat_unit TEXT;                       -- 비면 설정 기본값(H87 Pieza)

-- 3) 입금 계좌 → REP FormaDePagoP (03 이체 · 01 현금 …) -------------------
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS cfdi_payment_form TEXT;

-- 4) 발행 설정 (1행) ---------------------------------------------------
CREATE TABLE IF NOT EXISTS cfdi_settings (
  id               INT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  issuer_id        TEXT,                              -- FiscalAPI 발행자(Persona) ID
  issuer_rfc       TEXT,                              -- 표시·점검용 스냅샷
  issuer_name      TEXT,
  issuer_regime    TEXT,
  expedition_zip   TEXT,                              -- LugarExpedicion — 몬테레이 본사 CP
  serie_i          TEXT NOT NULL DEFAULT 'R',
  serie_e          TEXT NOT NULL DEFAULT 'NC',
  serie_p          TEXT NOT NULL DEFAULT 'P',
  next_folio_i     BIGINT NOT NULL DEFAULT 1,
  next_folio_e     BIGINT NOT NULL DEFAULT 1,
  next_folio_p     BIGINT NOT NULL DEFAULT 1,
  default_unit     TEXT NOT NULL DEFAULT 'H87',
  nc_payment_form  TEXT NOT NULL DEFAULT '15',        -- Egreso 기본 FormaPago (15 Condonación)
  nc_item_code     TEXT NOT NULL DEFAULT '84111506',  -- Egreso 품목 ClaveProdServ
  auto_email       BOOLEAN NOT NULL DEFAULT true,
  go_live_date     DATE,                              -- 이 날짜 이후 매출만 「미발행」 목록에 올림
  updated_by       BIGINT REFERENCES users(id),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);
INSERT INTO cfdi_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

-- 5) 발행 문서 (I 판매 · E 나타 크레디토 · P REP) ----------------------------
CREATE TABLE IF NOT EXISTS cfdi_documents (
  id                   BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  kind                 TEXT NOT NULL CHECK (kind IN ('I','E','P')),
  sales_invoice_id     BIGINT REFERENCES sales_invoices(id),
  nota_credito_id      BIGINT REFERENCES notas_credito(id),
  payment_id           BIGINT,                         -- sales_payments.id (FK 없음: 취소된 REP 뒤 입금 삭제 허용)
  customer_id          BIGINT REFERENCES customers(id),
  replaces_id          BIGINT REFERENCES cfdi_documents(id),   -- 사유 01 대체 발행일 때 원본(I)
  related_id           BIGINT REFERENCES cfdi_documents(id),   -- Egreso 가 관련된 원 인보이스(I)
  env                  TEXT NOT NULL DEFAULT 'test' CHECK (env IN ('test','live')),
  status               TEXT NOT NULL DEFAULT 'pending'
                       CHECK (status IN ('pending','stamped','error','cancel_requested','cancelled','cancel_rejected')),
  idem_key             TEXT NOT NULL UNIQUE,           -- FiscalAPI Idempotency-Key
  fiscalapi_id         TEXT,
  uuid                 TEXT,
  serie                TEXT,
  folio                TEXT,
  subtotal_mxn         NUMERIC(15,2),
  iva_mxn              NUMERIC(15,2),
  total_mxn            NUMERIC(15,2),
  payment_method       TEXT,                           -- PUE | PPD (P 는 NULL)
  payment_form         TEXT,                           -- c_FormaPago
  cfdi_use             TEXT,
  recipient_rfc        TEXT,
  recipient_name       TEXT,
  request_json         JSONB,                          -- 보낸 그대로(재시도 시 같은 본문 재전송)
  response_json        JSONB,
  error_code           TEXT,
  error_msg            TEXT,
  total_mismatch       BOOLEAN NOT NULL DEFAULT false, -- PAC 총액 ≠ ERP 총액
  email_to             TEXT,
  emailed_at           TIMESTAMPTZ,
  stamped_at           TIMESTAMPTZ,
  stamped_by           BIGINT REFERENCES users(id),
  cancel_reason        TEXT,                           -- 01·02·03·04
  replacement_uuid     TEXT,
  cancel_requested_at  TIMESTAMPTZ,
  cancel_requested_by  BIGINT REFERENCES users(id),
  cancelled_at         TIMESTAMPTZ,
  sat_status           TEXT,                           -- 마지막 SAT 상태 조회 결과(원문)
  sat_checked_at       TIMESTAMPTZ,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_by           BIGINT REFERENCES users(id)
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_cfdi_uuid ON cfdi_documents (upper(uuid)) WHERE uuid IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_cfdi_invoice ON cfdi_documents (sales_invoice_id);
CREATE INDEX IF NOT EXISTS idx_cfdi_nc      ON cfdi_documents (nota_credito_id);
CREATE INDEX IF NOT EXISTS idx_cfdi_payment ON cfdi_documents (payment_id);
CREATE INDEX IF NOT EXISTS idx_cfdi_status  ON cfdi_documents (status, kind);
CREATE INDEX IF NOT EXISTS idx_cfdi_created ON cfdi_documents (created_at);
CREATE INDEX IF NOT EXISTS idx_cfdi_related ON cfdi_documents (related_id);

-- 6) REP 상세 — 한 REP(입금 1건)에 묶인 인보이스별 줄 ------------------------
CREATE TABLE IF NOT EXISTS cfdi_payment_docs (
  id                BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  cfdi_id           BIGINT NOT NULL REFERENCES cfdi_documents(id) ON DELETE CASCADE,
  invoice_cfdi_id   BIGINT NOT NULL REFERENCES cfdi_documents(id),   -- 결제된 I 문서
  sales_invoice_id  BIGINT,
  payment_id        BIGINT,
  allocation_ids    BIGINT[] NOT NULL DEFAULT '{}',                    -- sales_payment_allocations.id (FK 없음)
  partiality        INT NOT NULL,
  prev_balance      NUMERIC(15,2) NOT NULL,
  amount            NUMERIC(15,2) NOT NULL,
  remaining         NUMERIC(15,2) NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_cfdi_pd_cfdi    ON cfdi_payment_docs (cfdi_id);
CREATE INDEX IF NOT EXISTS idx_cfdi_pd_inv     ON cfdi_payment_docs (invoice_cfdi_id);
CREATE INDEX IF NOT EXISTS idx_cfdi_pd_payment ON cfdi_payment_docs (payment_id);

-- 7) XML · PDF · 취소 접수증 ---------------------------------------------
CREATE TABLE IF NOT EXISTS cfdi_files (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  cfdi_id     BIGINT NOT NULL REFERENCES cfdi_documents(id) ON DELETE CASCADE,
  file_kind   TEXT NOT NULL CHECK (file_kind IN ('xml','pdf','ack')),
  file_name   TEXT,
  mime_type   TEXT,
  file_data   TEXT NOT NULL,                     -- data URL(base64) — 기존 첨부와 같은 방식
  file_size   BIGINT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_cfdi_files ON cfdi_files (cfdi_id, file_kind);
