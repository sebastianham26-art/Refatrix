-- 0361 · 화면 번역 사전(한국어 → 스페인어) — 관리 › 화면 번역 (2026-12-01)
--   ko  : 화면에 보인 한국어 문구(숫자는 {0}…, 꾸밈 글자는 [1]…[/1] 로 바꾼 키)
--   es  : 디렉터가 확정한 스페인어 — status='done' 인 것만 화면에 쓰인다
--   ai_es: 🤖 AI 추천 초안(확정 전)
CREATE TABLE IF NOT EXISTS ui_i18n (
  id          BIGSERIAL PRIMARY KEY,
  ko          TEXT NOT NULL UNIQUE,
  es          TEXT,
  ai_es       TEXT,
  status      TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new','done','ignore')),
  screens     TEXT[] NOT NULL DEFAULT '{}',
  hits        INTEGER NOT NULL DEFAULT 0,
  first_seen  TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen   TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_by  BIGINT REFERENCES users(id) ON DELETE SET NULL,
  updated_at  TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS ui_i18n_status_hits_idx ON ui_i18n (status, hits DESC);
CREATE INDEX IF NOT EXISTS ui_i18n_screens_gin ON ui_i18n USING gin (screens);
