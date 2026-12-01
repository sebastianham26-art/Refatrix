-- 🧭 고객개발 — 루트 출발 사무실(12-01): 루트 소요시간·연료·유류비 추정을 사무실 → 1번 방문지부터 계산
--   여러 곳(몬테레이·메리다 등)을 넣으면 루트마다 1번 방문지에서 가장 가까운 사무실을 출발점으로 쓴다.
-- 멱등 — 재실행 안전.
CREATE TABLE IF NOT EXISTS prospect_offices (
  id          BIGSERIAL PRIMARY KEY,
  name        TEXT NOT NULL,
  address     TEXT,
  lat         NUMERIC(9,6) NOT NULL,
  lng         NUMERIC(9,6) NOT NULL,
  active      BOOLEAN NOT NULL DEFAULT TRUE,
  updated_by  BIGINT REFERENCES users(id),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
