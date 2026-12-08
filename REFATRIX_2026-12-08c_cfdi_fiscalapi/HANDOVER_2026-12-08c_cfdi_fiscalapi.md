# REFATRIX 인수인계 · 2026-12-08c · CFDI 발행(SAT) — FiscalAPI 연동 1단계

기준 커밋: `5b300d9` (main, 2026-12-08 12:06) — 이 뒤에 다른 push 가 있었다면 덮어쓰기 전에 알려 주세요.
migration: **0371_cfdi.sql** · build: `cfdi1208a`(CFDI 화면) · `sl1208cf`(매출) · `20261208cf`(수금/정산) · nav `20261208a`

---

## ① 설명

재무·영업지원 메뉴에 **「CFDI 발행 (SAT)」** 화면을 새로 만들었습니다. ERP 에서 FiscalAPI(PAC)를 불러 SAT 인보이스를 발행·관리합니다.

| 기능 | 어디서 | 내용 |
|---|---|---|
| 판매 인보이스(I) | 매출 세부 「CFDI (SAT 인보이스)」 카드 · CFDI › 미발행 매출 | 발행 전 점검 → 타임브라도 → UUID·Serie-Folio 가 SAT 번호 칸에 자동 · XML/PDF 매출 첨부에 저장 · 고객 메일 |
| 외상/즉시결제 | 미리보기 | 외상일>0 → **PPD · 99**, 0 → **PUE · 결제수단 선택**(바꿀 수 있음) |
| 대체 발행(04) | 매출 세부 | 오류 인보이스를 고친 새 CFDI 를 「04 Sustitución」으로 먼저 발행 → 원본을 사유 **01** 로 취소(대체 UUID 자동) |
| SAT 취소 | 매출 세부 · CFDI › 발행 내역 | **디렉터 + 본인 PIN** · 사유 01~04 · 고객 수락 필요 건은 「취소 요청 중」 → 3시간마다 SAT 상태 자동 확인 |
| REP(P) | CFDI › REP 미발행 | ERP 발행 **PPD** 인보이스의 **현금 반제**만 · 입금 1건 = REP 1건 · 분할 회차·이전 잔액 자동 · **마감 = 입금 다음 달 5일**(3일 이내 빨강) |
| Nota de crédito → Egreso(E) | CFDI › NC → Egreso | 디렉터 승인 NC · 관계 01(원 UUID) · PUE · 기본 Forma 15 · NC 에 UUID 기록 |
| 고객 세무정보 | CFDI › 고객 세무정보 | Razón social(회사 형태 제외) · Régimen · CP · Uso · 메일 / **Constancia(CSF) AI 판독**(제안만, 사람이 확인 후 저장) |
| 설정(디렉터) | CFDI › 설정 | 발행자(FiscalAPI 에서 불러와 선택) · 발행지 CP(몬테레이 본사) · Serie R/NC/P · 시작일 · 계좌별 REP 결제수단 · Clave SAT 없는 제품 바로 입력 |

**안전장치**
- CSD(.cer/.key)·비밀번호는 **ERP 에 저장하지 않음** — FiscalAPI 대시보드에만. ERP 는 발행자 ID 만 보냄.
- 두 번 발행 방지: 발행 전에 「발행 확인 중」 행을 먼저 저장하고 **Idempotency-Key** 로 보냄. 네트워크가 끊겨 결과를 모르면 「재시도」가 **같은 키·같은 본문**으로 확인(새로 발행되지 않음). 15분마다 자동 재확인도 함.
- 금액 일치: CFDI 계산(줄금액 합 · IVA 16%)이 ERP 총액과 1센트라도 다르면 발행 차단(디렉터가 IVA 를 16% 아닌 값으로 고친 매출).
- 다른 화면 가드(SAT 가 살아 있는 동안):
  - 매출: SAT 번호 수기 변경 · 삭제요청 · 삭제 승인 · 직접 삭제 → 막고 안내. **수정 승인은 가능**(금액이 달라지면 세부에 「대체 발행」 안내).
  - 수금/정산: REP 가 나간 입금 삭제 · 반제 삭제 · 반제 수정 → 막음(REP 먼저 취소).
  - NC: Egreso 가 나간 NC 취소·삭제 → 막음. SAT 기록이 남은 NC 는 삭제 대신 void.
