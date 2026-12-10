# REFATRIX 인수인계 — 2026-12-10g · Contpaqi 발행 인보이스의 REP 도 ERP 에서

## 1. 요청 (Sebastian)
Contpaqi 에서 발행한 인보이스의 REP(Complemento de pago)도 ERP 에서 보내도록.

## 2. 규칙
- 대상: 「인보이스 내역 (SAT)」에서 매출과 연결된 Contpaqi 발행 PPD 인보이스(source='sat').
- 언제부터: **FiscalAPI 운영(live)** 이고 **ERP 발행 시작일(go_live_date) 이후 입금**만. 그 전·시험 모드는 Contpaqi 에서 REP(이중 발행·누락 방지). 제외 이유가 점검 화면에 표시됨.
- 회차·잔액: SAT 에서 받은 Contpaqi REP(P)의 DoctoRelacionado 를 cfdi_ext_rep_docs 에 쌓고, 마지막 회차 + ERP REP 수 + 1, 잔액 = 마지막 ImpSaldoInsoluto − ERP REP 지급액. 취소된 Contpaqi REP(메타데이터 cancelado)는 제외.
- 이중 방지: 같은 입금일 · 금액 ±1 의 Contpaqi REP 가 있으면 그 입금은 REP 미발행 목록·REP 에서 빠짐.
- 묶음(여러 매출 → 인보이스 1건): 대표 매출 하나로 모아 DoctoRelacionado 한 줄.

## 3. 변경 파일
| 파일 | 내용 |
|---|---|
| refatrix-api/migrations/0380_cfdi_ext_rep.sql | cfdi_ext_rep_docs |
| refatrix-api/src/cfdi.js | planRep: skip(제외 이유) · base(외부 잔액) · 문구 |
| refatrix-api/src/cfdiService.js | repInvoiceDoc · extRepSummary · repContext(묶음·외부 이력·이중 방지·live/시작일) · pendingRep(Contpaqi 분 포함 조건) |
| refatrix-api/src/satDownload.js | recordExtRep(발행 P 받을 때) · backfillExtRep(runCycle) |
| refatrix-cfdi.html · refatrix-cfdi-ui.js · refatrix-cfdi-received.html | REP 안내 문구 |
| refatrix-api/test/sat_received.test.mjs | 22 테스트 |

## 4. 검증
PostgreSQL 16 새 DB(0380 두 번 안전) · sat_received 22 · cfdi_e2e 31 · cfdi_routes 14 · cfdi_front 13 · npm test 24.

## 5. 사용자 할 일
push. 운영 전환하는 날 CFDI 발행 › 설정 › 「ERP 발행 시작일」 = 전환일 → 그날 이후 입금은 ERP 에서(입금 등록 → 수금/정산 반제 → CFDI 발행 › REP 미발행 → REP 발행). 그 전까지는 Contpaqi 에서 REP. 전환 전에 「기간 수집」으로 발행분(매출 인보이스)을 최근까지 받아 Contpaqi REP 이력이 들어와 있게 할 것.
