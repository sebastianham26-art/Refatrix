# REFATRIX 인수인계 — 2026-12-09k · 발행분 1건 ↔ 매출 여러 건 묶음 연결 · 연결 취소

## 1. 목적
Contpaqi 인보이스 1건이 ERP 매출 여러 건을 합쳐 발행된 경우 하나만 연결되어 금액이 달라지던 문제 해결. 연결 후 되돌리기(연결 취소) 추가.

## 2. 변경 파일
| 파일 | 내용 |
|---|---|
| refatrix-api/migrations/0376_cfdi_doc_invoices.sql | cfdi_doc_invoices(cfdi_id, sales_invoice_id) — 기존 source='sat' 문서 채움 · cfdi_issued_unmatched.no_auto · resolved_invoice_ids |
| refatrix-api/src/cfdiService.js | activeInvoiceDoc·invoiceDocs 가 묶음 연결도 인식, invoiceDocs.group/group_total(금액 비교 = 묶음 합계) · linkSatIssued(xml, ids[]) 대표 매출 = 첫 번째, total_mismatch = 합계 비교, quote_no = 견적번호 모두 · unlinkSatIssued(cfdiId) (source='sat' 만) |
| refatrix-api/src/satDownload.js | 후보·검색에서 묶인 매출 제외 · resolveUnmatched(id, ids[]) 최대 50 · unlinkIssued(uuid) → 미연결로(no_auto) · 자동 연결은 no_auto/ignored 건 건너뜀 |
| refatrix-api/src/routes/satReceivedRoutes.js | link body invoice_ids[] (invoice_id 도 됨) · POST /api/sat-received/issued/:uuid/unlink (연결 권한) · 발행 목록 n_invoices·total_mismatch |
| refatrix-cfdi-received.html (rcv1209e) | 매출 찾기: 체크박스 다중 선택(검색 바꿔도 유지), 아래에 선택 건수·견적번호·합계·인보이스 금액·차이/일치, 「선택한 N건 묶어서 연결」 → 인보이스 보기·연결 취소. 미연결 탭 연결된 행·발행 목록에 「연결 취소」, 묶음 표시 |
| refatrix-api/test/sat_received.test.mjs | 14 테스트 |

## 3. 규칙
- 묶음: 모든 매출이 CFDI 없음이어야 함. RFC 다르면 확인 후(force). 대표 매출 = 첫 선택(PDF 고객·담당자 정보).
- 인보이스 출력: 묶인 매출 어느 것에서 눌러도 같은 인보이스. 금액 차이 표시는 묶음 합계 기준.
- 연결 취소: SAT 에서 가져온 문서만. cfdi_documents·파일·묶음 행 삭제, 매출 자료 변경 없음, 미연결로 돌아가고 다시 받아도 자동 연결 안 함. ERP 발행분은 409 not_sat.
- 자동 연결은 여전히 1:1(합계 조합은 자동으로 찾지 않음).

## 4. 권한
연결·연결 취소 director·sales_support·treasury·hr_admin.

## 5. 검증
PostgreSQL 16 새 DB(마이그레이션 두 번 안전) · sat_received 14 · cfdi_e2e 30 · cfdi_routes 13 · cfdi_front 13 · npm test 24 · Playwright(2건 선택→합계·차이→묶어 연결→연결 취소) 오류 0.

## 6. 사용자 할 일
push → 발행분 연결 › 매출 찾기 › 여러 건 체크 → 묶어서 연결. 잘못 연결한 건 「연결 취소」.

## 7. 주의
- 이미 하나만 연결해서 금액이 다른 건 → 「연결 취소」 후 다시 여러 건 골라 연결.

## 8. 남은 일
- 합계가 맞는 매출 조합 자동 제안(요청 시).
