-- 0395 · 경쟁사 가격 일괄 % 인상·인하(적용일 예약) — 2026-12-16f
--   기준 리스트 × (1 + %) 로 새 리스트를 그 날짜로 만든다. SYD · BAW · GROB 공통.
--   「지금 유효한 리스트」 = 기준일 ≤ 오늘(멕시코) 중 최신 — 미래 기준일 = 예약(그날부터 가격 비교 · SYD 는 제품 SYD List 까지).
--   0394 는 이미 적용된 상태일 수 있어서(마이그레이션은 파일 이름으로 한 번만 돈다) 새 파일로 둔다. 전부 IF NOT EXISTS / ON CONFLICT — 재실행 안전.
ALTER TABLE comp_price_lists ADD COLUMN IF NOT EXISTS adj_pct      NUMERIC;   -- 일괄 변경으로 만든 리스트면 그 %(+5 · −3)
ALTER TABLE comp_price_lists ADD COLUMN IF NOT EXISTS base_list_id BIGINT;    -- 그때 기준이 된 리스트
ALTER TABLE syd_price_lists  ADD COLUMN IF NOT EXISTS adj_pct      NUMERIC;
ALTER TABLE syd_price_lists  ADD COLUMN IF NOT EXISTS base_list_id BIGINT;
-- SYD 예약 리스트의 적용일에 제품 SYD List 를 맞추기 위한 표시 — 지금 유효한 리스트로 시작(배포 순간 다시 맞추지 않도록)
INSERT INTO price_master_settings (key, num_value)
SELECT 'syd_synced_list', (SELECT id FROM syd_price_lists WHERE list_date <= (now() AT TIME ZONE 'America/Mexico_City')::date ORDER BY list_date DESC, id DESC LIMIT 1)
ON CONFLICT (key) DO NOTHING;
