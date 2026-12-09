# REFATRIX 인수인계 — 2026-12-09b · CFDI 인쇄본(PDF) ERP 자체 생성 + ERP 메일 발송 + 발행 전 Prefactura

> build: `cfdi1209b` (CFDI 화면) · `sl1209b` (매출 등록)
> 09a 를 포함한 누적본입니다 — 09a 를 아직 배포하지 않았다면 이것만 배포하세요. · 마이그레이션 `0372_cfdi_pdf_mail.sql`
> 전제: 2026-12-08g 패키지(cfdi_fiscal_inline)까지 배포된 상태. 이 패키지의 파일은 그 위에 누적된 전체본입니다.

## ① 설명

Sebastian 결정(2026-12-09, B 방법): FiscalAPI 기본 PDF 대신 **지금 쓰는 Factura 58 양식**을 ERP 가 타임브라도된 XML 로 직접 만든다.

| 항목 | 내용 |
|---|---|
| 양식 | Factura 58 배치 그대로(로고·증명정보·Emisor·Receptor·품목표 9열·CFDI relacionados·합계·은행·Sellos·Cadena original) |
| 추가 항목 | Serie-Folio(R-58) · 발행일시 · Hoja x de N · Condiciones de pago/Vence · Moneda/Exportación · ERP 고객코드 · 단위(H87 Pieza) · Referencia de pago(R-58) · PPD → REP 안내 문구 |
| 영업사원·문의 | 「Atención y dudas」 상자: 담당 영업사원 이름·전화(매출 담당자의 WhatsApp 번호) + 인보이스 문의 연락처 + **QR**(WhatsApp wa.me, 없으면 영업사원 번호 → 문의 메일 순) |
| OC | 매출의 원 **견적번호**(자동) + **고객 발주번호**(발행 창에서 입력 · 견적의 발주번호가 기본값) |
| 법적 내용 | 금액·수량·UUID·Sellos 는 모두 **XML 에서** 읽음(ERP 값으로 덮어쓰지 않음). ERP 는 보조코드·EAN·품명·고객코드·주소·영업사원·견적번호만 |
| 메일 | FiscalAPI 메일 대신 **ERP 가 SMTP 로 직접** 발송(PDF+XML 첨부). 보내는 주소·이름·CC·BCC·회신 주소는 **CFDI 발행 › 설정**, 메일 서버 접속은 **관리 › 외부 서비스 키 「메일 발송(SMTP)」** |
| 받는 사람 | 고객 세무정보의 CFDI 메일이 기본 · 발행 창과 「메일」 창에서 바꿔 입력(여러 개는 쉼표) |
| 시험 표시 | test 환경 문서는 PDF 에 「PRUEBA · SIN VALIDEZ FISCAL」 워터마크, 메일 제목에 [PRUEBA] |
| I·E·P | 판매(I) · Nota de crédito(E) · REP(P, 결제 보완 표 포함) 모두 같은 양식 |
| **Prefactura (09b)** | 매출 확정 후 **SAT 로 보내기 전** 같은 양식의 PDF. SAT 로 보낼 요청 본문을 그대로 그려서 금액·품목·Método/Forma/Uso 가 실제 발행과 같음. 「PREFACTURA · SIN VALIDEZ FISCAL」 워터마크 · Serie-Folio 는 다음 번호(provisional) · Folio fiscal/Sellos/SAT QR 자리는 「timbrar 때 부여」 안내. **저장·번호 소모·PAC 호출 없음**. 발행이 막히는 상태(RFC·Clave SAT·금액 불일치 등)면 만들지 않음. 영업 포함 CFDI 화면 접근자 누구나 |
| Prefactura 버튼 | ① 미발행 매출 목록 「Prefactura」 ② 발행 전 점검 창 「📄 Prefactura PDF」(지금 고른 Método·Forma·Uso·발주번호 반영) ③ 매출 등록 화면 CFDI 상자(미발행일 때) |
| 함께 처리 | 지난번 제안한 **환경 가드**: test 때 남은 「결과 모름」 문서를 live 키로 다시 보내지 않음(워커·재시도 모두). 디렉터는 목록의 「정리」로 오류 처리 |

## ② 배포 단계

