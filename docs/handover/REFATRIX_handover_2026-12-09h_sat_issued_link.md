# REFATRIX 인수인계 — 2026-12-09h · SAT 발행분(Contpaqi 등) 내려받아 매출 연결

## 1. 목적
다른 프로그램(Contpaqi·Aspel 등)에서 발행한 과거·현재 인보이스를 SAT Descarga Masiva(e.firma)로 내려받아 매출에 연결 → 매출 확정 목록 「인보이스 출력」이 ERP 양식(PDF)으로 나옴. (예: Q-2026-0448, UUID 725DB30E…)

## 2. 변경 파일
| 파일 | 내용 |
|---|---|
| refatrix-api/migrations/0374_sat_issued.sql | cfdi_documents.source('erp'/'fiscalapi'/'sat'), sat_fiel.issued_enabled, cfdi_issued_unmatched |
| refatrix-api/src/cfdiService.js | linkSatIssued(), source='sat' 문서는 REP·NC 대상 제외, 취소·상태조회 external_doc |
| refatrix-api/src/satDownload.js | download_type issued(요청·자동), matchIssued, importIssuedXml, resolveUnmatched |
| refatrix-api/src/routes/satReceivedRoutes.js | meta 에 발행분 수, GET unmatched, POST unmatched/:id/link·ignore, 설정 issued_enabled, 요청 download_type |
| refatrix-cfdi-received.html (rcv1209b) | 「발행분 연결」 탭, 기간 수집 대상 선택(받은/발행한), 「발행분도」 자동 체크, 수집 기록 대상 열 |
| refatrix-cfdi-ui.js (cfdi1209c), refatrix-cfdi.html, refatrix-sales.html | SAT 가져온 문서: 안내 표시, 취소·대체·상태조회 버튼 숨김 |
| test/sat_received.test.mjs, test/cfdi_e2e.test.mjs | 발행분 매칭·연결·미연결·제외 테스트 |

## 3. 자동 연결 규칙
1. 발행자 RFC = cfdi_settings.issuer_rfc, 종류 I(Ingreso)만. E·P(NC·REP)는 건너뜀.
2. 이미 ERP 에 같은 UUID → 건너뜀(중복 없음).
3. 매출 SAT 번호 = UUID → 연결.
4. 고객 RFC 같음 · 총액 ±0.01 · 발행일 ±5일 · posted · CFDI 없음 · SAT 번호가 UUID 아님 → 후보가 딱 하나면 연결. XAXX010101000 은 RFC 없는 고객만.
5. 그 밖 → cfdi_issued_unmatched(후보 최대 10건) → 화면에서 연결/무시. 연결 시 고객 RFC 검사.

연결된 문서: env live · status stamped · source sat · XML 보관 · ERP 양식 PDF 생성.

## 4. 권한
- 목록 보기: cfdi_received 페이지 권한.
- 연결/무시: director · sales_support · treasury · hr_admin.
- e.firma·기간 수집·설정: 디렉터.

## 5. 자동 수집
매일: 받은 XML 최근 4일 + (issued_enabled 이면) 발행 XML 최근 4일. 7일마다 받은 메타데이터 90일.

## 6. 검증
node --check · PostgreSQL 16 새 DB 마이그레이션 · cfdi_e2e 30 · cfdi_routes 13 · sat_received 8 · cfdi_front 13 · npm test 24 · Playwright(발행분 탭·연결 클릭) 오류 0. 라이브러리 validate(): issued+xml 상태필터 없이 통과.
실제 SAT 연결은 미검증(가짜 SAT 로 시험).

## 7. 사용자 할 일
1. GitHub Desktop 으로 push(09g 포함).
2. 받은 인보이스 화면 → e.firma 등록(.cer · .key · 비밀번호, 화면에서 직접).
3. 「기간 수집…」 → 대상 「발행한 인보이스」, 시작일(예: 2025-01-01) ~ 오늘. 한 달씩 나뉘어 처리(20분 주기, SAT 처리에 수 시간 걸릴 수 있음).
4. 「발행분 연결」 탭에서 미연결 건 연결.

## 8. 남은 일 / 주의
- SAT 발행분 취소 반영은 아직 메타데이터(받은 것만) — 발행분 취소 동기화는 다음 단계.
- 다른 프로그램 발행분의 REP·NC·취소는 그 프로그램에서.
- FiscalAPI 목록 응답 형태 미검증(importByUuid).
