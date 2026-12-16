# REFATRIX 인수인계 — 월 마감 패키지 (회계사무소 송부 · 현금·불공제 계좌 제외) (2026-12-15b close · 라이브 기준 재작성)

마이그레이션 **0390_month_close** · 화면 build `fin-1215close` · **기준 커밋 `e847409`(입금계좌, 현재 main)** · 산출물 `REFATRIX_2026-12-15b_month_close.zip`

> **이 패키지는 이전 `REFATRIX_2026-12-15_month_close.zip`(49966d1 기준)을 대체합니다. 이전 zip은 쓰지 마세요.**
> 이전 zip은 그 뒤에 main에 들어간 변경을 덮어씁니다. 덮이는 변경은 `37cb394` 샘플연동, `e847409` 입금계좌입니다.
> - server.js: 샘플 판정·샘플 추적 라우트와 워커
> - nav: 「샘플 판정 결과」 메뉴
> - finance.html: nav 버전
>
> 이번 zip은 최신 main 파일 위에 월 마감 변경만 얹은 것입니다. 라이브 대비 바뀐 줄은 ④-1에 전부 적었습니다.
> 마이그레이션 번호도 0390으로 바꿨습니다. main에 이미 `0389_cfdi_rep_bank`·`0389_pf_sample_results`가 있기 때문입니다.

## ① 설명
- **재무 › 「월 마감」 탭**(디렉터 전용, 메뉴: 재무 › 월 마감 패키지)이 생깁니다. 달을 고르면(기본 지난달) 미리보기가 나오고, 「📦 패키지 내려받기 (zip)」로 회계사무소에 보낼 묶음을 받습니다.
- **빠지는 계좌:** 현금(금고) 계좌와 불공제 계좌입니다. 판정은 자금일보·권한과 같은 규칙입니다.
  - 불공제 플래그가 켜진 계좌, 「자금일보 제외」가 켜진 계좌, 이름이나 유형에 금고·caja·efectivo·현금·cash·불공제·no deduc 가 들어간 계좌가 해당합니다.
  - 이 계좌들의 거래·첨부·잔액은 엑셀 어느 시트에도, zip 안 어느 파일에도 들어가지 않습니다.
  - 포함 계좌 ↔ 제외 계좌 이체(예: BBVA → 금고 현금 인출)는 은행 명세서에 찍히므로 **은행 쪽 한 줄만** 들어갑니다. 상대편은 「Efectivo (caja)」 또는 「Cuenta no incluida」로만 적고, 적요의 계좌 이름도 가립니다.
  - 제외 계좌 지출(전자결재 연결)에 붙은 받은 CFDI 도 「CFDI recibidos」에서 뺍니다.
- **담는 것:** 실적이면서 승인된 거래만 담습니다. 예정·미승인 거래는 금액에 넣지 않고 점검 목록에만 보입니다.
- **zip 구성** (`Refatrix_Cierre_YYYY-MM/`):
  - `Refatrix_Cierre_YYYY-MM.xlsx` — 스페인어 10개 시트:
    - Resumen: 계좌별 기초·기말 잔액, 분류별 합계, 파일 수, 점검 건수
    - Movimientos: 전체 은행 거래. 분류(Cobro, Gasto, Nómina, IMSS, SAT, Traspaso, Divisas, Préstamo…), 제안 폴리사 유형, 상대 CONTPAQi 계정 제안값, 거래처, UUID, 폴리오, 전자결재 번호, 첨부 파일명, 묶음 번호가 들어갑니다.
    - Traspasos y divisas / Nómina IMSS SAT / Préstamos y capital: 같은 형식의 부분 목록
    - CFDI emitidos: ERP 발행분(live) + SAT에서 내려받은 ERP 밖 발행분
    - CFDI recibidos
    - Saldos y revaluación: USD 잔액 × 월말 Banxico 환율. 참고용이고, 환차손익 계산은 회계사무소가 합니다.
    - Pendientes, Catálogo sugerido
  - `CFDI_emitidos/*.xml`, `CFDI_recibidos/*.xml`
  - `Comprobantes/날짜_T<ERP ID>_파일명` — 거래 첨부와, 지급에 연결된 전자결재 첨부입니다.
  - `LEEME.txt` — 회계사무소용 스페인어 안내
- **CONTPAQi 계정:** 계좌와 계정과목에 CONTPAQi 계정 번호(제안값)를 붙였습니다. 2026 백업 분석에서 가져온 값이고, 화면에서 고쳐 저장하면 다음 달부터 그대로 나갑니다.
  - 은행 계정(BBVA MXN 1021006 · BBVA USD 1021009 · Shinhan MXN 1021007 · Shinhan USD 1021008)은 이름과 통화가 **딱 하나만** 맞을 때만 자동으로 채웁니다. 비어 있으면 노란 칸으로 표시됩니다.
