# REFATRIX 인수인계 — 2026-12-10d · ERP 발행 시 SAT 번호·Folio 자동 입력 끄기 · 시험 발행 정리 · 고객 RFC 연결

## 1. 배경 (Sebastian)
지금 절차: ERP 매출 확정 → Contpaqi 발행·타임브라도 → 확정된 SAT 번호·Folio 를 ERP 에 손으로 입력. FiscalAPI 발행은 아직 실제로 쓰지 않음.
문제: Q-2026-0454 처럼 FiscalAPI 시험 발행 때 매출 SAT 번호(UUID)·Folio(R-14)가 자동으로 채워짐 → 가짜 번호가 실제처럼 보이고 Contpaqi 발행분 연결을 막음.
결정: 자동 입력 금지. SAT 에서 받은 발행분은 고객 RFC 로 매출을 찾아 연결. 실제 FiscalAPI 발행을 시작하면 Sebastian 이 알려줌 → 그때 auto_fill_sat_no 켬.

## 2. 변경 파일
| 파일 | 내용 |
|---|---|
| refatrix-api/migrations/0378_cfdi_no_autofill_test_reset.sql | cfdi_settings.auto_fill_sat_no(기본 FALSE) · sales_invoice_satno_reset(되돌린 값 기록) · ERP 발행(source='erp') CFDI 의 UUID 가 매출 SAT 번호에 있으면 비움(Folio 도 그 발행 번호면 비움) |
| refatrix-api/src/cfdiService.js | 타임브라도 후 매출 SAT 번호·Folio 입력 = live 발행 + auto_fill_sat_no 일 때만 · activeInvoiceDoc({liveOnly}) — 매출 잠금(invoiceCfdiGuard)·발행분 연결은 시험 발행 무시 · invoiceDocs 의 active 는 live 먼저 |
| refatrix-api/src/satDownload.js | 「CFDI 있는 매출」 판정에서 시험 발행 제외 · 자동 연결 ④ 고객 RFC·금액 ±1·인보이스 발행일 = 매출일 5일 전 ~ 31일 뒤 |
| refatrix-api/src/routes/satReceivedRoutes.js | 후보 판정에서 시험 발행 제외 |
| test/cfdi_e2e 31 · cfdi_routes 14 · sat_received 20 | 자동 입력 안 함 · 0378 되돌림 · live 만 잠금 · RFC 연결(시험 발행 있어도) |

## 3. 나중에 FiscalAPI 실제 발행을 시작할 때
`UPDATE cfdi_settings SET auto_fill_sat_no = TRUE WHERE id=1;` (FISCALAPI_ENV=live 와 함께). test 발행은 계속 자동 입력 안 함.

## 4. 검증
PostgreSQL 16 새 DB(0378 두 번 안전) · cfdi_e2e 31 · cfdi_routes 14 · sat_received 20 · cfdi_front 13 · npm test 24.

## 5. 사용자 할 일
push → 배포 후 Q-2026-0454 등 시험 발행으로 채워졌던 SAT 번호·Folio 가 비워짐 → Contpaqi 실제 번호 입력(또는 인보이스 내역 (SAT) › 발행분 연결 › 「자동 연결 다시」).
