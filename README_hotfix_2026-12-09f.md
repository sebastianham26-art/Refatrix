# REFATRIX 핫픽스 — 2026-12-09f · 인보이스 출력: SAT 번호(UUID)만 입력된 매출도 CFDI 양식으로

기준: live 50fe1c5 · 마이그레이션 없음

## 원인
Q-2026-0448 처럼 FiscalAPI 대시보드 등 ERP 밖에서 발행하고 매출에 SAT 번호(UUID)만 입력한 건은
ERP 에 CFDI 기록(XML)이 없어 우리 양식을 만들 수 없었음.

## 변경
「인보이스 출력」을 누르면 SAT 번호가 UUID 인데 기록이 없을 때:
1. FiscalAPI 목록에서 그 UUID 를 찾아 XML 을 받아 옴
2. 안전 확인: XML UUID = 매출 SAT 번호 · 수신자 RFC = 고객 RFC · 유형 I (총액 차이는 표시만)
3. ERP CFDI 기록으로 연결 → 우리 양식 PDF 생성 → 출력 (다음부터 바로)
못 찾으면(다른 PAC·다른 환경 test/live) 노란 상자에 이유 + 기존 내역서

## 레포 경로 (덮어쓰기)
| 레포 경로 | 내용 |
|---|---|
| refatrix-api/src/cfdiService.js | importByUuid · invoiceDocs UUID 로도 찾기 |
| refatrix-api/src/fiscalapi.js | FiscalAPI 인보이스 목록 호출 |
| refatrix-api/src/routes/cfdiRoutes.js | POST /api/cfdi/invoice/:id/import-uuid (인쇄 권한·팀 가시성) |
| refatrix-api/test/cfdi_e2e.test.mjs | 30개 |
| refatrix-funnel.html | 인보이스 출력에서 자동 가져오기 (build 20261209fk) |

## 검증
실제 PostgreSQL: CFDI E2E 30/30 · 라우트 13/13 · 받은 CFDI 5/5 · 화면 13/13 · Playwright(Chrome) 가져오기 → CFDI PDF 표시
