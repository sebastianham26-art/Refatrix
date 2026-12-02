-- =====================================================================
-- Refatrix ERP · 0363_hr_nomina  (2026-12-02 디렉터 요청)
--   CONTPAQi 대신 ERP 에서 주급 nómina 를 일급(SD)만으로 자동 계산 — Lista de raya 와 같은 항목
--   ① 설정: 자동 계산 ON/OFF + 세법 값(UMA·최저임금·산재율·주세·반올림 등, JSON — 비면 2026 기본값)
--   ② 직원: SBC 고정값(비우면 일급 × 통합계수 자동) · Infonavit 주택보험·대출(주당 고정 공제) · 반올림 잔액 시작값
--   ③ 급여 줄: Infonavit · 반올림(Ajuste al neto) · SBC · 회사 부담 합계 · 항목별 내역(JSON) · ISR/IMSS 수동 고정 여부
-- 멱등: IF NOT EXISTS.
-- =====================================================================
ALTER TABLE hr_settings ADD COLUMN IF NOT EXISTS nomina_auto   BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE hr_settings ADD COLUMN IF NOT EXISTS nomina_params JSONB   NOT NULL DEFAULT '{}'::jsonb;

ALTER TABLE hr_employees ADD COLUMN IF NOT EXISTS sbc_override      NUMERIC(12,2);                 -- 비면 자동
ALTER TABLE hr_employees ADD COLUMN IF NOT EXISTS infonavit_seguro  NUMERIC(12,2) NOT NULL DEFAULT 0;   -- 주당 Seguro de vivienda
ALTER TABLE hr_employees ADD COLUMN IF NOT EXISTS infonavit_credito NUMERIC(12,2) NOT NULL DEFAULT 0;   -- 주당 Préstamo Infonavit (CF)
ALTER TABLE hr_employees ADD COLUMN IF NOT EXISTS ajuste_saldo_ini  NUMERIC(12,2) NOT NULL DEFAULT 0;   -- CONTPAQi 「Saldo del ajuste al neto」(ERP 첫 주 이전 잔액)

ALTER TABLE hr_payroll_lines ADD COLUMN IF NOT EXISTS ded_manual     BOOLEAN NOT NULL DEFAULT false;     -- ISR·IMSS 를 손으로 고정
ALTER TABLE hr_payroll_lines ADD COLUMN IF NOT EXISTS infonavit      NUMERIC(12,2) NOT NULL DEFAULT 0;
ALTER TABLE hr_payroll_lines ADD COLUMN IF NOT EXISTS ajuste_neto    NUMERIC(12,2) NOT NULL DEFAULT 0;
ALTER TABLE hr_payroll_lines ADD COLUMN IF NOT EXISTS ajuste_saldo   NUMERIC(12,2) NOT NULL DEFAULT 0;     -- 이 주 뒤 반올림 잔액(다음 주로 이월)
ALTER TABLE hr_payroll_lines ADD COLUMN IF NOT EXISTS sbc            NUMERIC(12,2);
ALTER TABLE hr_payroll_lines ADD COLUMN IF NOT EXISTS employer_total NUMERIC(12,2) NOT NULL DEFAULT 0;
ALTER TABLE hr_payroll_lines ADD COLUMN IF NOT EXISTS nomina         TEXT;                                -- JSON: calcNomina 결과

ALTER TABLE hr_payroll_runs ADD COLUMN IF NOT EXISTS nomina_auto BOOLEAN NOT NULL DEFAULT false;
