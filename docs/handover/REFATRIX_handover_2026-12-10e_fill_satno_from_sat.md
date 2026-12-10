# REFATRIX 인수인계 — 2026-12-10e · 연결된 실제 인보이스 번호로 매출 SAT 번호·Folio 자동 입력

## 1. 요청 (Sebastian)
「원래 있었던 SAT 번호와 Folio 번호를 찾아서 자동으로 입력」 — 0378 로 비워진(시험 발행 번호) 매출과 비어 있는 매출에, SAT 에서 받은 실제(Contpaqi) 인보이스 번호를 채움.
※ ERP(FiscalAPI) 발행 시 자동 입력은 계속 꺼짐(0378 auto_fill_sat_no). 이번 것은 SAT 에서 받은 실제 인보이스 기준.

## 2. 변경 파일
| 파일 | 내용 |
|---|---|
| refatrix-api/migrations/0379_cfdi_link_fill_satno.sql | cfdi_doc_invoices.filled_sat_no · filled_folio_no · fill_checked |
| refatrix-api/src/cfdiService.js | fillSalesFromSatDoc(cfdiId): SAT 번호 = UUID(대표 매출 1건, sat_no UNIQUE 확인) · No. de Folio = Serie-Folio(Serie 없으면 Folio, 묶인 매출 모두) · 빈칸/TMP-/ERP 시험 발행 번호일 때만 · SAT 번호 채우면 CRM 「OC Enviada」(kickOrderStatusByInvoice) · fillAllLinkedSat() 이전 연결분 · linkSatIssued 끝에 호출 · unlinkSatIssued 가 채운 값만 되돌림 |
| refatrix-api/src/satDownload.js | runCycle 에 fillAllLinkedSat · 「다른 인보이스 UUID」 판정에서 ERP 시험 발행 제외 |
| refatrix-api/src/routes/salesRoutes.js | SAT·Folio 저장 응답에 연결 후 최신 번호 |
| refatrix-api/test/sat_received.test.mjs | 21 테스트 |

## 3. 검증
PostgreSQL 16 새 DB(0379 두 번 안전) · sat_received 21 · cfdi_e2e 31 · cfdi_routes 14 · cfdi_front 13 · npm test 24.

## 4. 사용자 할 일
push → 배포 후 다음 수집(최대 20분) 때 이미 연결된 건 채움 · 인보이스 내역 (SAT) › 발행분 연결 › 「자동 연결 다시」 → 새로 연결되는 건 즉시 채움.

## 5. 주의
- 손으로 넣은 다른 번호는 덮어쓰지 않음(그 매출은 「발행분 연결」에서 확인).
- 다른 매출이 이미 그 UUID 를 쓰고 있으면 SAT 번호는 채우지 않음(UNIQUE).
- 0378 이 비운 매출 중 SAT 에 해당 인보이스가 없는 건(실제로는 Contpaqi 발행 안 한 매출)은 비어 있는 채로 남음.
