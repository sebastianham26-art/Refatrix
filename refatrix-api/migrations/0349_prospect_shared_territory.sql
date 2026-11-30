-- 🧭 고객개발 — 같은 지역을 여러 담당이 함께 맡기(11-30)
--   prospect_territories.member_ids : 대표 담당(owner_user_id) 외에 함께 맡는 담당
--   prospects.territory_ids          : 이 후보를 덮는 모든 지역(같은 구역에 지역이 여러 개여도 모두)
--   prospects.team_ids               : 그 지역들의 담당 합집합 — 2명 이상이면 「공동 지역」: 담당을 미리 정하지 않고
--                                      팀 누구나 루트에 넣고 방문할 수 있다(먼저 루트에 넣은 사람이 계획, 먼저 방문한 사람이 담당).
--   값은 서버가 지역 저장·서버 시작 때 다시 계산한다(마이그레이션은 칸만 만든다).
-- 멱등 — 재실행 안전.
ALTER TABLE prospect_territories ADD COLUMN IF NOT EXISTS member_ids BIGINT[] NOT NULL DEFAULT '{}';
ALTER TABLE prospects ADD COLUMN IF NOT EXISTS territory_ids BIGINT[];
ALTER TABLE prospects ADD COLUMN IF NOT EXISTS team_ids BIGINT[];
CREATE INDEX IF NOT EXISTS idx_prospects_territory_ids ON prospects USING GIN (territory_ids);
CREATE INDEX IF NOT EXISTS idx_prospects_team_ids ON prospects USING GIN (team_ids);
