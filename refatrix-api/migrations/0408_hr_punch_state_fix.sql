-- 0408 · 지문 기록 구분(출근·퇴근·외출·복귀) 수동 보정 — 시각은 그대로, 구분만 바꿈(점심 복귀를 외출로 찍은 경우 등)
--   처음 바꿀 때 원래 구분을 남김 · 누가·언제 바꿨는지 기록
ALTER TABLE hr_punches ADD COLUMN IF NOT EXISTS punch_state_orig SMALLINT;
ALTER TABLE hr_punches ADD COLUMN IF NOT EXISTS state_fixed_by BIGINT;
ALTER TABLE hr_punches ADD COLUMN IF NOT EXISTS state_fixed_at TIMESTAMPTZ;