1. **백엔드 push** (GitHub Desktop) — 아래 ④ 표의 `refatrix-api/…` 파일 전부. `package.json`·`package-lock.json` 에 새 패키지 3개(pdfkit · qrcode · nodemailer)가 들어가므로 Railway 가 설치합니다.
2. Railway **Success** 확인 (빌드가 평소보다 30초~1분 길 수 있음)
3. `npm run migrate` → `apply 0372_cfdi_pdf_mail.sql`
4. **프론트 push** — `refatrix-cfdi.html` · `refatrix-cfdi-ui.js` · `refatrix-sales.html`
5. `Ctrl+Shift+R` → 탭 제목에 `cfdi1209b` / `sl1209b` 확인
6. **메일 서버 설정** (메일을 보내려면 필요)
   - 관리 › 외부 서비스 키 › **메일 발송 (SMTP · CFDI 인보이스)**: SMTP 호스트 · 포트(465/587) · 계정(메일 주소) · 비밀번호 → 「연결 테스트」
   - Gmail/Google Workspace: `smtp.gmail.com` · 465 · 비밀번호는 2단계 인증의 **앱 비밀번호**
   - Outlook/Microsoft 365: `smtp.office365.com` · 587 (SSL 칸 비움)
   - 도메인 메일(refatrix.com.mx)은 메일 호스팅의 SMTP 안내값
   - ⚠ 비밀번호는 채팅·WhatsApp·메일로 보내지 말고 화면에 직접 입력
7. CFDI 발행 › 설정 › **인쇄본(PDF) · 메일 발송**: 보내는 주소 · 문의 WhatsApp/메일 · CC/BCC 입력 → 저장 → 「시험 메일」

## ③ 테스트 방법 (test 환경)

1. 미발행 매출 → 「발행 전 점검」 창에 **OC · 견적번호(자동)**, **OC · 고객 발주번호**, **받을 메일** 칸이 보이는지
2. 발행 → 목록 「PDF」 다운로드 → Factura 58 양식 + 빨간 「PRUEBA」 워터마크 · R-xx · 견적/발주번호 · 영업사원 상자 · QR 2개(문의·SAT)
3. 휴대폰으로 문의 QR 스캔 → WhatsApp 이 「Hola, tengo una consulta sobre la factura R-xx」로 열리는지
4. 메일 수신함: 제목 `Factura R-xx · REFATRIX [PRUEBA]`, 첨부 PDF·XML, BCC 사본
5. 설정에서 Clave SAT 설명을 바꾼 뒤 목록 「PDF↻」 → 새 설명이 품목표에 반영(UUID·XML 그대로)
6. 매출 세부 패널: 「✉ 메일」 창에서 다른 주소로 재발송 · 「PDF 다시 만들기」
7. **Prefactura**: 미발행 매출 목록 「Prefactura」 → PDF 에 PREFACTURA 워터마크·R-(다음번호) provisional · 금액이 점검 창과 같은지 → 발행 내역에 아무것도 안 생기고 다음 번호 그대로인지 → 발행 후 같은 매출의 Prefactura 는 「이미 SAT 발행됨」

## ④ 변경 파일 (레포 경로)

| 레포 경로 | 구분 | 내용 |
|---|---|---|
| `refatrix-api/package.json` | 수정 | pdfkit ^0.17.2 · qrcode ^1.5.4 · nodemailer ^7.0.13 |
| `refatrix-api/package-lock.json` | 수정 | 위 패키지 잠금 |
| `refatrix-api/migrations/0372_cfdi_pdf_mail.sql` | **신규** | cfdi_settings 인쇄본·메일 칸(Factura 58 값으로 채움) · cfdi_documents customer_po/quote_no/pdf_built_at/email_error |
| `refatrix-api/src/cfdiPdf.js` | **신규** | XML 파서 · 금액 글자(스페인어) · SAT/문의 QR · PDF 생성 · Prefactura(cfdiFromPayload·draft 모드) |
| `refatrix-api/src/cfdiMail.js` | **신규** | SMTP 발송 · 스페인어 본문 · 주소 검사 · 오류 안내 |
| `refatrix-api/src/assets/refatrix-invoice-logo.png` | **신규** | Factura 58 의 로고 |
| `refatrix-api/src/cfdiService.js` | 수정 | ERP 인쇄본 생성·저장 · SMTP 메일 · OC 스냅샷 · PDF 다시 만들기 · 환경 가드 · 정리 · draftIngresoPdf |
| `refatrix-api/src/routes/cfdiRoutes.js` | 수정 | `PUT /api/cfdi/settings/print-mail` · `POST /api/cfdi/mail/test` · `POST /api/cfdi/docs/:id/pdf` · `POST /api/cfdi/docs/:id/abandon` · `POST /api/cfdi/invoice/:id/draft-pdf` · meta 에 mail_ready |
| `refatrix-api/src/secrets.js` | 수정 | 외부 서비스 키 「smtp」(SMTP_HOST·PORT·SECURE·USER·PASS) + 연결 테스트 |
| `refatrix-api/test/cfdi_e2e.test.mjs` | 수정 | 28개 |
| `refatrix-api/test/cfdi_routes.test.mjs` | 수정 | 12개 |
| `refatrix-api/test/cfdi_front.test.mjs` | 수정 | 13개 |
| `refatrix-cfdi.html` | 수정 | 설정 › 인쇄본·메일 카드 · 목록 PDF↻ · 정리 · 메일 상태 · 미발행 목록 Prefactura (cfdi1209b) |
| `refatrix-cfdi-ui.js` | 수정 | 발행 창 OC·받을 메일·Prefactura · 메일 창 · PDF 다시 만들기 · 매출 패널 Prefactura (cfdi1209b) |
| `refatrix-sales.html` | 수정 | ui.js 캐시 버전만 (sl1209b) |

