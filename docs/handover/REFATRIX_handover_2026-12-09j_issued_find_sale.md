# REFATRIX 인수인계 — 2026-12-09j · 발행분 연결 「매출 찾기」 · 연결 후 인보이스 보기

## 1. 목적
「발행분 연결」 탭의 「매출 #」(ERP 내부 번호) 입력이 쓸 수 없어서, 견적번호·금액·날짜로 매출을 골라 연결하게 바꿈. 연결되면 바로 인보이스(ERP 양식 PDF)를 볼 수 있게 함.

## 2. 변경 파일
| 파일 | 내용 |
|---|---|
| refatrix-api/src/satDownload.js | unmatchedOptions(id, q) — 검색어 없으면 같은 RFC 고객(XAXX 는 RFC 없는 고객)의 CFDI 없는 매출을 금액·날짜 가까운 순, 검색어 있으면 모든 고객에서 견적번호·SAT 번호·고객명/코드/RFC·금액(±1)·매출 #. resolveUnmatched(..., {force}) — RFC 다르면 need_confirm, force 면 연결 |
| refatrix-api/src/routes/satReceivedRoutes.js | GET /api/sat-received/unmatched/:id/options?q= · POST link 에 force, 응답에 invoice_id·quote_no · GET /api/sat-received/by-uuid/:uuid/pdf(연결분 ERP 양식, 아니면 XML 일반 양식) · 후보·발행 목록에 quote_no |
| refatrix-cfdi-received.html (rcv1209d) | 미연결 행: 「매출 찾기」·「PDF」·「무시」. 매출 찾기 창: CFDI 요약·CFDI 보기, 검색, 견적번호/매출일(날짜 차)/고객(RFC 다르면 빨간 표시)/금액/차이(일치)/SAT 번호, 연결 → RFC 다르면 확인창 → 「🧾 인보이스 보기」. 연결된 행은 초록 「✓ 연결됨 Q-…」+「🧾 인보이스 보기」. 발행 목록 매출 연결 열 = 견적번호 버튼 → ERP 양식 PDF |
| refatrix-api/test/sat_received.test.mjs | 12 테스트 |

## 3. 규칙
- 이미 CFDI 가 있는 매출, SAT 번호가 UUID 인 매출, 삭제된 매출은 목록에 안 나옴.
- RFC 가 다르거나 ERP 고객 RFC 가 비어 있으면 확인 후 연결(감사 로그 detail.force=true). 고객 마스터 RFC 는 바꾸지 않음.
- 금액이 다르면 total_mismatch 표시(09h 와 같음).

## 4. 권한
보기 cfdi_received · 연결/무시 director·sales_support·treasury·hr_admin(변경 없음).

## 5. 검증
PostgreSQL 16 새 DB · sat_received 12 · cfdi_e2e 30 · cfdi_routes 13 · cfdi_front 13 · npm test 24 · Playwright(매출 찾기 → 연결 → 연결됨 행·인보이스 보기) 오류 0.

## 6. 사용자 할 일
push → 받은 인보이스 › 발행분 연결 › 「매출 찾기」.

## 7. 주의
- ERP 에 매출 자체가 없는 발행분(Contpaqi 만 발행)은 연결할 수 없음 → 「무시」 또는 매출 확정 후 연결.
- 폴더의 metaAssign 등 미커밋 변경은 이 작업과 무관.

## 8. 남은 일
- 고객 RFC 비어 있을 때 연결하면서 고객 마스터 RFC 채우기(요청 시).
