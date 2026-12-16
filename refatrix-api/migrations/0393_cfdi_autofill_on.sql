-- 0393 · 2026-12-16 · Sebastian 요청: ERP(FiscalAPI) 실제 발행 시작 → 매출 SAT 번호·Folio 자동 입력 켬
--   발행(Vigente)되면 매출확정의 SAT 번호 = CFDI UUID, Folio = Serie-Folio(예: R-16) 로 자동 저장(0378 에서 꺼 두었던 설정)
UPDATE cfdi_settings SET auto_fill_sat_no = TRUE WHERE id = 1;

-- 이미 ERP 에서 실제 발행했지만 번호가 비어 있거나 임시(TMP-)인 매출은 지금 채운다(손으로 넣은 다른 번호는 건드리지 않음)
UPDATE sales_invoices si
   SET sat_no = d.uuid,
       folio_no = CASE WHEN COALESCE(btrim(si.folio_no),'') = '' THEN concat_ws('-', NULLIF(d.serie,''), d.folio) ELSE si.folio_no END,
       sat_entered_at = COALESCE(si.sat_entered_at, d.stamped_at, now())
  FROM cfdi_documents d
 WHERE d.kind = 'I' AND d.env = 'live' AND d.status = 'stamped' AND COALESCE(d.source,'erp') <> 'sat'
   AND d.uuid IS NOT NULL AND d.sales_invoice_id = si.id AND si.deleted_at IS NULL
   AND (COALESCE(btrim(si.sat_no),'') = '' OR si.sat_no LIKE 'TMP-%');
-- 번호는 있는데 Folio 만 빈 경우
UPDATE sales_invoices si
   SET folio_no = concat_ws('-', NULLIF(d.serie,''), d.folio)
  FROM cfdi_documents d
 WHERE d.kind = 'I' AND d.env = 'live' AND d.status = 'stamped' AND COALESCE(d.source,'erp') <> 'sat'
   AND d.sales_invoice_id = si.id AND si.deleted_at IS NULL
   AND upper(si.sat_no) = upper(d.uuid) AND COALESCE(btrim(si.folio_no),'') = '';
