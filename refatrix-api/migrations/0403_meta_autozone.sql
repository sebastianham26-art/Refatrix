-- =====================================================================
-- 0403 · Meta 광고 문의 — 이름이 숫자 4자리인 대화 = AutoZone 매장(멕시코 매장 번호) (2026-12-19 디렉터)
--   「이름이 숫자 4자리로 된 모든 대화는 업종/지역을 Autozone 으로 새 카테고리 · Autozone 만 따로 보자 ·
--    번호는 AutoZone Mexico 매장 번호 — 외부 정보로 지역을 특정 · 이 카테고리는 플랫폼에 안 보이기가 기본」
--   · meta_threads.az_store = 매장 번호 · 처음 잡힐 때 m_tipo='Autozone'(비어 있을 때만) · portal_hidden=true(한 번만 — 뒤에 직원이 보이게 바꾸면 그대로)
--   · autozone_stores = 매장 번호 → 도시 · 주 · 주소(autozone.com.mx 「Tienda #」 페이지에서 확인한 것 + 직원 입력)
-- =====================================================================
ALTER TABLE meta_threads ADD COLUMN IF NOT EXISTS az_store     TEXT;
ALTER TABLE meta_threads ADD COLUMN IF NOT EXISTS az_tagged_at TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS meta_threads_az_store_idx ON meta_threads (az_store) WHERE az_store IS NOT NULL;

CREATE TABLE IF NOT EXISTS autozone_stores (
  store_no    TEXT PRIMARY KEY CHECK (store_no ~ '^[0-9]{4}$'),
  city        TEXT,
  state       TEXT,
  address     TEXT,
  source      TEXT NOT NULL DEFAULT 'manual',           -- autozone.com.mx(확인) / manual(직원 입력)
  updated_by  BIGINT REFERENCES users(id),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- 2026-12-19 autozone.com.mx/ubicaciones 매장 페이지(「Refaccionaria AutoZone … Tienda #」)에서 확인
INSERT INTO autozone_stores (store_no, city, state, address, source) VALUES
  ('7179','Monterrey','Nuevo León','Av. Paseo De Los Leones # 3272, 64346','autozone.com.mx'),
  ('7817','Monterrey','Nuevo León','Prol. Av Ruiz Cortínez #5600, 64350','autozone.com.mx'),
  ('7315','Monterrey','Nuevo León','Av. Solidaridad #660-1, 64104','autozone.com.mx'),
  ('7040','Monterrey','Nuevo León','Calz. Madero # 1467, 64000','autozone.com.mx'),
  ('7065','Monterrey','Nuevo León','Av. Lincoln # 2645, 64170','autozone.com.mx'),
  ('7256','Monterrey','Nuevo León','Av. José Eleuterio González # 1000 Nte., 64430','autozone.com.mx'),
  ('7223','Monterrey','Nuevo León','Av. Universidad #1009, 66400','autozone.com.mx'),
  ('7261','Monterrey','Nuevo León','Av. Lázaro Cárdenas # 2810, 64900','autozone.com.mx'),
  ('7038','Monterrey','Nuevo León','Av. Penitenciaría # 2001','autozone.com.mx'),
  ('7036','San Nicolás de los Garza','Nuevo León','Santo Domingo # 305, 66410','autozone.com.mx'),
  ('7865','General Escobedo','Nuevo León','Carr. A Colombia #352, 66050','autozone.com.mx'),
  ('7046','General Escobedo','Nuevo León','Av. Raúl Salinas Lozano #245, 66055','autozone.com.mx')
ON CONFLICT (store_no) DO NOTHING;
