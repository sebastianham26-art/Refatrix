-- =====================================================================
-- 0378 · ERP 발행 시 매출 SAT 번호·Folio 자동 입력 끄기 + 시험 발행으로 채워진 번호 되돌리기 (2026-12-10, Sebastian)
--   지금 절차: ERP 매출 확정 → Contpaqi 발행·타임브라도 → SAT 번호·Folio 를 ERP 에 손으로 입력.
--   FiscalAPI 발행은 아직 실제로 쓰지 않음(시험) → 발행해도 매출 SAT 번호·Folio 를 건드리지 않는다.
--   · cfdi_settings.auto_fill_sat_no : 켜면(그리고 live 발행일 때만) 예전처럼 자동 입력. 기본 꺼짐 — 실제 발행을 시작할 때 켬.
--   · ERP 가 발행한 CFDI(source='erp') 의 UUID 가 매출 SAT 번호에 들어가 있으면 비움(Folio 도 그 발행 번호면 비움).
--     되돌린 값은 sales_invoice_satno_reset 에 남긴다. 여러 번 돌려도 안전.
-- =====================================================================
ALTER TABLE cfdi_settings ADD COLUMN IF NOT EXISTS auto_fill_sat_no BOOLEAN NOT NULL DEFAULT FALSE;

CREATE TABLE IF NOT EXISTS sales_invoice_satno_reset (
  id               BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  sales_invoice_id BIGINT NOT NULL REFERENCES sales_invoices(id),
  cfdi_id          BIGINT,
  cfdi_env         TEXT,
  old_sat_no       TEXT,
  old_folio_no     TEXT,
  reset_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);

WITH hit AS (
  SELECT DISTINCT ON (s.id) s.id, s.sat_no, s.folio_no, d.id AS cfdi_id, d.env,
         (COALESCE(d.serie,'') || '-' || COALESCE(d.folio,'')) AS doc_folio
    FROM sales_invoices s
    JOIN cfdi_documents d ON d.kind='I' AND d.source='erp' AND d.uuid IS NOT NULL AND upper(trim(s.sat_no)) = upper(d.uuid)
   ORDER BY s.id, d.id DESC
), logged AS (
  INSERT INTO sales_invoice_satno_reset (sales_invoice_id, cfdi_id, cfdi_env, old_sat_no, old_folio_no)
  SELECT id, cfdi_id, env, sat_no, folio_no FROM hit RETURNING sales_invoice_id
)
UPDATE sales_invoices s
   SET sat_no = NULL,
       folio_no = CASE WHEN s.folio_no = h.doc_folio THEN NULL ELSE s.folio_no END,
       sat_entered_at = NULL
  FROM hit h
 WHERE s.id = h.id AND s.id IN (SELECT sales_invoice_id FROM logged);
