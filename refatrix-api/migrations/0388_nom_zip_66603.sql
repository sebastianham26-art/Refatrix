-- 0388 · 주급 CFDI 발행지(LugarExpedicion) = 66603 (Constancia 도미실리오: Pedraplen 133, Apodaca, NL)
--   0386 기본값 66655(Pesquería) → 66603. 사용자가 다른 값으로 바꿔 둔 경우는 건드리지 않음.
ALTER TABLE cfdi_settings ALTER COLUMN nom_zip SET DEFAULT '66603';
UPDATE cfdi_settings SET nom_zip = '66603' WHERE nom_zip IS NULL OR nom_zip = '66655';
