-- =====================================================================
-- Refatrix ERP · 0370_inbound_recv_ea  (2026-12-08 디렉터 결정)
--   수입입고: 하차 → 검수 확정 = 자동 재고 등재(디렉터 PIN 마감 불필요) · 위치는 PISO(바닥) → 적치하면 랙번호.
--   검수 재확정(빠진 박스 추가 스캔 등)도 차이만 재고에 반영하도록, 항목별로 "이미 재고에 넣은 EA" 를 기록한다.
--   백필: 이미 입고 반영(received_at)된 팔렛 항목 = 당시 마감 공식(스캔 카톤 × 소입수, 카톤 0 라인은 수량)
-- =====================================================================
ALTER TABLE inbound_pallet_items ADD COLUMN IF NOT EXISTS recv_ea NUMERIC NOT NULL DEFAULT 0;

UPDATE inbound_pallet_items pi
   SET recv_ea = (CASE WHEN pi.cartons > 0 THEN ROUND(pi.qty / pi.cartons) * pi.scanned_cartons ELSE pi.qty END)
  FROM inbound_pallets pl
 WHERE pl.id = pi.pallet_id
   AND pl.received_at IS NOT NULL
   AND pi.product_id IS NOT NULL
   AND pi.recv_ea = 0;