- **점검 목록** (화면은 한국어, 엑셀은 스페인어):
  - CFDI·첨부 없는 지출
  - 고객 미연결 매출 입금
  - 계정과목 없음
  - 현금·불공제 계좌와의 이체
  - 환율 없는 USD
  - 미승인 / 이달 예정 미확정
  - CONTPAQi 은행 계정 비어 있음
  - 제안값 없는 계정과목
  - XML 없는 발행 CFDI
- 생성할 때마다 기록(`month_close_runs`)과 감사 로그가 남습니다. 화면에 「마지막 생성 시각·생성자」가 보입니다.

## ② 배포 단계
0. **덮어쓰기 전에 확인합니다:** GitHub Desktop에서 Fetch/Pull을 먼저 하고, History 맨 위가 `e847409 입금계좌`인지 봅니다.
   - 그 뒤에 커밋이 더 있으면 zip을 풀지 말고 알려 주세요. 그 커밋 기준으로 다시 맞춰 드립니다.
   - 또는 함께 드린 `REFATRIX_2026-12-15b_month_close_e847409.patch`를 `git apply --3way`로 적용합니다. 패치 파일은 zip 밖에 있어서 repo에 섞이지 않습니다.
1. zip을 repo 루트에 풀어 덮어씁니다. 파일 경로는 ④ 표를 보세요.
2. GitHub Desktop에서 Fetch/Pull → Commit → Push 순서로 진행하고, Railway **Success**를 확인합니다.
3. Railway 콘솔에서 `npm run migrate`를 실행하고 `apply 0390_month_close.sql`이 나오는지 확인합니다. 두 번 실행해도 안전합니다.
   - 이전 zip을 이미 배포해서 `0389_month_close.sql`이 적용됐더라도 괜찮습니다. 0390이 같은 내용을 멱등으로 다시 적용합니다. repo에 남은 `0389_month_close.sql` 파일은 지워 주세요.
4. Pages 반영 후 재무 화면에서 **Ctrl+Shift+R**을 누르고, 탭 제목이 `fin-1215close`인지 확인합니다.

## ③ 테스트 방법 (운영)
1. 재무 › 「월 마감」 탭 → 11월을 고릅니다.
2. 「빠지는 계좌」에 금고·불공제 계좌가 모두 나오는지 봅니다. 빠지면 안 되는 계좌가 들어 있으면 그 계좌의 불공제·자금일보 제외 설정을 확인합니다.
3. 포함 계좌의 CONTPAQi 은행 계정을 채우고 「CONTPAQi 계정 저장」을 누릅니다.
4. 점검 목록을 열어 CFDI 없는 지출 등을 확인합니다.
5. 「📦 패키지 내려받기」를 누르고 zip을 엽니다.
   - 엑셀 Movimientos에 금고·불공제 계좌 거래가 없어야 합니다.
   - 금고 인출은 「Retiro en efectivo」 한 줄로만 나와야 합니다.
   - CFDI XML과 첨부가 폴더별로 들어 있어야 합니다.

## ④ 변경 파일
| repo 경로 | 변경 |
|---|---|
| `refatrix-api/migrations/0390_month_close.sql` | 신규 — `accounts.contpaqi_cuenta`, `categories.contpaqi_cuenta`(제안값 채움, 비어 있을 때만), 은행 계정 자동 매핑(유일할 때만), `month_close_runs` |
| `refatrix-api/src/monthClose.js` | 신규 — 계좌 범위(제외 규칙), 분류, 데이터 수집, 점검, 시트, LEEME, zip 항목 |
| `refatrix-api/src/xlsxLite.js` | 신규 — 서버용 최소 xlsx 작성기(라이브러리 추가 없음, 기존 zipStream 재사용) |
| `refatrix-api/src/routes/monthCloseRoutes.js` | 신규 — `GET /api/month-close/:ym`, `GET /api/month-close/:ym/package`, `PUT /api/month-close/mapping`, `GET /api/month-close/runs` (디렉터 전용, 0390 전에는 503) |
| `refatrix-api/src/server.js` | 라우트 등록 |
| `refatrix-finance.html` (루트) | 「월 마감」 탭·카드(미리보기·점검·CONTPAQi 계정 편집·zip 내려받기) · build `fin-1215close` |
| `refatrix-nav.js` (루트) | 메뉴 「월 마감 패키지」(finClose, 디렉터 전용, ES: Cierre mensual (despacho)) |
| `refatrix-api/test/month_close_e2e.test.mjs` | 신규 — 실제 PG E2E |
| `refatrix-api/test/month_close_front.test.mjs` | 신규 — jsdom 화면 테스트 |
| `refatrix-api/test/fx_banxico_front.test.mjs`, `txn_move_front.test.mjs` | 빌드 토큰 갱신 |

