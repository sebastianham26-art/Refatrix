-- =====================================================================
-- Refatrix ERP · 0414_quote_promo  (2026-12-31 · 디렉터 결정)
--   판촉물(promocional 머천다이즈) 견적 — 포장·기록·재고 차감은 하되 매출·수금은 만들지 않는다.
--   · quotes.is_promo            : 견적 단계의 「🎁 판촉물(비매출)」 체크
--   · quotes.status 'promo_issued': 판촉 출고 확정(매출 전환의 자리). 인보이스 없음.
--   · promo_issue_lines          : 고객별 판촉물 출고 원장(취소해도 지우지 않고 reversed_at)
--   · product_rack_moves.reason  : 'promo' / 'promo_reverse' 추가
--   ※ migrate.js 가 파일마다 트랜잭션으로 감싸므로 여기선 트랜잭션 구문을 넣지 않는다. 여러 번 실행해도 안전.
-- =====================================================================
ALTER TABLE quotes ADD COLUMN IF NOT EXISTS is_promo        BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE quotes ADD COLUMN IF NOT EXISTS promo_issued_at TIMESTAMPTZ;
ALTER TABLE quotes ADD COLUMN IF NOT EXISTS promo_issued_by BIGINT REFERENCES users(id);
ALTER TABLE quotes ADD COLUMN IF NOT EXISTS promo_issue_date DATE;

ALTER TABLE quotes DROP CONSTRAINT IF EXISTS quotes_status_check;
ALTER TABLE quotes ADD CONSTRAINT quotes_status_check
  CHECK (status IN ('draft','confirmed','converted','cancelled','delete_pending','pricelist','expired','promo_issued'));

CREATE INDEX IF NOT EXISTS idx_quotes_promo ON quotes (quote_date) WHERE is_promo;

CREATE TABLE IF NOT EXISTS promo_issue_lines (
  id               BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  quote_id         BIGINT REFERENCES quotes(id),             -- 견적 없이 등록됐던 과거 매출을 옮긴 건은 NULL
  customer_id      BIGINT REFERENCES customers(id),
  product_id       BIGINT NOT NULL REFERENCES products(id),
  qty              NUMERIC(15,3) NOT NULL CHECK (qty > 0),
  unit_cost_mxn    NUMERIC(15,2),                            -- 출고 시점 평균원가(없으면 NULL)
  issued_on        DATE NOT NULL,
  source           TEXT NOT NULL DEFAULT 'issue' CHECK (source IN ('issue','moved')),  -- moved = 과거 0원 매출에서 옮김
  from_invoice_id  BIGINT REFERENCES sales_invoices(id),     -- moved 일 때 원래 인보이스
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_by       BIGINT REFERENCES users(id),
  reversed_at      TIMESTAMPTZ,
  reversed_by      BIGINT REFERENCES users(id),
  reverse_reason   TEXT
);
CREATE INDEX IF NOT EXISTS idx_pil_date  ON promo_issue_lines (issued_on);
CREATE INDEX IF NOT EXISTS idx_pil_quote ON promo_issue_lines (quote_id);
CREATE INDEX IF NOT EXISTS idx_pil_cust  ON promo_issue_lines (customer_id);
CREATE INDEX IF NOT EXISTS idx_pil_prod  ON promo_issue_lines (product_id);

DO $$
BEGIN
  IF to_regclass('product_rack_moves') IS NOT NULL THEN
    ALTER TABLE product_rack_moves DROP CONSTRAINT IF EXISTS prm_reason_chk;
    ALTER TABLE product_rack_moves ADD CONSTRAINT prm_reason_chk
      CHECK (reason IN ('count','sale','sale_reverse','putaway','relocate','manual','transfer','import','promo','promo_reverse'));
  END IF;
END $$;
