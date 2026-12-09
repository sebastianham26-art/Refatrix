# REFATRIX 인수인계 — 2026-12-09i · 발행한 인보이스 목록 (SAT)

## 1. 목적
SAT 에서 내려받은 「발행한」 인보이스(ERP·Contpaqi 등 모든 프로그램 발행분)를 받은 인보이스처럼 목록으로 조회·검색·다운로드. 09h(매출 자동 연결)에 이어 NC·REP 까지 전부 보관.

## 2. 변경 파일
| 파일 | 내용 |
|---|---|
| refatrix-api/migrations/0375_sat_issued_list.sql | cfdi_received.direction('received'/'issued') + 인덱스 |
| refatrix-api/src/satDownload.js | 발행분 XML 을 direction='issued' 로 저장(I·E·P), I 만 매출 연결 시도 · new_count = 목록 신규 · 발행분 메타데이터(7일마다 90일) · 취소되면 연결된 cfdi_documents 도 cancelled · backfillIssuedList()(09h 로 연결·미연결에만 있던 것 채움, runCycle 마다 빈 결과) |
| refatrix-api/src/routes/satReceivedRoutes.js | list·suppliers 에 dir=issued(상대방 = 수신자), link=linked/unmatched 필터, 매출 연결(invoice_id·doc_source·unmatched_id), totals.n_unmatched, meta.issued_total, 연결된 발행분 PDF = ERP 양식 |
| refatrix-cfdi-received.html (rcv1209c) | 목록 위 「받은 인보이스 / 발행한 인보이스」 전환(주소 ?dir=issued 유지), 고객별 탭, 매출 연결 열·필터, 엑셀(CFDI_emitidos), 보관 현황에 발행 건수 |
| refatrix-api/test/sat_received.test.mjs | 10 테스트 |

## 3. 화면
받은 인보이스 메뉴 → 목록 탭 왼쪽 「발행한 인보이스」. 매출 연결 열: 「매출 #번호」(ERP 발행 / SAT 가져옴) · 「미연결 → 연결하기」(발행분 연결 탭으로) · NC/REP 는 「—」.

## 4. 권한
기존 cfdi_received 페이지 권한 그대로(디렉터·Mauricio·Maria).

## 5. 검증
PostgreSQL 16 새 DB 마이그레이션(두 번 실행 안전) · sat_received 10 · cfdi_e2e 30 · cfdi_routes 13 · cfdi_front 13 · npm test 24 · Playwright 전환·고객별·복귀 오류 0. 실제 SAT 연결은 받은 인보이스로 동작 확인됨(사용자), 발행분은 가짜 SAT 로만 시험.

## 6. 사용자 할 일
1. push.
2. 받은 인보이스 화면 → 「발행분도」 체크 확인.
3. 「기간 수집…」 → 대상 「발행한 인보이스」, 과거 시작일 ~ 오늘 (한 달씩 나뉨, 최대 24개월/회).
4. 목록 → 「발행한 인보이스」. 미연결은 「발행분 연결」 탭.

## 7. 주의
- 09h 이전에 요청한 발행분 중 NC·REP 는 저장되지 않았음 → 그 기간은 다시 요청해야 목록에 나옴(SAT 는 같은 기간 반복 요청을 제한할 수 있음).
- 메타데이터 자동 확인은 최근 90일만. 더 오래된 취소는 기간 요청에서 「메타데이터」로.

## 8. 남은 일
- 발행분 대시보드/월별 합계, 매출 장부와 금액 대사 리포트(요청 시).
