-- =====================================================================
-- Refatrix ERP · 0386_cfdi_nomina  (2026-12-15 디렉터 요청)
--   주급 CFDI(Recibo de nómina · CFDI 4.0 + Complemento Nómina 1.2) 를 CONTPAQi 대신 ERP 가 FiscalAPI 로 발행.
--   절차: 급여 확정 → 지급승인 전자결재 완료 → 매주 금요일 정해진 시각(몬테레이)에 자동 발행(타임브라도 = SAT 전송)
--         → XML·PDF 자동 저장 · 인사 › 급여 화면에서 내려받기.
--   멱등: IF NOT EXISTS · 제약 교체는 DROP IF EXISTS 후 다시 만든다.
-- =====================================================================

-- 1) CFDI 문서 종류에 N(Nómina) 추가 + 급여 연결
ALTER TABLE cfdi_documents DROP CONSTRAINT IF EXISTS cfdi_documents_kind_check;
ALTER TABLE cfdi_documents ADD CONSTRAINT cfdi_documents_kind_check CHECK (kind IN ('I','E','P','N'));
ALTER TABLE cfdi_documents ADD COLUMN IF NOT EXISTS payroll_run_id  BIGINT REFERENCES hr_payroll_runs(id);
ALTER TABLE cfdi_documents ADD COLUMN IF NOT EXISTS payroll_line_id BIGINT REFERENCES hr_payroll_lines(id);
ALTER TABLE cfdi_documents ADD COLUMN IF NOT EXISTS employee_id     BIGINT REFERENCES hr_employees(id);
CREATE INDEX IF NOT EXISTS idx_cfdi_payroll_run  ON cfdi_documents (payroll_run_id);
CREATE INDEX IF NOT EXISTS idx_cfdi_payroll_line ON cfdi_documents (payroll_line_id);
-- 한 급여 줄(직원·주)에는 살아 있는 CFDI 가 하나만(발행 확인 중·발행됨·취소 요청 중)
CREATE UNIQUE INDEX IF NOT EXISTS uq_cfdi_payroll_line_live ON cfdi_documents (payroll_line_id)
  WHERE kind = 'N' AND status IN ('pending','stamped','cancel_requested');

-- 2) 발행 설정(CFDI 설정 한 줄에 함께)
ALTER TABLE cfdi_settings ADD COLUMN IF NOT EXISTS serie_n          TEXT NOT NULL DEFAULT 'N';
ALTER TABLE cfdi_settings ADD COLUMN IF NOT EXISTS next_folio_n     BIGINT NOT NULL DEFAULT 1;
ALTER TABLE cfdi_settings ADD COLUMN IF NOT EXISTS nom_employer_reg TEXT DEFAULT 'D511423310';   -- Registro patronal IMSS
ALTER TABLE cfdi_settings ADD COLUMN IF NOT EXISTS nom_zip          TEXT DEFAULT '66655';        -- Lugar de expedición (Pesquería, NL)
ALTER TABLE cfdi_settings ADD COLUMN IF NOT EXISTS nom_state        TEXT DEFAULT 'NLE';          -- c_Estado (Nuevo León)
ALTER TABLE cfdi_settings ADD COLUMN IF NOT EXISTS nom_job_risk     TEXT DEFAULT '2';            -- c_RiesgoPuesto (prima 1.13065 % = clase II)
ALTER TABLE cfdi_settings ADD COLUMN IF NOT EXISTS nom_auto         BOOLEAN NOT NULL DEFAULT false;   -- 자동 발행 켜기(처음엔 꺼짐)
ALTER TABLE cfdi_settings ADD COLUMN IF NOT EXISTS nom_dow          INT NOT NULL DEFAULT 5;      -- 1=월 … 5=금
ALTER TABLE cfdi_settings ADD COLUMN IF NOT EXISTS nom_time         TEXT NOT NULL DEFAULT '10:00';    -- 몬테레이 시각 HH:MM
ALTER TABLE cfdi_settings ADD COLUMN IF NOT EXISTS nom_from         DATE;                        -- 이 날 이후 시작하는 주부터 ERP 발행(이전 주는 CONTPAQi 발행분)
ALTER TABLE cfdi_settings ADD COLUMN IF NOT EXISTS nom_last_auto    TIMESTAMPTZ;                 -- 마지막 자동 발행 실행

-- 3) 직원의 CFDI 정보(SAT Constancia 와 같아야 함)
ALTER TABLE hr_employees ADD COLUMN IF NOT EXISTS fiscal_name  TEXT;            -- Constancia de situación fiscal 의 이름(비면 직원 이름 대문자)
ALTER TABLE hr_employees ADD COLUMN IF NOT EXISTS cp_fiscal    TEXT;            -- 직원 Domicilio fiscal CP
ALTER TABLE hr_employees ADD COLUMN IF NOT EXISTS sat_workday  TEXT NOT NULL DEFAULT '01';   -- c_TipoJornada (01 Diurna)
ALTER TABLE hr_employees ADD COLUMN IF NOT EXISTS sat_regime   TEXT NOT NULL DEFAULT '02';   -- c_TipoRegimen (02 Sueldos)
ALTER TABLE hr_employees ADD COLUMN IF NOT EXISTS sat_bank     TEXT;            -- c_Banco (선택)
ALTER TABLE hr_employees ADD COLUMN IF NOT EXISTS bank_account TEXT;            -- CLABE·계좌(선택, 10·11·16·18자리)
