-- =====================================================================
-- 0376 · SAT 에서 가져온 발행분 1건 ↔ 매출 여러 건 연결 · 연결 취소
--   · cfdi_doc_invoices : CFDI 문서에 묶인 매출(대표 매출 = cfdi_documents.sales_invoice_id 도 포함)
--   · cfdi_issued_unmatched.no_auto : 손으로 연결 취소한 건은 다시 받아도 자동 연결하지 않음
--   여러 번 돌려도 안전(idempotent).
-- =====================================================================
CREATE TABLE IF NOT EXISTS cfdi_doc_invoices (
  cfdi_id          BIGINT NOT NULL REFERENCES cfdi_documents(id) ON DELETE CASCADE,
  sales_invoice_id BIGINT NOT NULL REFERENCES sales_invoices(id),
  PRIMARY KEY (cfdi_id, sales_invoice_id)
);
CREATE INDEX IF NOT EXISTS cfdi_doc_invoices_inv_idx ON cfdi_doc_invoices (sales_invoice_id);
INSERT INTO cfdi_doc_invoices (cfdi_id, sales_invoice_id)
  SELECT id, sales_invoice_id FROM cfdi_documents WHERE source='sat' AND sales_invoice_id IS NOT NULL
ON CONFLICT DO NOTHING;
ALTER TABLE cfdi_issued_unmatched ADD COLUMN IF NOT EXISTS no_auto BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE cfdi_issued_unmatched ADD COLUMN IF NOT EXISTS resolved_invoice_ids BIGINT[] NOT NULL DEFAULT '{}';
