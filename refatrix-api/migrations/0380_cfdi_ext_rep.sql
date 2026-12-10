-- =====================================================================
-- 0380 · Contpaqi 등 다른 프로그램 발행분의 REP 도 ERP 에서 (2026-12-10, Sebastian)
--   cfdi_ext_rep_docs : SAT 에서 받은 발행 REP(P)의 DoctoRelacionado — 어느 인보이스에 몇 회차·얼마·잔액
--     → ERP 가 다음 회차·잔액을 이어서 계산하고, 같은 입금(날짜)의 REP 가 이미 나갔으면 다시 내지 않음.
--   취소 여부는 cfdi_received.sat_status(메타데이터) 로 본다. 여러 번 돌려도 안전.
-- =====================================================================
CREATE TABLE IF NOT EXISTS cfdi_ext_rep_docs (
  rep_uuid    TEXT NOT NULL,
  doc_uuid    TEXT NOT NULL,
  parcialidad INT  NOT NULL DEFAULT 1,
  saldo_ant   NUMERIC(14,2),
  pagado      NUMERIC(14,2),
  insoluto    NUMERIC(14,2),
  fecha_pago  DATE,
  rep_serie   TEXT,
  rep_folio   TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (rep_uuid, doc_uuid, parcialidad)
);
CREATE INDEX IF NOT EXISTS cfdi_ext_rep_docs_doc_idx ON cfdi_ext_rep_docs (doc_uuid);
