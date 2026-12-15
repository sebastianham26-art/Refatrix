-- =====================================================================
-- 0389_pf_sample_results.sql — 2026-12-14 · REFATRIX Platform 샘플 판정 결과 ([REFATRIX-SAMPLE-RESULT])
--   플랫폼 📦 샘플 진행에서 CTR 개발자가 판정(매칭 확정 · 대체 매칭 · 신규 코드 · 매칭 없음 · 보류)하면
--   POST /api/pf-catalog/sample-results 로 온다. 샘플 하나(ref = trk:<샘플 코드>)당 1행 — 같은 ref 가 다시 오면
--   최신 값으로 덮어쓰고 이전 값은 pf_sample_result_hist 에 남긴다(같은 내용이 다시 오면 이력 없이 그대로).
--   ERP 화면: 제품·마케팅 › 샘플 판정 결과 · 제품 상세 「샘플 판정」 · 개발요청 목록 배지
-- =====================================================================
CREATE TABLE IF NOT EXISTS pf_sample_result (
  id            BIGSERIAL PRIMARY KEY,
  ref           TEXT NOT NULL UNIQUE,                 -- trk:<샘플 코드>
  sample_kind   TEXT NOT NULL,                        -- syd | oe
  sample_code   TEXT NOT NULL,                        -- 1505033 · OE:54500BCAA0
  sample_label  TEXT,                                 -- 1505033 · 54500BCAA0
  sample_norm   TEXT NOT NULL DEFAULT '',             -- 비교용(대문자 · 기호 제거) — 개발요청 배지 매칭
  sample_rows   JSONB NOT NULL DEFAULT '[]'::jsonb,   -- 이 샘플을 산 차종 · 품목 · 위치
  result        TEXT NOT NULL CHECK (result IN ('match','alt','new','nomatch','hold')),
  result_label  TEXT,
  ctr           TEXT NOT NULL DEFAULT '',
  note          TEXT NOT NULL DEFAULT '',
  spec          JSONB,                                -- new 일 때 신규 사양
  effect        JSONB,                                -- 플랫폼이 같은 판정으로 ERP 제품에 한 일
  judged_by     TEXT,
  judged_at     TIMESTAMPTZ,
  source        TEXT,
  received_by   TEXT,                                 -- 받은 pf-catalog 로그인 사용자
  revisions     INTEGER NOT NULL DEFAULT 1,           -- 내용이 바뀐 횟수 + 1
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS pf_sample_result_ctr ON pf_sample_result (upper(ctr));
CREATE INDEX IF NOT EXISTS pf_sample_result_norm ON pf_sample_result (sample_norm);
CREATE INDEX IF NOT EXISTS pf_sample_result_judged ON pf_sample_result (judged_at DESC);

CREATE TABLE IF NOT EXISTS pf_sample_result_hist (       -- 판정이 바뀔 때 이전 값 보관
  id      BIGSERIAL PRIMARY KEY,
  ref     TEXT NOT NULL,
  body    JSONB NOT NULL,                                 -- 바뀌기 전 행 전체
  at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS pf_sample_result_hist_ref ON pf_sample_result_hist (ref, id DESC);

-- 신규 생성 기록에 「어느 샘플에서 나왔는지」 (요청서 1번 sample · by) — 제품 상세 「샘플 1505033에서 신규 생성 · CTR Kim」
ALTER TABLE pf_catalog_creates ADD COLUMN IF NOT EXISTS sample JSONB;
ALTER TABLE pf_catalog_creates ADD COLUMN IF NOT EXISTS created_by_name TEXT;