- **SAT 취소가 확정돼도 매출·재고·AR 은 자동으로 되돌리지 않음**(Sebastian 결정) — 확정 후 기존 「삭제요청 → 디렉터 승인」.

---

## ② 배포 단계 (순서 지키기)

1. **백엔드** — `BACKEND/` 안의 파일을 레포 같은 경로에 덮어쓰기 → GitHub Desktop **Fetch/Pull** → 커밋 `0371 CFDI FiscalAPI backend` → Push → Railway **Success** 확인
2. Railway 콘솔 → `npm run migrate` → `apply 0371_cfdi.sql` 확인
3. **프론트** — `FRONTEND/` 의 69개 파일 덮어쓰기(신규 2 · 기능 변경 3 · nav 토큰만 바뀐 64) → 커밋 → Push → `Ctrl+Shift+R`
4. 확인: 브라우저 탭 제목 `CFDI 발행 (SAT) · build cfdi1208a` · 매출 `sl1208cf` · 수금/정산 `20261208cf`
5. **관리 › 외부 서비스 키 › FiscalAPI (CFDI · SAT 인보이스)** — API Key · Tenant(TID) · 환경 `test` 입력 → 「연결 테스트」
6. **재무 › CFDI 발행 › 설정**(디렉터) — 「FiscalAPI 에서 발행자 목록 불러오기」 → Refatrix 선택 · 발행지 CP(본사) · 시작일 → 저장 · 계좌별 REP 결제수단 · Clave SAT 없는 제품 입력
7. 사용자·권한 — 발행할 사람(Maria · Christopher · Mauricio)에게 **수금/정산** 화면 권한(발행은 역할 director·sales_support·treasury·hr_admin 만)

---

## ③ 테스트 방법 (테스트 환경 — SAT 신고 안 됨)

1. 고객 세무정보 → 거래 고객 1곳: 「CSF 읽기」 → 값 확인 → 저장
2. 그 고객의 외상 매출 세부 → 「발행 전 점검 · SAT 발행」 → 점검 모두 ✓ → 발행 → UUID · `R-1` · XML/PDF 다운로드 · 메일 도착 확인
3. **첫 번째로 볼 것**: 발행이 「발행자는 ID · 고객·품목은 값」 조합으로 통과하는지. 거부되면 오류 문구 그대로 알려 주세요(⑦-1).
4. 수금/정산에서 그 매출 일부 입금 → CFDI › REP 미발행 → 「REP 점검·발행」 → 분할 1 · 잔액 확인 → 나머지 입금 → 분할 2 · 잔액 0
5. 그 매출로 NC 작성 → 디렉터 승인 → CFDI › NC → Egreso → 발행
6. 취소: REP → Egreso → 원 인보이스 순으로(디렉터 PIN). 원 인보이스부터 누르면 「연결된 문서 먼저 취소」 안내가 나와야 정상
7. RFC 없는 고객 매출 → `XAXX010101000 · 616 · S01` 로 나가는지 PDF 확인

---

## ④ 변경 파일

