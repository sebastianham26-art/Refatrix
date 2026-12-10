-- 0382 · 2026-12-10 · Sebastian 요청: 발행 내역의 시험(test) 발행 R- 문서 삭제
--   대상: env='test' AND serie='R' (FiscalAPI 시험 환경 문서만 · 운영(live)·SAT 다운로드분은 그대로)
--   그 시험 R 문서를 가리키는 다른 시험 문서(시험 REP·NC)도 함께 지운다(외래키 때문에 남길 수 없음)
--   지우기 전 문서 행은 cfdi_documents_deleted 에 보관(기록용 · XML/PDF 파일은 보관 안 함)
CREATE TABLE IF NOT EXISTS cfdi_documents_deleted (LIKE cfdi_documents);
ALTER TABLE cfdi_documents_deleted ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;
ALTER TABLE cfdi_documents_deleted ADD COLUMN IF NOT EXISTS deleted_reason TEXT;

CREATE TEMP TABLE _del_r ON COMMIT DROP AS
  SELECT id FROM cfdi_documents WHERE env='test' AND upper(COALESCE(serie,''))='R';
-- 시험 R 문서에 기대는 시험 문서(REP · NC · 대체 발행)도 대상에
INSERT INTO _del_r
  SELECT d.id FROM cfdi_documents d
   WHERE d.env='test' AND d.id NOT IN (SELECT id FROM _del_r)
     AND (d.related_id IN (SELECT id FROM _del_r) OR d.replaces_id IN (SELECT id FROM _del_r)
          OR d.id IN (SELECT pd.cfdi_id FROM cfdi_payment_docs pd WHERE pd.invoice_cfdi_id IN (SELECT id FROM _del_r)));
-- 운영 문서가 시험 문서를 가리키면 그 연결만 끊는다(운영 문서는 지우지 않음)
UPDATE cfdi_documents SET replaces_id=NULL WHERE replaces_id IN (SELECT id FROM _del_r) AND id NOT IN (SELECT id FROM _del_r);
UPDATE cfdi_documents SET related_id=NULL  WHERE related_id  IN (SELECT id FROM _del_r) AND id NOT IN (SELECT id FROM _del_r);

INSERT INTO cfdi_documents_deleted
  SELECT d.*, now(), 'test R- 삭제 (0382)' FROM cfdi_documents d WHERE d.id IN (SELECT id FROM _del_r);
DELETE FROM cfdi_payment_docs WHERE invoice_cfdi_id IN (SELECT id FROM _del_r) OR cfdi_id IN (SELECT id FROM _del_r);
UPDATE cfdi_documents SET replaces_id=NULL, related_id=NULL WHERE id IN (SELECT id FROM _del_r);
DELETE FROM cfdi_documents WHERE id IN (SELECT id FROM _del_r);   -- cfdi_files · cfdi_doc_invoices 는 CASCADE
