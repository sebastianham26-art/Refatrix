-- =====================================================================
-- Refatrix ERP · 0390_month_close  (2026-12-15 디렉터 요청)
--   외부 세무회계사무소(CONTPAQi)로 매월 보내는 「월 마감 패키지」.
--   · 계좌·계정과목에 CONTPAQi 계정 번호(제안값)를 붙인다 — 회계사무소가 기장할 때 바로 찾도록.
--     제안값은 2026 CONTPAQi 백업(KC PARTNERS MEXICO) 분석에서 가져왔고, 화면에서 고칠 수 있다.
--   · 패키지를 만든 기록(month_close_runs).
--   · 현금(금고)·불공제 계좌는 패키지에서 뺀다 — 계좌 플래그로 판정(코드에서 처리, 테이블 변경 없음).
--   멱등: IF NOT EXISTS · 제안값은 비어 있을 때만 채운다(사용자가 고친 값은 덮어쓰지 않음).
-- =====================================================================

ALTER TABLE accounts   ADD COLUMN IF NOT EXISTS contpaqi_cuenta TEXT;
ALTER TABLE categories ADD COLUMN IF NOT EXISTS contpaqi_cuenta TEXT;

-- 계정과목 → 은행 거래의 상대 계정(CONTPAQi). 「(por tercero)」는 거래처별 하위 계정을 쓰라는 뜻.
UPDATE categories c SET contpaqi_cuenta = v.cuenta
  FROM (VALUES
    ('4010', '1039999 Clientes (por tercero)'),
    ('2030', '1039999 Clientes (anticipo, por tercero)'),
    ('4020', '4031000 Otros Ingresos'),
    ('4030', '4012000 Utilidad Cambiaria'),
    ('5010', '2001001 Proveedores (por tercero)'),
    ('5020', '5990001 Compras de Importación'),
    ('5030', '5990002 Impuestos de Importación / 1091010 Agencias Aduanales'),
    ('5040', '5990029 Fletes y Acarreos'),
    ('6010', '2011002 Sueldos por Pagar'),
    ('6011', '2071001 IMSS / 2071003 INFONAVIT'),
    ('6030', '6070019 Servicios Administrativos'),
    ('6031', '6070023 Comisión Bancaria (+1061001 IVA Acreditable)'),
    ('6050', '6990006 Papelería y Artículos de Oficina'),
    ('6060', '5990015 Mantenimiento'),
    ('6070', '5050031 Publicidad y Propaganda'),
    ('6080', '6090009 Software'),
    ('6100', '6050016 Honorarios PF'),
    ('6130', '6990013 Gastos Varios'),
    ('6160', '5050029 Fletes y Acarreos'),
    ('7020', '6070024 Pérdida Cambiaria'),
    ('7030', '6070014 Recargos y Actualizaciones'),
    ('2010', '2011007 Acreedores (por tercero)'),
    ('3010', '0000371 Aportaciones para Futuros Aumentos de Capital'),
    ('1310', '1051006 Deudores Diversos (por tercero)'),
    ('2050', '2061001 IVA por Pagar / 2091001 ISR por Pagar / 2021xxx Retenciones'),
    ('1210', '1241xxx Mobiliario y Equipo')
  ) AS v(code, cuenta)
 WHERE c.code = v.code AND (c.contpaqi_cuenta IS NULL OR c.contpaqi_cuenta = '');

-- 은행 계좌 → CONTPAQi 은행 계정. 이름·통화로 딱 하나만 맞을 때만 채운다(애매하면 비워 둠 → 화면에서 입력).
DO $$
DECLARE r RECORD; n INT;
BEGIN
  FOR r IN SELECT * FROM (VALUES
      ('bbva',    'MXN', '1021006 BBVA MXN Nómina'),
      ('bbva',    'USD', '1021009 BBVA USD'),
      ('shinhan', 'MXN', '1021007 Shinhan Bank MXN'),
      ('shinhan', 'USD', '1021008 Shinhan Bank USD')) AS v(pat, cur, cuenta)
  LOOP
    SELECT count(*) INTO n FROM accounts
     WHERE deleted_at IS NULL AND currency = r.cur AND name ILIKE '%' || r.pat || '%';
    IF n = 1 THEN
      UPDATE accounts SET contpaqi_cuenta = r.cuenta
       WHERE deleted_at IS NULL AND currency = r.cur AND name ILIKE '%' || r.pat || '%'
         AND (contpaqi_cuenta IS NULL OR contpaqi_cuenta = '');
    END IF;
  END LOOP;
END $$;

CREATE TABLE IF NOT EXISTS month_close_runs (
  id            BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  ym            TEXT NOT NULL CHECK (ym ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  generated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  generated_by  BIGINT REFERENCES users(id),
  summary       JSONB
);
CREATE INDEX IF NOT EXISTS idx_month_close_runs_ym ON month_close_runs (ym, generated_at DESC);
