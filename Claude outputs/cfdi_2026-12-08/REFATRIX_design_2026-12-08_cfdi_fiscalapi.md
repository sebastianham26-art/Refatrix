# REFATRIX · CFDI 4.0 발행 연동 설계 (FiscalAPI) — 2026-12-08

목업: `refatrix-cfdi-mockup.html` (build cfdimock2 — REP 탭 추가) — **승인 후 개발 착수**

## ① 결정 사항 (Sebastian, 2026-12-08)
- PAC = **FiscalAPI** (REST/JSON, 공식 Node SDK `fiscalapi`, 무료 샌드박스 test.fiscalapi.com / 운영 live.fiscalapi.com)
- 1단계 범위 = **Ingreso(판매) 발행 · 취소 · Egreso(Nota de crédito) · Complemento de pago(REP)** (REP 1단계 포함 — 2026-12-08 2차 결정)
- 현재 발행처 = Contpaqi/Aspel 계열 프로그램 → 전환 기간 동안 **수기 입력(지금 방식)도 유지**
- 발행 버튼 = **매출 세부 화면에서 영업지원(Maria)·재무·디렉터**
- SAT 취소가 확정돼도 **매출·재고·AR 자동 원복 없음** → 기존 「삭제요청 → 디렉터 승인」으로 처리
- Serie = **R(판매) · NC(Egreso) · P(REP)** 확정
- 발행지 CP = **몬테레이 본사 CP 하나** (메리다 지점 없음) — 설정 화면에 5자리 입력

## ② 비용 (FiscalAPI 공개가, IVA 포함)
- 기본 구독 $199/월 + 타임브레 선불(소멸 없음, 취소 포함)
- 1,000개 $1,183 (건당 1.18) · 2,000개 $2,018 (1.01) · 5,000개 $4,176 (0.84)
- 참고: Solución Factible·Interfactura는 가격 비공개(견적 필요)

## ③ 구조
```
ERP 매출 세부 ──[발행 전 점검]──▶ refatrix-api /api/cfdi/* ──(X-API-KEY, X-TENANT-KEY)──▶ FiscalAPI ──▶ SAT
                                   │ 결과: UUID·Serie-Folio·XML·PDF
                                   ▼
                     cfdi_documents (새 표) + sales_invoices.sat_no/folio_no + sales_invoice_files(XML/PDF)
```
- 발행자(Emisor): **FiscalAPI 대시보드에 Refatrix를 등록하고 CSD(.cer/.key·비밀번호)를 거기에 직접 업로드** → ERP는 `issuer.id`(참조)만 보냄. **CSD·비밀번호는 ERP DB에 저장하지 않음.**
- 수신자·품목: ERP 데이터로 값 전달(Por valores). ※ 발행자 참조 + 수신자 값 혼합 방식은 샌드박스에서 첫 번째로 확인할 항목.
- 키: 기존 「관리 › 외부 서비스 키」에 `FISCALAPI_API_KEY`, `FISCALAPI_TENANT`, `FISCALAPI_ENV`(test|live), `FISCALAPI_ISSUER_ID`.
- 중복 방지: `Idempotency-Key = rfx-inv-{invoice_id}-{try}` → 네트워크 끊겨 재시도해도 두 번 타임브라도 안 됨.

## ④ 발행 규칙 (Ingreso)
| 항목 | 값 |
|---|---|
| Serie | ERP 전용 `R` (Contpaqi Folio와 분리) · Folio는 FiscalAPI 연속번호 |
| Método / Forma | 외상(credit_days>0) → **PPD / 99** · 즉시결제 → **PUE / 01·03·04** (발행 시 선택) |
| Uso CFDI | 고객 기본값(없으면 G01) |
| 품목 | ClaveProdServ = `products.sat_code`(8자리, 없으면 발행 차단) · ClaveUnidad H87 · ObjetoImp 02 · IVA 002 Tasa 0.16 · 단가 = 할인 후 판매단가 · 설명 = "CTR코드 · 품명" |
| 기타 | Moneda MXN · Exportación 01 · LugarExpedición = 설정 CP |
| 금액 검사 | PAC 응답 Total ≠ ERP `total_mxn`(±0.01 초과) → 저장 안 하고 오류 표시 |
| RFC 없는 고객 | XAXX010101000 · PUBLICO EN GENERAL · 616 · S01 · CP=발행지 |

