-- =====================================================================
-- 0375 · 발행한 인보이스 목록 (SAT 에서 내려받은 발행분 전체: I·E·P)
--   · cfdi_received.direction : 'received'(받은, 공급업체) | 'issued'(Refatrix 가 발행)
--   여러 번 돌려도 안전(idempotent).
-- =====================================================================
ALTER TABLE cfdi_received ADD COLUMN IF NOT EXISTS direction TEXT NOT NULL DEFAULT 'received';
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'cfdi_received_direction_chk') THEN
    ALTER TABLE cfdi_received ADD CONSTRAINT cfdi_received_direction_chk CHECK (direction IN ('received','issued'));
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS cfdi_received_dir_fecha_idx ON cfdi_received (direction, fecha DESC);
CREATE INDEX IF NOT EXISTS cfdi_received_receiver_idx  ON cfdi_received (receiver_rfc);
