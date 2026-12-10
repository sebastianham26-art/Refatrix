# REFATRIX 인수인계 — 2026-12-10h · Contpaqi 발행분 REP 시작일 (인보이스 발행 시작일과 따로)

## 요청
인보이스는 내일(ERP 발행 시작일)부터 ERP 로 발행, REP 는 오늘 입금부터 ERP 에서.

## 변경
| 파일 | 내용 |
|---|---|
| refatrix-api/migrations/0381_cfdi_rep_ext_from.sql | cfdi_settings.rep_ext_from DATE |
| refatrix-api/src/cfdiService.js | loadSettings.rep_from · REP 대상 판정 = rep_from(없으면 go_live) 이후 입금 (pendingRep·repContext) · 제외 문구 「REP 시작일(…) 이전 입금」 |
| refatrix-api/src/routes/cfdiRoutes.js | GET/PUT /api/cfdi/settings rep_ext_from |
| refatrix-cfdi.html (cfdi1210h) | 설정 「Contpaqi 발행분 REP 시작일」 입력 · REP 안내문 |
| refatrix-cfdi-ui.js · refatrix-cfdi-received.html | 안내문 |
| test/sat_received.test.mjs | 22 (REP 시작일 따로 · 저장/조회) |

## 검증
PostgreSQL 16 새 DB(0381 두 번 안전) · sat_received 22 · cfdi_e2e 31 · cfdi_routes 14 · cfdi_front 13 · npm test 24.

## 사용자 할 일
push → CFDI 발행 (SAT) › 설정 › 「Contpaqi 발행분 REP 시작일」 = 오늘 · 「ERP 발행 시작일」 = 내일 → 저장. FiscalAPI 환경이 live 여야 함.