## ④-2 REP (Complemento de pago 2.0) 규칙
| 항목 | 값 |
|---|---|
| 대상 | ERP에서 발행(stamped)한 **PPD** 인보이스에 대한 `sales_payment_allocations.kind='cash'` 배분만. PUE·NC 반제·선수금·Contpaqi 수기 인보이스는 제외(제외 사유 표시) |
| 단위 | `sales_payments` 1건(입금 1건) = REP 1건, 배분된 인보이스를 `paidInvoices`로 묶음 |
| FechaPago / Monto | `pay_date` 12:00 / 포함 배분 합계 |
| FormaDePagoP | 입금 계좌(`account_id`)별 설정값(이체 03·현금 01), 발행 시 변경 가능 |
| Parcialidad | 같은 UUID의 유효 REP 수 + 1 |
| 이전 잔액 | CFDI 총액 − 이전 유효 REP 입금 − 유효 Egreso 금액 / 남은 잔액 = 이전 − 이번 |
| 세금 | 인보이스별 IVA 16% 비례(ObjetoImpDR 02) |
| 마감 | 입금 다음 달 5일 — 미발행 목록·D-day, 3일 전 빨강 |
| 반제 삭제/수정 | REP가 나간 입금이면 「REP 취소(02) 후 재발행」 경고 + 디렉터 승인 흐름 |
| 화면 | 수금(반제) 저장 직후 「이 입금의 REP 발행」 버튼 · CFDI 내역 「REP 미발행」 탭 · 인보이스 세부에 연결 REP 목록 |
- `cfdi_documents.kind`에 `P` 추가, 새 표 `cfdi_payment_docs`(cfdi_id, invoice_cfdi_id, allocation_id, partiality, prev_balance, amount, remaining)
- `account_cfdi_forms`(account_id → payment_form) 또는 `accounts.cfdi_payment_form` 컬럼
- API: `GET /api/cfdi/rep/preview/:paymentId`, `POST /api/cfdi/rep/:paymentId`, `GET /api/cfdi/rep/pending`

## ⑤ 데이터 변경 (예정 migration 0371~)
- `customers` + `fiscal_name`, `tax_regime`, `fiscal_zip`, `cfdi_use`(기본 G01), `cfdi_email`, `fiscal_checked_at`
- `products` — `sat_code` 기존 사용, + `sat_unit`(기본 H87)
- **새 표 `cfdi_documents`**: id, kind(I/E), sales_invoice_id, nota_credito_id, fiscalapi_id, uuid(UNIQUE), serie, folio, total_mxn, payment_method, payment_form, cfdi_use, status(`stamped|cancel_requested|cancelled|cancel_rejected|error`), error_code, error_msg, env(test|live), stamped_at, stamped_by, cancel_reason, replacement_uuid, cancel_requested_at/by, cancelled_at, request_json, response_json
- 발행 성공 시 `sales_invoices.sat_no = UUID`, `folio_no = R-1001`, XML·PDF를 `sales_invoice_files`에 저장, SAT 번호 수기 수정 잠금
- Egreso 발행 시 `notas_credito.cfdi_uuid` 기록(컬럼 이미 있음)

## ⑥ API (refatrix-api/src/routes/cfdiRoutes.js)
- `GET  /api/cfdi/preview/:invoiceId` — 점검 목록(고객 세무정보·Clave SAT·금액·환경·잔액) + FiscalAPI RFC 검증
- `POST /api/cfdi/stamp/:invoiceId` — Ingreso 발행
- `POST /api/cfdi/egreso/:ncId` — NC 승인 건 Egreso 발행(관계 01, 원 UUID)
- `POST /api/cfdi/:id/cancel` — {motivo 01~04, replacement_uuid?} · 디렉터 PIN
- `POST /api/cfdi/:id/status` — SAT 상태 조회 · 크론 하루 2회로 `cancel_requested` 갱신
- `POST /api/cfdi/:id/send` — 메일 재발송 · `GET /api/cfdi` 내역/엑셀 · `GET /api/cfdi/:id/xml|pdf`
- 권한: `role IN (director, sales_support, treasury)`만 발행·취소요청, 취소는 디렉터 PIN

## ⑦ 오픈 이슈
1. ~~REP~~ → 1단계 포함 (결정)
2. ~~취소 시 원복~~ → 자동 원복 없음, 삭제요청→디렉터 승인 (결정)
3. ~~Serie~~ → R / NC / P (결정)
4. ~~발행지 CP~~ → 몬테레이 본사 CP (결정, 숫자는 설정에서 입력)
5. 고객 세무정보 백필 — Constancia(CSF) 첨부 고객은 AI로 읽어 채우고 사람이 확인. 거래 고객 우선
6. 전환 시점 — 특정 날짜부터 신규 매출은 ERP 발행, 이전 Contpaqi 발행분의 REP는 Contpaqi에서 계속

## ⑧ Sebastian이 할 일 (개발 시작 전)
1. test.fiscalapi.com 가입 → Refatrix를 발행자(Persona)로 등록 → **CSD(.cer/.key) 업로드는 직접** (비밀번호를 Claude·ERP에 주지 않기)
2. 테스트 API Key·Tenant Key를 ERP 「외부 서비스 키」에 입력
3. 운영 전환 시: live 계정 구독($199/월) + 타임브레 패키지 구매 + 필요 시 carta manifiesto(FIEL 서명)
4. 목업 승인 / 오픈 이슈 1~5 답변

## 다음 단계
목업 승인 → 백엔드(migration·cfdiRoutes·FiscalAPI 어댑터·크론) → 매출 세부·고객·NC·설정 화면 → 샌드박스 E2E(발행·취소·Egreso) → 운영 전환
