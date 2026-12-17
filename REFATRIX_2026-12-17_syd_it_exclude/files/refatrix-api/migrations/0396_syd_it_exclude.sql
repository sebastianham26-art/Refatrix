-- 0396 · SYD 「IT」 접미사 코드(중복 수입 SKU — 1003002IT · 12475475-LIT 등)를 가격 비교에서 뺀다 (2026-12-17).
--   제품 SYD List 를 새 규칙으로 한 번 다시 맞추게 한다: 동기화 표시를 지우면 가격 마스터 감시(5분 주기)가
--   지금 유효한 SYD 리스트로 다시 계산한다 — IT 코드로만 이어진 제품은 SYD List 가 비워진다(비교 제외).
--   「…KIT」(YS4Z-KIT)는 진짜 코드라 그대로 둔다. 재실행 안전.
DELETE FROM price_master_settings WHERE key = 'syd_synced_list';
