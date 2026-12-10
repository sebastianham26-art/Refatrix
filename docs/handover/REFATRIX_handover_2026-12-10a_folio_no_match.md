# REFATRIX 인수인계 — 2026-12-10a · 발행분 자동 연결에 No. de Folio 사용 · 저장 즉시 연결

## 1. 원인 (사용자: "serie·folio 가 매출확정에 입력돼 있는데 왜 자동 후보를 못 찾나")
1. 매출확정 「No. de Folio」는 sales_invoices.folio_no(0112) 인데, 자동 연결·매출 찾기가 sat_no 만 봤음.
2. 자동 연결이 SAT 에서 XML 을 받을 때 한 번만 돌아, 나중에 SAT 번호·Folio 를 입력해도 다시 맞추지 않았음.
3. 후보에서 SAT 번호에 UUID 가 적힌 매출을 모두 뺐음(대부분의 매출이 빠짐).

## 2. 변경 파일
| 파일 | 내용 |
|---|---|
| refatrix-api/src/satDownload.js | 번호 정규화 normNo/NORM_SQL('FPG-006'='FPG 6'='FPG6') · matchIssued 새 순서: ① SAT 번호 안 UUID = 이 UUID(여러 매출이면 묶음) ② folio_no 또는 sat_no = Serie+Folio(±120일, 여러 건이면 합계 ±1 일 때 묶음 · 하나면 금액 달라도 연결) ③ 폴리오 숫자만 + 금액 ±1 + ±120일 ④ RFC·금액·±5일 · 「이미 아는 다른 인보이스 UUID」가 적힌 매출만 제외 · rematchOpen()(runCycle 마다) · rematchForInvoice(id) · 매출 찾기: folio_no 표시·검색, 폴리오/UUID 일치 먼저, 같은 RFC 매출이 없으면 비슷한 후보 |
| refatrix-api/src/routes/satReceivedRoutes.js | POST /api/sat-received/unmatched/rematch · 후보에 folio_no |
| refatrix-api/src/routes/salesRoutes.js | POST /api/sales/:id/sat-no 저장 후 rematchForInvoice → cfdi_linked 반환 · SAT 에서 가져온 연결이면 번호 수정 허용 |
| refatrix-api/src/cfdiService.js | invoiceCfdiGuard: source 반환, SAT 가져온 연결이면 「발행분 연결에서 연결 취소」 안내 |
| refatrix-cfdi-received.html (rcv1210a) | 「자동 연결 다시」 버튼 · 매출 찾기 No. de Folio 열·폴리오/UUID 일치 표시 · 안내문 규칙 |
| refatrix-funnel.html (20261210a) | SAT·Folio 저장 시 연결되면 「인보이스와 연결됨」 메시지 |
| refatrix-api/test/sat_received.test.mjs | 19 테스트(테스트 날짜 의존 수정 포함) |

## 3. 검증
PostgreSQL 16 새 DB · sat_received 19 · cfdi_e2e 30 · cfdi_routes 13 · cfdi_front 13 · npm test 24.

## 4. 사용자 할 일
push → 받은 인보이스 › 발행분 연결 › 「자동 연결 다시」 한 번(배포 후 다음 수집 때도 자동 실행).

## 5. 주의
- 연결 취소·무시한 건은 자동으로 다시 연결하지 않음.
- ②는 번호가 확실하므로 금액이 달라도 연결(「금액 다름」 표시) — 잘못이면 연결 취소.
