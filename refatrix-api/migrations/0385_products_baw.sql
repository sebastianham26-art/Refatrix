-- =====================================================================
-- 0385_products_baw.sql — 2026-12-14 · ERP 제품(CTR)에 BAW 코드 칸
--   요청서: [REFATRIX-BAW-COLUMN] 플랫폼 「BAW 카탈로그」 확정 → ERP 제품 BAW 칸(SYD 칸 scode 와 같은 방식)
--
--   products.baw          : 원문(표시 · 편집용). 여러 코드는 ' // ' 로 구분 — 예 'BA582 // BA582E // BA582P'
--                           빈 값 = '' (NULL 아님)
--   product_baw_codes     : 검색 · 견적 매칭용 색인(product_syd_codes 와 같은 역할).
--                           baw_norm = 대문자 + 영숫자만(하이픈 · 공백 · 대소문자 무시)
--                           한 CTR 에 BAW 여러 개 · 한 BAW 가 여러 CTR 에 붙는 것 모두 허용(정리는 플랫폼에서)
--
--   기존 product_xref_codes(경쟁사 교차참조 · 브랜드별 업로드)와 크로스레퍼런스 마스터(xref_master)는 건드리지 않는다.
--   → 교차참조 「BAW 지우기」(xrefRoutes)가 이 칸을 지우지 않고, 이 칸 수정이 업로드 자료를 지우지 않는다.
-- =====================================================================
ALTER TABLE products ADD COLUMN IF NOT EXISTS baw TEXT NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS product_baw_codes (
  product_id  BIGINT NOT NULL REFERENCES products(id),
  baw_code    TEXT NOT NULL,          -- 원문 코드(표시용)
  baw_norm    TEXT NOT NULL,          -- 정규화 코드(매칭용)
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (product_id, baw_norm)
);
CREATE INDEX IF NOT EXISTS product_baw_codes_norm_idx ON product_baw_codes (baw_norm);
CREATE INDEX IF NOT EXISTS product_baw_codes_norm_like_idx ON product_baw_codes (baw_norm text_pattern_ops);
