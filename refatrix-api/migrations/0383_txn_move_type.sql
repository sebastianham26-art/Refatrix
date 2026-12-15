-- =====================================================================
-- Refatrix ERP · 0383_txn_move_type  (2026-12-11 mvt)
-- 거래 「구분」 — 회계사무소(CONTPAQi) 기장 기준에 맞춰 손익과 무관한 자금이동을 따로 표시한다.
--   move_type : general(기본·기존 전부) · transfer(계좌간 이체·환전) · sat(SAT 세금 납부) · loan(차입·대여·자본)
--   move_group_id : 한 번 입력으로 생긴 여러 행 묶음(이체 출금+입금 / SAT 세목별 행). 지우기·승인은 묶음 단위.
--   move_meta : 구분·계정과목별 추가 정보(JSON) — 급여 주차 · IMSS 분리 · 수수료 IVA · SAT 세목 · 차입 상대방 · 환전 환율 등
-- 새 계정과목: 6011 IMSS·INFONAVIT · 6031 은행수수료 · 4030 환차익 · 7020 환차손 · 7030 가산세 ·
--             2050 SAT 세금 납부(세금납부) · 1310 대여금(비손익) · 9010 계좌간 이체(이체)
-- 멱등: IF NOT EXISTS / ON CONFLICT DO NOTHING
-- =====================================================================

ALTER TABLE transactions ADD COLUMN IF NOT EXISTS move_type TEXT NOT NULL DEFAULT 'general';
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS move_group_id BIGINT;
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS move_meta JSONB;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'transactions_move_type_check') THEN
    ALTER TABLE transactions ADD CONSTRAINT transactions_move_type_check
      CHECK (move_type IN ('general','transfer','sat','loan'));
  END IF;
END $$;

CREATE SEQUENCE IF NOT EXISTS txn_move_group_seq;
CREATE INDEX IF NOT EXISTS idx_txn_move_group ON transactions (move_group_id) WHERE move_group_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_txn_move_type ON transactions (move_type) WHERE move_type <> 'general';

-- 이체 후보 「아님」 처리 기록(재분류 화면에서 다시 안 보이게)
CREATE TABLE IF NOT EXISTS txn_transfer_dismissed (
  out_id      BIGINT NOT NULL REFERENCES transactions(id),
  in_id       BIGINT NOT NULL REFERENCES transactions(id),
  dismissed_by BIGINT REFERENCES users(id),
  dismissed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (out_id, in_id)
);

INSERT INTO categories (code, name, group_name, sort_order) VALUES
  ('6011', 'IMSS·INFONAVIT (Cuotas)',            '판관비',   41),
  ('6031', '은행수수료 (Comisión bancaria)',      '판관비',   52),
  ('4030', '환차익 (Utilidad cambiaria)',          '수익',     25),
  ('7020', '환차손 (Pérdida cambiaria)',           '영업외비용', 72),
  ('7030', '가산세·지연이자 (Recargos)',           '영업외비용', 73),
  ('2050', 'SAT 세금 납부 (IVA·ISR·원천징수)',     '세금납부', 115),
  ('1310', '대여금 (Préstamo otorgado)',           '비손익',   112),
  ('9010', '계좌간 이체·환전',                     '이체',     900)
ON CONFLICT (code) DO NOTHING;