| 구분 | 레포 경로 | 상태 |
|---|---|---|
| 백엔드 | `refatrix-api/migrations/0371_cfdi.sql` | 신규 — customers 세무 5칸 · products.sat_unit · accounts.cfdi_payment_form · cfdi_settings · cfdi_documents · cfdi_payment_docs · cfdi_files |
| 백엔드 | `refatrix-api/src/cfdi.js` | 신규 — 본문 만들기·점검·REP 잔액 계산(순수 함수) |
| 백엔드 | `refatrix-api/src/fiscalapi.js` | 신규 — FiscalAPI REST(fetch, 새 npm 의존성 없음) |
| 백엔드 | `refatrix-api/src/cfdiService.js` | 신규 — 발행 흐름 · 파일 · 취소 · 목록 · 가드 · 워커 |
| 백엔드 | `refatrix-api/src/routes/cfdiRoutes.js` | 신규 — `/api/cfdi/*` |
| 백엔드 | `refatrix-api/src/server.js` | 수정 — cfdiRoutes 등록 · startCfdiWorker |
| 백엔드 | `refatrix-api/src/secrets.js` | 수정 — 외부 서비스 키에 FiscalAPI(키 3개 + 연결 테스트) |
| 백엔드 | `refatrix-api/src/routes/salesRoutes.js` | 수정 — CFDI 가드(SAT 번호 · 삭제요청 · 삭제 승인 · 직접 삭제 · 수정 승인 시 SAT 번호 유지) · 삭제 오류에 note 전달 |
| 백엔드 | `refatrix-api/src/routes/financeRoutes.js` | 수정 — REP 가드(입금 삭제 · 반제 삭제 · 반제 수정) |
| 백엔드 | `refatrix-api/src/routes/notaCreditoRoutes.js` | 수정 — Egreso 가드(void · 삭제) · 삭제 오류 409 |
| 백엔드(테스트) | `refatrix-api/test/cfdi_e2e.test.mjs` · `cfdi_routes.test.mjs` · `cfdi_front.test.mjs` | 신규 |
| 프론트 | `refatrix-cfdi.html` | 신규 — CFDI 발행 화면(6탭) |
| 프론트 | `refatrix-cfdi-ui.js` | 신규 — 공용 조각(매출 세부 카드 · 점검/발행/REP/Egreso/취소 창) |
| 프론트 | `refatrix-nav.js` | 수정 — 메뉴 「CFDI 발행 (SAT)」(영업지원·재무) · 권한 settlement/sales/transactions · v20261208a |
| 프론트 | `refatrix-sales.html` | 수정 — 매출 세부 CFDI 카드 · 수기 SAT 저장 안내 · 삭제/승인 오류에 안내 표시 |
| 프론트 | `refatrix-settlement.html` | 수정 — 입금·반제·NC 삭제/수정 오류에 안내(note) 표시 |
| 프론트 | 그 밖의 HTML 64개 | nav 토큰만 `20261201M → 20261208a` |

---

## ⑤ 검증 결과

| 단계 | 결과 |
|---|---|
| 1. `node --check` (ESM) | 백엔드 9 · nav · cfdi-ui · HTML 인라인 스크립트(cfdi·sales·settlement) 모두 통과 |
| 2. pglast | migration 0371 + 새/수정 SQL 72개 파싱 통과 (`${}`→1 치환이 열 이름 자리에 들어간 4개는 실제 값으로 다시 파싱해 통과 · 1개는 기존 NC 코드) |
| 3. pg-mem | 사용 안 함 — 대신 **실제 PostgreSQL 16** 에 migration 0001~0371 전체 적용 후 E2E (FILTER 는 쓰지 않음) |
| 4. 실제 PostgreSQL E2E | `cfdi_e2e` **21/21** — 점검 차단 · 결과 모름→재시도 같은 키·같은 본문 · 본문 필드 · UUID/Folio/파일/메일 · REP 분할 1·2(Egreso 반영 잔액) · Egreso · 취소 순서 · 거부 시 힌트 · 6자리 단가 · 새 Folio · IVA 불일치 차단 · RFC 없는 고객 · 대체 발행 04→01 |
| 5. 라우트(Fastify inject + 실제 DB) | `cfdi_routes` **9/9** — 영업사원 발행 403 · 영업지원 발행 · 중복 409 · 매출 SAT/삭제요청/직접삭제 409+안내 · 입금/반제 삭제·수정 차단 · 취소 PIN · 설정 디렉터 전용 · 세무정보 검사 |
| 6. jsdom 화면 | `cfdi_front` **6/6** — 부팅·탭 숫자 · 점검→발행 · REP 마감 빨강 · 설정 읽기전용 · 영업사원 비활성 · 매출 세부 카드·취소 창 |
| 기존 테스트 | `npm test` 24/24 · settlement 11 · ar_paid_eps 7 · sales_discount_adjust 7 · commission_nc_adjust 4 · integration_nav 4 통과 · service_secrets 10/11 (**C3 「관리 그룹」 실패는 변경 전 코드에서도 동일** — 기존 문제) |
| 화면 캡처 | 실제 테마·nav 로 CFDI 화면 확인(콘솔 오류 없음) |

