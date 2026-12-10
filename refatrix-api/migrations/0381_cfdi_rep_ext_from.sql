-- =====================================================================
-- 0381 · Contpaqi 발행분 REP 를 ERP 에서 시작하는 날 — 인보이스 발행 시작일(go_live_date)과 따로 (2026-12-10, Sebastian)
--   비어 있으면 go_live_date 를 따른다. 여러 번 돌려도 안전.
-- =====================================================================
ALTER TABLE cfdi_settings ADD COLUMN IF NOT EXISTS rep_ext_from DATE;
