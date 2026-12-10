-- =====================================================================
-- 0379 · SAT 에서 가져온 발행분(Contpaqi 등)을 매출에 연결하면 매출 SAT 번호·No. de Folio 를 그 인보이스 값으로 채움 (2026-12-10, Sebastian)
--   · 채우는 조건: 칸이 비었거나 TMP- 이거나 ERP 시험 발행 번호일 때만(손으로 넣은 다른 번호는 그대로)
--   · 무엇을 채웠는지 기록 → 연결 취소하면 그 값만 다시 비움
--   실제 채우기는 서버(cfdiService.fillSalesFromSatDoc)가 연결할 때 · 이미 연결된 건은 수집 주기(runCycle)에서 한 번.
-- =====================================================================
ALTER TABLE cfdi_doc_invoices ADD COLUMN IF NOT EXISTS filled_sat_no   BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE cfdi_doc_invoices ADD COLUMN IF NOT EXISTS filled_folio_no BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE cfdi_doc_invoices ADD COLUMN IF NOT EXISTS fill_checked    BOOLEAN NOT NULL DEFAULT FALSE;
