-- =====================================================================
-- Refatrix ERP · 0372_cfdi_pdf_mail (2026-12-09)
--   CFDI 인쇄본(PDF)을 ERP 가 직접 만들고(Factura 58 양식) · ERP 가 메일로 보낸다.
--   · cfdi_settings: 인쇄본 표시 정보(발행자 표시명·주소·은행·문의 연락처·Clave SAT 설명) + 메일 발송 주소
--   · cfdi_documents: OC(고객 발주번호) · 견적번호 스냅샷 · 인쇄본 생성 시각
--   SMTP 접속 정보는 관리 › 외부 서비스 키(service_secrets, 암호화)에 둔다 — 여기 두지 않는다.
--   여러 번 돌려도 안전(idempotent).
-- =====================================================================

ALTER TABLE cfdi_settings ADD COLUMN IF NOT EXISTS issuer_display_name TEXT;
ALTER TABLE cfdi_settings ADD COLUMN IF NOT EXISTS issuer_address      TEXT;
ALTER TABLE cfdi_settings ADD COLUMN IF NOT EXISTS bank_name           TEXT;
ALTER TABLE cfdi_settings ADD COLUMN IF NOT EXISTS bank_account        TEXT;
ALTER TABLE cfdi_settings ADD COLUMN IF NOT EXISTS bank_clabe          TEXT;
ALTER TABLE cfdi_settings ADD COLUMN IF NOT EXISTS bank_beneficiary    TEXT;
ALTER TABLE cfdi_settings ADD COLUMN IF NOT EXISTS inquiry_label       TEXT;   -- 인쇄본 「Atención y dudas」 제목줄 (예: Facturación Refatrix)
ALTER TABLE cfdi_settings ADD COLUMN IF NOT EXISTS inquiry_whatsapp    TEXT;   -- 인보이스 문의 WhatsApp — QR(wa.me)로 인쇄
ALTER TABLE cfdi_settings ADD COLUMN IF NOT EXISTS inquiry_email       TEXT;   -- 인보이스 문의 메일 (WhatsApp 이 없으면 QR 은 mailto)
ALTER TABLE cfdi_settings ADD COLUMN IF NOT EXISTS sat_desc            JSONB;  -- {"25174203":"Junta de bola", …} 품목표 Clave SAT 아래 설명
ALTER TABLE cfdi_settings ADD COLUMN IF NOT EXISTS mail_from           TEXT;   -- 보내는 주소 (SMTP 계정이 허용하는 주소)
ALTER TABLE cfdi_settings ADD COLUMN IF NOT EXISTS mail_from_name      TEXT;   -- 보내는 이름
ALTER TABLE cfdi_settings ADD COLUMN IF NOT EXISTS mail_cc             TEXT;   -- 매 발송 참조(쉼표·세미콜론 구분)
ALTER TABLE cfdi_settings ADD COLUMN IF NOT EXISTS mail_bcc            TEXT;   -- 매 발송 숨은참조(사내 보관용)
ALTER TABLE cfdi_settings ADD COLUMN IF NOT EXISTS mail_reply_to       TEXT;   -- 고객이 「회신」하면 가는 주소

-- 지금 쓰는 Factura 58 양식의 값으로 채움(비어 있을 때만)
UPDATE cfdi_settings SET
  issuer_display_name = COALESCE(issuer_display_name, 'REFATRIX'),
  issuer_address      = COALESCE(issuer_address, 'Pedraplen 133 Nuevo centro urbano Apodaca Nuevo León México 66603'),
  bank_name           = COALESCE(bank_name, 'BBVA'),
  bank_account        = COALESCE(bank_account, '0119511938'),
  bank_clabe          = COALESCE(bank_clabe, '012580001195119384'),
  bank_beneficiary    = COALESCE(bank_beneficiary, 'Refatrix S de RL de CV'),
  inquiry_label       = COALESCE(inquiry_label, 'Facturación Refatrix'),
  mail_from_name      = COALESCE(mail_from_name, 'Refatrix Facturación'),
  sat_desc            = COALESCE(sat_desc, '{"25174203":"Junta de bola","25172000":"Componentes de sistema de suspensión","25172013":"Brazo de control de automóvil"}'::jsonb)
WHERE id = 1;

ALTER TABLE cfdi_documents ADD COLUMN IF NOT EXISTS customer_po   TEXT;          -- OC: 고객 발주번호(발행 창에서 입력 · 견적의 customer_po_no 가 기본값)
ALTER TABLE cfdi_documents ADD COLUMN IF NOT EXISTS quote_no      TEXT;          -- OC: 매출의 원 견적번호 스냅샷
ALTER TABLE cfdi_documents ADD COLUMN IF NOT EXISTS pdf_built_at  TIMESTAMPTZ;   -- ERP 인쇄본을 만든 시각
ALTER TABLE cfdi_documents ADD COLUMN IF NOT EXISTS email_error   TEXT;          -- 마지막 메일 발송 실패 사유
