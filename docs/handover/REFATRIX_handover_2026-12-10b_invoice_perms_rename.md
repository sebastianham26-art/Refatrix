# REFATRIX 인수인계 — 2026-12-10b · 「인보이스 내역 (SAT)」 이름 변경 · CFDI 두 화면 사용자별 권한

## 1. 요청
① 받은 인보이스 화면에 발행 이력도 있으니 이름을 「인보이스 내역 (SAT)」으로. ② Maria 가 접속 못 함 — CFDI 발행 (SAT) / 인보이스 내역 (SAT) 접속 권한을 사용자별로 골라 주게.

## 2. 원인 (Maria)
nav 규칙: 영업(sales) 역할은 「재무」 메뉴가 숨겨지고(ROLE_HIDE_GROUPS), 「영업지원」 메뉴는 수금/정산·수입 권한이 있어야 나타남(GROUP_ANCHOR_KEYS). cfdiRecv 는 공유 화면이라 메뉴를 띄우지 못함 → 권한이 있어도 메뉴가 안 보임.

## 3. 변경 파일
| 파일 | 내용 |
|---|---|
| refatrix-api/migrations/0377_cfdi_page_perms.sql | 'cfdi' 권한을 기존 사용자에게 채움: 수금/정산·매출·재무 중 하나라도 있으면 — 발행 역할(영업지원·재무·인사총무재무)+수정이면 수정, 아니면 열람. 이미 있으면 그대로 |
| refatrix-api/src/cfdiService.js | canIssue = 디렉터 또는 'cfdi' 수정 (역할 무관) |
| refatrix-api/src/routes/cfdiRoutes.js | CFDI 화면 API = 'cfdi' · 인보이스 출력(PRINT) = cfdi·cfdi_received·수금/정산·매출·재무(+견적 팀) 그대로 · 발행 거부 안내 |
| refatrix-api/src/routes/satReceivedRoutes.js | 연결·연결 취소·무시 = 디렉터 또는 'cfdi_received' 수정 (역할 무관) |
| refatrix-api/src/roleDefaults.js | 새 영업지원·재무·인사총무재무 사용자 기본 'cfdi' 수정 |
| refatrix-nav.js | cfdiRecv 이름 「인보이스 내역 (SAT)」(ES Facturas SAT) · cfdi 권한 'cfdi' · 영업지원 메뉴 앵커에 cfdi·cfdiRecv |
| refatrix-users.html | 새 묶음 「인보이스 (SAT)」: CFDI 발행 (SAT) · 인보이스 내역 (SAT) (재무 묶음에서 이동) |
| refatrix-cfdi-received.html (rcv1210b) | 제목 「인보이스 내역 (SAT) — 받은/발행한」 · 보기만 안내 |
| refatrix-cfdi-ui.js | 발행 권한 없음 안내 문구 |
| test/cfdi_routes.test.mjs · test/sat_received.test.mjs | 15 · 19 테스트 |
| 모든 html | refatrix-nav.js?v=20261210a · refatrix-cfdi-ui.js?v=cfdi1210a |

## 4. 권한 정리
| 화면 | 열람 | 수정 |
|---|---|---|
| CFDI 발행 (SAT) — 'cfdi' | 목록·조회·PDF | 발행·취소·REP·메일·Prefactura |
| 인보이스 내역 (SAT) — 'cfdi_received' | 받은·발행 목록·PDF·엑셀 | 발행분 매출 연결·연결 취소·무시 |
e.firma 등록·기간 수집·설정은 계속 디렉터 전용. 매출 확정 목록 「인보이스 출력」은 예전 권한 그대로.

## 5. 검증
PostgreSQL 16 새 DB(0377 두 번 안전) · cfdi_routes 15 · sat_received 19 · cfdi_e2e 30 · cfdi_front 13 · npm test 24.

## 6. 사용자 할 일
push → 관리 › 사용자·권한 › Maria › 「인보이스 (SAT)」 두 항목 선택(수정/열람) → Maria 새로고침.
