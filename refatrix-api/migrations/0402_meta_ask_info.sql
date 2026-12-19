-- =====================================================================
-- 0402 · Meta 광고 문의 — 「모델만 말한 손님」에게 부품 · 연식 자동 질문 (2026-12-19 디렉터)
--   「대화 중에 모델만 이야기하거나 모델 · 연식만 알려주면 부품을 찾을 수 없다. 견적을 위해 모델 · 연식 · 찾는 부품을
--    물어보는 행위를 자동으로. 제한을 두고 — 모델만 나와서 부품을 특정하지 못할 경우에만」
--   · 문의마다 한 번만(meta_threads.ask_info_*) · 설정(meta_ask_settings) — 켜기/끄기 · 기다리는 시간 · 하루 상한
--   · 보낸 메시지는 meta_page_messages.source='bot'(사람 답장이 아님 — 「답장 필요」는 그대로)
-- =====================================================================
ALTER TABLE meta_threads ADD COLUMN IF NOT EXISTS ask_info_at    TIMESTAMPTZ;
ALTER TABLE meta_threads ADD COLUMN IF NOT EXISTS ask_info_text  TEXT;
ALTER TABLE meta_threads ADD COLUMN IF NOT EXISTS ask_info_error TEXT;
CREATE INDEX IF NOT EXISTS meta_threads_ask_info_idx ON meta_threads (ask_info_at);

CREATE TABLE IF NOT EXISTS meta_ask_settings (
  id          INT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  enabled     BOOLEAN NOT NULL DEFAULT true,
  delay_min   INT NOT NULL DEFAULT 3 CHECK (delay_min BETWEEN 1 AND 120),     -- 손님 마지막 메시지 뒤 기다리는 시간(분)
  daily_cap   INT NOT NULL DEFAULT 150 CHECK (daily_cap BETWEEN 0 AND 2000),  -- 하루(멕시코시티) 최대 발송
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_by  BIGINT REFERENCES users(id)
);
INSERT INTO meta_ask_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

ALTER TABLE meta_page_messages DROP CONSTRAINT IF EXISTS meta_page_messages_source_check;
ALTER TABLE meta_page_messages ADD CONSTRAINT meta_page_messages_source_check CHECK (source IN ('customer','portal','staff','bot'));
