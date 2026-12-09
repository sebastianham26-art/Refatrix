-- =====================================================================
-- Refatrix ERP · 0374_sat_issued (2026-12-09)
--   Refatrix 가 「발행한」 CFDI(Contpaqi·Aspel 등 ERP 밖 발행분 포함)를 SAT Descarga Masiva 로 내려받아
--   매출에 연결 → 「인보이스 출력」·발행 내역에서 ERP 양식으로 보기 (Sebastian 2026-12-09).
--   · cfdi_documents.source : 'erp'(ERP 가 FiscalAPI 로 발행) · 'fiscalapi'(FiscalAPI 대시보드 발행분 UUID 로 가져옴) · 'sat'(SAT 에서 내려받음)
--     'sat' 문서는 보기·출력·메일만 — REP·NC(Egreso)·취소는 발행한 프로그램(Contpaqi 등)에서 (2026-12-08 결정)
--   · cfdi_issued_unmatched : 자동 연결하지 못한 발행 XML(후보 매출 목록 · 손으로 연결/무시)
--   여러 번 돌려도 안전(idempotent).
-- =====================================================================

ALTER TABLE cfdi_documents ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT 'erp';

ALTER TABLE sat_fiel ADD COLUMN IF NOT EXISTS issued_enabled BOOLEAN NOT NULL DEFAULT TRUE;   -- 발행분도 매일 자동

CREATE TABLE IF NOT EXISTS cfdi_issued_unmatched (
  id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  uuid                TEXT NOT NULL UNIQUE,
  receiver_rfc        TEXT,
  receiver_name       TEXT,
  serie               TEXT,
  folio               TEXT,
  fecha               TIMESTAMP,
  total               NUMERIC(14,2),
  moneda              TEXT,
  metodo_pago         TEXT,
  xml                 TEXT NOT NULL,
  reason              TEXT,                         -- no_candidate | many_candidates
  candidates          BIGINT[] NOT NULL DEFAULT '{}',
  request_id          BIGINT REFERENCES sat_dl_requests(id) ON DELETE SET NULL,
  resolved_invoice_id BIGINT REFERENCES sales_invoices(id),
  resolved_by         BIGINT REFERENCES users(id),
  resolved_at         TIMESTAMPTZ,
  ignored             BOOLEAN NOT NULL DEFAULT FALSE,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS cfdi_issued_unmatched_open_idx ON cfdi_issued_unmatched (fecha DESC) WHERE resolved_invoice_id IS NULL AND NOT ignored;