## ⑤ 검증 결과

- `node --check`: 백엔드 6개 · 프론트 ui.js · html 인라인 스크립트(cfdi·sales) 통과
- `pglast`: 0372 파싱 통과 · 실제 PostgreSQL 16 에서 0001~0372 적용, 0372 두 번 실행 안전
- 실제 PostgreSQL E2E **28/28** — Prefactura: 막힌 상태면 거절 · 저장/번호/PAC 호출 없음 · 같은 금액 · 발행 후 거절 · — 발행 → XML·ERP PDF 저장(FiscalAPI PDF·send 호출 0) · OC(견적+발주) · SMTP(받는사람·BCC·보내는주소·PDF/XML 첨부·[PRUEBA]) · PDF 다시 만들기(매출 첨부 중복 없음) · 여러 주소/형식 오류 · I·E·P 인쇄본 · test→live 환경 가드·정리
- 라우트 **12/12** — 인쇄본·메일 설정 디렉터만 · CLABE 18자리 · 메일 형식 · Clave SAT 설명 8자리만 · SMTP 없으면 시험 메일 409 · 정리 디렉터만
- 화면(jsdom) **13/13** — Prefactura(점검 창 값 반영 · 목록 버튼 · 영업도 가능 · 막힘 사유 표시) · 발행 창 OC·받을 메일 편집 → 보낸 본문 · 설정 카드 값 표시·줄 검사·저장 · 패널 PDF 다시 만들기 · 메일 창
- 기존 로직 테스트 24/24
- nodemailer 실제 MIME 조립 확인 · Playwright(Chrome) 화면 캡처: 설정 카드 · 발행 창 콘솔 오류 0
- PDF 렌더: Factura 58 값으로 2쪽 · 품목 240줄 4쪽(머리글 반복·Hoja x de 4) · Egreso · REP(결제 보완 표)

## ⑥ 결정사항 (2026-12-09 Sebastian)

- B 방법: ERP 가 Factura 58 양식으로 PDF 를 직접 만든다
- 추가: Serie-Folio·발행일시·Hoja · 결제조건·만기·Moneda/Exportación · ERP 고객코드·단위 · 입금 참조번호·PPD REP 안내 · **영업사원 이름 + 인보이스 문의 연락처 QR**
- OC = **매출의 원 견적번호 + 고객 발주번호**
- 메일 = **ERP 에서 발송**, 주소는 **설정에서 입력**
- 같은 양식을 **매출 확정 후 SAT 발송 전(Prefactura)** 에도 사용

## ⑦ 오픈 이슈

- **메일 서버 계정이 필요**합니다 — 어느 메일(Google Workspace / Microsoft 365 / 도메인 호스팅)로 보낼지 정해서 SMTP 를 넣어야 자동 발송이 됩니다. 넣기 전에는 발행·PDF·XML 은 정상이고 메일만 안 나갑니다(발행 창에 안내).
- 인보이스 문의 WhatsApp 번호(설정)가 비어 있으면 QR 은 담당 영업사원 번호로 만들어집니다 — 회사 번호로 받으려면 설정에 입력.
- Clave SAT 설명은 Factura 58 의 3개(25174203·25172000·25172013)만 채워 두었습니다. 다른 코드(25172004·25172007·25172009·25174200·25174207·25174901 등)는 설정에서 SAT 카탈로그 명칭으로 추가해 주세요(없으면 코드만 인쇄).
- 이미 발행된 문서(R-58 등)는 FiscalAPI PDF 가 저장돼 있습니다 → 목록 「PDF↻」로 새 양식으로 바꿀 수 있음.
- Prefactura 의 Serie-Folio 는 「다음 번호」라 그사이 다른 매출이 먼저 발행되면 실제 번호가 달라질 수 있습니다(PDF 에 provisional 표기).
- Prefactura 메일 발송은 아직 없음(다운로드만) — 필요하면 추가.
- 남은 확인: 키트(K…) Clave SAT · anticipo REP · Egreso 기본 Forma 15 (회계사 확인)

## ⑧ 다음 액션

1. 배포(②) → test 환경에서 ③ 확인
2. 메일 계정 결정 → 외부 서비스 키에 SMTP 입력 → 설정 › 「시험 메일」
3. 설정에 문의 WhatsApp · CC/BCC · Clave SAT 설명 추가
4. 이상 없으면 운영(live) 전환
