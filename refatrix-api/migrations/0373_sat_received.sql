-- =====================================================================
-- Refatrix ERP · 0373_sat_received (2026-12-09)
--   구매 인보이스(받은 CFDI)를 SAT 「Descarga Masiva」 공식 서비스로 자동 수집해 ERP 에서 조회.
--   Sebastian 결정(2026-12-09): SAT 자동 다운로드 · 목록만(조회·검색·다운로드) · 디렉터/Mauricio/Maria.
--
--   · sat_fiel        : Refatrix e.firma(FIEL) — .key·비밀번호는 APP_SECRET_KEY 로 AES-256-GCM 암호화 보관(1행)
--   · sat_dl_requests : SAT 다운로드 요청(자동·수동) — 요청 → 확인 → 패키지 받기 → 저장
--   · cfdi_received   : 받은 CFDI (UUID 하나에 한 줄 · XML 원문 포함)
--   화면 권한 키: cfdi_received (사용자·권한 관리 › 재무)
--   여러 번 돌려도 안전(idempotent).
-- =====================================================================

CREATE TABLE IF NOT EXISTS sat_fiel (
  id            INT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  rfc           TEXT,
  legal_name    TEXT,
  serial        TEXT,
  valid_from    TIMESTAMPTZ,
  valid_to      TIMESTAMPTZ,
  cer_b64       TEXT,                 -- 인증서(.cer, 공개) base64
  key_enc       TEXT,                 -- 개인키(.key) base64 → encryptValue
  pass_enc      TEXT,                 -- 개인키 비밀번호 → encryptValue
  uploaded_by   BIGINT REFERENCES users(id),
  uploaded_at   TIMESTAMPTZ,
  auto_enabled  BOOLEAN NOT NULL DEFAULT TRUE,     -- 매일 자동 수집
  last_error    TEXT,
  last_run_at   TIMESTAMPTZ
);
INSERT INTO sat_fiel (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS sat_dl_requests (
  id              BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  download_type   TEXT NOT NULL DEFAULT 'received' CHECK (download_type IN ('received','issued')),
  request_type    TEXT NOT NULL DEFAULT 'xml' CHECK (request_type IN ('xml','metadata')),
  period_from     TIMESTAMP NOT NULL,              -- 멕시코 시각(SAT 기준)
  period_to       TIMESTAMP NOT NULL,
  origin          TEXT NOT NULL DEFAULT 'auto' CHECK (origin IN ('auto','manual')),
  status          TEXT NOT NULL DEFAULT 'new'
                  CHECK (status IN ('new','accepted','in_progress','finished','downloaded','failed','rejected','expired')),
  sat_request_id  TEXT,
  message         TEXT,
  package_ids     TEXT[] NOT NULL DEFAULT '{}',
  packages_done   TEXT[] NOT NULL DEFAULT '{}',
  cfdi_count      INT,
  imported        INT NOT NULL DEFAULT 0,
  new_count       INT NOT NULL DEFAULT 0,
  tries           INT NOT NULL DEFAULT 0,
  last_checked_at TIMESTAMPTZ,
  created_by      BIGINT REFERENCES users(id),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS sat_dl_requests_status_idx ON sat_dl_requests (status);
CREATE INDEX IF NOT EXISTS sat_dl_requests_created_idx ON sat_dl_requests (created_at DESC);

CREATE TABLE IF NOT EXISTS cfdi_received (
  id              BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  uuid            TEXT NOT NULL UNIQUE,            -- 대문자
  issuer_rfc      TEXT,
  issuer_name     TEXT,
  receiver_rfc    TEXT,
  receiver_name   TEXT,
  tipo            TEXT,                            -- I E P T N
  serie           TEXT,
  folio           TEXT,
  fecha           TIMESTAMP,                       -- Fecha (emisión, hora de México)
  fecha_timbrado  TIMESTAMP,
  moneda          TEXT,
  tipo_cambio     NUMERIC(14,6),
  subtotal        NUMERIC(14,2),
  descuento       NUMERIC(14,2),
  traslados       NUMERIC(14,2),                   -- IVA 등 이전세 합
  retenciones     NUMERIC(14,2),
  total           NUMERIC(14,2),
  metodo_pago     TEXT,
  forma_pago      TEXT,
  uso_cfdi        TEXT,
  n_items         INT,
  concept_summary TEXT,                            -- 첫 품목 설명 (+ 외 n건)
  sat_status      TEXT NOT NULL DEFAULT 'vigente' CHECK (sat_status IN ('vigente','cancelado')),
  cancelled_at    TIMESTAMP,
  xml             TEXT,
  source          TEXT NOT NULL DEFAULT 'sat',
  request_id      BIGINT REFERENCES sat_dl_requests(id) ON DELETE SET NULL,
  imported_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS cfdi_received_fecha_idx  ON cfdi_received (fecha DESC);
CREATE INDEX IF NOT EXISTS cfdi_received_issuer_idx ON cfdi_received (issuer_rfc);
