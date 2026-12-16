-- 0394 · 가격 마스터 ⑤-3 경쟁사 BAW · GROB 가격 리스트 (2026-12-16)
--   SYD 리스트(syd_price_lists · syd_price_items, 0229)와 같은 구조에 brand 칸을 더한 것.
--   · 리스트 하나를 통째로 날짜별 보관 → 같은 브랜드의 바로 앞 리스트와 코드별 비교(인상 · 인하 · 신규 · 사라짐).
--   · CTR 연결은 저장하지 않는다 — 볼 때마다 크로스레퍼런스 마스터(경쟁사 코드 → 같은 행 SYD → CTR)
--     + 제품 교차참조(product_xref_codes)로 찾는다(마스터 · 대응품번이 바뀌어도 바로 반영).
--   · 제품 마스터 가격(products.*)은 바꾸지 않는다.

CREATE TABLE IF NOT EXISTS comp_price_lists (
  id            BIGSERIAL PRIMARY KEY,
  brand         TEXT        NOT NULL,                 -- BAW · GROB (서버가 허용 브랜드만 받음)
  list_date     DATE        NOT NULL,                 -- 리스트 기준일
  file_name     TEXT,
  code_count    INT         NOT NULL DEFAULT 0,
  prev_list_id  BIGINT,                               -- 비교한 바로 앞 리스트(같은 브랜드)
  up_count      INT, down_count INT, same_count INT, new_count INT, gone_count INT,
  dup_count     INT,                                  -- 파일 안 중복 코드(첫 값 사용)
  note          TEXT,
  created_by    BIGINT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_comp_price_lists_brand_date ON comp_price_lists (brand, list_date DESC, id DESC);

CREATE TABLE IF NOT EXISTS comp_price_items (
  list_id     BIGINT  NOT NULL REFERENCES comp_price_lists(id) ON DELETE CASCADE,
  code_norm   TEXT    NOT NULL,                       -- 매칭 키(대문자+영숫자만) — 크로스레퍼런스 · 교차참조와 같은 규칙
  code        TEXT    NOT NULL,                       -- 파일 원문 표기
  price       NUMERIC NOT NULL,
  familia     TEXT,
  descripcion TEXT,
  PRIMARY KEY (list_id, code_norm)
);
CREATE INDEX IF NOT EXISTS ix_comp_price_items_norm ON comp_price_items (code_norm);

-- 1216c · 📱 가격 비교 브랜드별 할인률 — 회사 공통 고정값(디렉터가 바꾸기 전까지 유지). 0231 설정 표를 같이 쓴다.
--   SYD 23 · BAW 10 · GROB 30 · CTR 시작값 49. 이미 값이 있으면 건드리지 않는다(재실행 안전).
INSERT INTO price_master_settings (key, num_value) VALUES
  ('cmp_disc_SYD', 23), ('cmp_disc_BAW', 10), ('cmp_disc_GROB', 30), ('cmp_disc_CTR', 49)
ON CONFLICT (key) DO NOTHING;