## ④-1 라이브(e847409) 대비 바뀌는 줄 — 덮어써도 기존 기능이 빠지지 않는다는 근거
- 신규 파일 6개: 0390 SQL, monthClose.js, xlsxLite.js, monthCloseRoutes.js, 테스트 2개
- 기존 파일의 **삭제 줄은 9줄뿐**이고, 전부 같은 줄을 확장한 교체입니다.
  - finance.html: title build 토큰, 탭 목록 2곳, nav 스크립트 버전 `20261215a`→`20261215b`
  - nav: 권한 줄, 재무 메뉴 줄, ES 이름 줄에 finClose 추가
  - 테스트 2개: build 토큰
- 그 밖에는 추가 줄만 있습니다. server.js는 import 1줄, register 1줄입니다.
- 샘플 판정·샘플 추적(0383·0389) 줄은 모두 그대로입니다.
- 덮어쓰는 라이브 파일의 git blob 해시(e847409):
  - server.js `0478b62`
  - finance.html `0342ac7`
  - nav `15a66dd`
  - fx_banxico_front `ac7693b`
  - txn_move_front `c0ab87e`

## ⑤ 검증 결과
- 최신 main(e847409) + 이번 변경으로 **빈 DB에 전체 마이그레이션 415개**를 적용했고, 재실행하면 0390은 skip됩니다. 아래 테스트는 이 DB에서 다시 돌렸습니다.
- `node --check`(신규·변경 JS, HTML 인라인 스크립트 3개, nav) OK입니다. pglast(0390) OK입니다.
- 0390은 전체 마이그레이션 DB에 적용했고, 재실행하면 skip(멱등)됩니다.
- **실제 PostgreSQL 16** `month_close_e2e` 2/2 통과. 확인한 항목:
  - 금고·불공제 계좌 제외. 엑셀 전 시트에서 그 계좌 이름·적요·금액·거래처·UUID 가 나오지 않음(누출 검사)
  - 현금 인출 → 「Retiro en efectivo / Efectivo (caja)」
  - USD→MXN 환전 양쪽 「Venta de divisas」
  - SAT 합계 + Recargos 분류
  - 전자결재 첨부 CFDI UUID·거래처 연결
  - 제외 계좌에 연결된 받은 CFDI 제외(2/3)
  - test 환경 발행분 제외
  - 다음 달 거래 제외, 예정·미승인은 점검에만
  - 월말 환율 재평가
  - 권한(비디렉터 403), 잘못된 달 400
  - 생성 기록
- 만든 xlsx를 openpyxl과 LibreOffice로 열어 확인했습니다. 10개 시트, 머리글 고정·필터가 정상입니다.
- `month_close_front` 통과. 확인한 항목:
  - 비디렉터 탭 숨김
  - 기본 지난달, 이전/다음 달
  - 빠지는 계좌 표시, 포함 계좌만 편집칸, 빈 칸 노란색
  - 저장 요청 내용, zip 파일명
  - 인라인 핸들러 없음
- `txn_move_e2e` 3/3, `txn_move_front`, `fx_banxico_front` 통과입니다.
- 재무 회귀 19종은 기준선과 같습니다(기존 실패는 빌드 고정값·시드 사용자 필요 테스트로 이번 변경과 무관).

## ⑥ 결정사항
- 현금·불공제 계좌 제외 (디렉터 2026-12-15). 판정은 기존 `isSecretAccount`와 같은 규칙입니다.
- 회계사무소는 Refatrix만 기장하므로 ERP 자금 데이터만 담습니다.
- SAT IVA·원천징수는 손익 밖입니다(이전 결정). 패키지에서는 「Pago SAT」로 분류합니다.

## ⑦ 오픈이슈
- 은행 명세서(PDF), SAT 신고 접수증, SUA/IMSS, 수입 페디멘토는 ERP에 저장소가 없어 패키지에 안 들어갑니다. 따로 보내야 합니다(LEEME에 안내). 필요하면 월 마감 화면에 「추가 첨부」 업로드를 붙일 수 있습니다.
- CONTPAQi 계정 제안값은 회계사무소 확인이 필요합니다. 특히 매출 4001001 「Ingresos por Servicios Nacionales」 사용 여부와 거래처별 하위 계정 규칙을 확인해야 합니다.
- 적요(Concepto ERP)는 입력된 언어 그대로 나갑니다. 자동 적요(「이체 A → B」 등)는 한국어이고, 스페인어 분류 열이 따로 있습니다.
- 「자금일보 제외」만 켜진 일반 계좌도 빠집니다(불공제 취급 규칙). 빠지면 안 되는 계좌가 있으면 그 설정을 꺼야 합니다.
- 회계사무소 송부 마감일(매월 며칠)은 아직 정하지 않았습니다. 정하면 그날 자동 알림·자동 생성을 붙일 수 있습니다.

## ⑧ 다음 액션
1. 배포하고 0390 migrate를 실행합니다.
2. 11월 패키지를 받아 점검 목록을 정리하고 회계사무소에 시험 송부합니다.
3. 회계사무소 피드백으로 CONTPAQi 계정 제안값을 고칩니다.
4. 송부 마감일을 정합니다.
