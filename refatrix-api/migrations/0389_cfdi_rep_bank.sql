-- 0389 · 2026-12-15 · REP(Complemento de pago) 은행 정보 — Contpaqi REP 와 같게 CtaOrdenante·CtaBeneficiario·RFC 은행 넣기
--   accounts: Refatrix 입금 계좌의 은행 RFC · 계좌번호(CLABE) → RfcEmisorCtaBen · CtaBeneficiario
--   sales_payments: 고객이 보낸 계좌(CLABE·카드) · 은행 RFC · 운영번호 → RfcEmisorCtaOrd · CtaOrdenante · NumOperacion
ALTER TABLE accounts      ADD COLUMN IF NOT EXISTS bank_rfc   TEXT;
ALTER TABLE accounts      ADD COLUMN IF NOT EXISTS bank_clabe TEXT;
ALTER TABLE sales_payments ADD COLUMN IF NOT EXISTS src_bank_rfc TEXT;
ALTER TABLE sales_payments ADD COLUMN IF NOT EXISTS src_account  TEXT;
ALTER TABLE sales_payments ADD COLUMN IF NOT EXISTS operation_no TEXT;