---

## ⑥ 결정사항 (Sebastian · 2026-12-08)

- PAC = FiscalAPI · 1단계 = 판매 I · 취소 · Egreso · **REP**
- 발행 = 매출 화면에서 영업지원(Maria)·재무 / 취소 = 디렉터
- SAT 취소 확정 시 매출·재고·AR 자동 원복 없음 → 기존 삭제요청-디렉터 승인
- Serie R(판매) · NC(Egreso) · P(REP)
- 발행지 CP = 몬테레이 본사 하나(메리다 지점 없음)
- 지금까지 Contpaqi 발행분은 수기 SAT 번호 그대로, 그 인보이스의 REP·NC·취소는 Contpaqi 에서

---

## ⑦ 오픈 이슈

1. **[샌드박스 첫 확인] 발행자 ID + 고객·품목 값 혼합** — FiscalAPI 문서에 혼합 가능 여부가 없음. 거부되면 고객을 FiscalAPI 에 자동 등록해 「참조」로 보내는 방식으로 바꾸는 2차 패키지 필요.
2. **Folio(`number`)** — ERP 가 R-1, R-2… 를 정해 보냄. FiscalAPI 가 자체 번호를 쓰면 응답 번호로 저장(자동). 테스트 때 PDF 의 Folio 확인.
3. **운영 전환 시 번호 초기화** — 테스트에서 쓴 번호가 이어집니다. 운영 전환 직전 Railway 콘솔에서:
   `UPDATE cfdi_settings SET next_folio_i=1, next_folio_e=1, next_folio_p=1;` (테스트 문서는 env='test' 로 남아 구분됨) — 화면 버튼이 필요하면 말씀 주세요.
4. **선수금(과입금) 적용분 REP** — 선수금을 나중에 인보이스에 적용하면 원 입금일로 REP 가 나갑니다. 선수금은 SAT 상 「CFDI de anticipo」 규칙이 따로 있어 **회계사 확인** 필요.
5. **Egreso 결제수단 기본 15(Condonación)** — 조기입금 할인 NC 에 맞는지 회계사 확인(설정에서 01·03·17 로 변경 가능).
6. 수금/정산 화면에서 반제 저장 직후 「이 입금의 REP 발행」 버튼은 이번엔 없음 — CFDI › REP 미발행 탭(마감 D-day)에서 발행.
7. 고객 RFC 의 SAT 명단 검증(FiscalAPI 유료 $0.50/건)은 쓰지 않음 — 거부되면 오류 힌트로 안내.

---

## ⑧ 다음 액션

1. Sebastian/Mauricio — FiscalAPI 테스트 계정: Refatrix 발행자 등록 · CSD 업로드 · API Key · TID
2. 위 ② 배포 → ⑤ 키 입력 → ⑥ 설정
3. ③ 테스트 1~7 — 특히 3번(혼합 방식) 결과 공유
4. 거래 고객 세무정보 채우기(CSF 읽기)
5. 회계사 확인: 선수금 REP · Egreso 결제수단 · 운영 전환일
6. 운영 전환: FiscalAPI live 구독($199/월) + 타임브레 패키지 → 외부 서비스 키 `FISCALAPI_ENV=live` + live 키 → 번호 초기화 → 시작일 설정
