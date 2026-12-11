# REFATRIX — 2026-12-11b · 재무 › 환율: 환전 비교 (오늘 vs 과거일)

> 백엔드 + 프론트 · 마이그레이션 없음 · 기준: live 7a07915 (11a fx_5y 배포본) · 빌드 토큰 `fin-1211fxcmp`

## ① 설명
환율 탭의 오늘 환율·계산기 아래에 **「환전 비교 · 오늘 vs 과거일」** 박스를 추가했습니다.
- 금액(기본 **10,000**) + 환전 방향(**KRW→MXN** 기본, MXN→KRW, USD→MXN, MXN→USD) + 비교일
- 비교일 빠른 선택: 1개월 · 3개월 · 6개월 · **1년(기본)** · 3년 · 5년 전. 직접 입력은 5년 전~어제
- 결과 카드 3개: **오늘 환전액 / 비교일 환전액 / 차이(금액·%)**. 예: "10,000 KRW를 오늘 환전하면 2025-12-11보다 X MXN 덜 받습니다"
- 더 받으면 초록, 덜 받으면 빨강. 비교일이 주말·휴일이면 직전 영업일 환율을 쓰고 그 날짜를 표시
- 금액·방향을 바꾸면 서버 재조회 없이 즉시 다시 계산. 날짜를 바꿀 때만 조회
- KRW↔MXN은 USD 기준 교차환율(USD→KRW ÷ USD→MXN)이며 은행 환전 수수료는 제외

## ② 배포 단계
1. 백엔드 push: `refatrix-api/src/fx.js`, `refatrix-api/src/routes/financeRoutes.js` (+ 테스트) → Railway **Success** 확인
2. 마이그레이션 없음
3. 프론트 push: `refatrix-finance.html` → `Ctrl+Shift+R` → 탭 제목 `fin-1211fxcmp` 확인

## ③ 테스트 방법
1. 재무 › 환율 → 박스에 10,000 KRW → MXN, 1년 전 결과가 바로 나옴
2. 5년 전 클릭 → 5년 전 환전액과 차이
3. 금액을 50000으로 → 즉시 재계산
4. 비교일에 토요일 날짜 입력 → "(휴일 → 금요일 날짜 환율)" 표시

## ④ 변경 파일
| 레포 경로 | 내용 |
|---|---|
| `refatrix-api/src/fx.js` | `getUsdRatesOn(date)` 추가: 그날 또는 10일 이내 직전 영업일 USD→MXN·KRW (비어 있으면 ECB 백필) |
| `refatrix-api/src/routes/financeRoutes.js` | `GET /api/fx/compare?date=` 신규 (오늘·과거일 USD→MXN·KRW, 5년 제한) |
| `refatrix-api/test/fx_compare.test.mjs` | 실제 PostgreSQL E2E (신규) |
| `refatrix-finance.html` (레포 루트) | 환전 비교 박스 UI·계산, 빌드 토큰 |

## ⑤ 검증 결과
- `node --check` 통과 · pglast 신규 SQL 파싱 통과
- 실제 PostgreSQL 16 E2E: 토요일 → 금요일 환율, 이미 있는 구간 재호출 없음, 외부 실패 시 null(화면에 안내)
- jsdom: 탭 진입 시 1년 전 자동 조회, KRW→MXN 계산(125.00 vs 160.00 → −35.00 MXN, −21.88%), MXN→KRW 전환, 금액 변경 시 재조회 없음, 휴일 표시, 2010년 입력 시 5년으로 제한 · 콘솔 오류 0
- 11a(5년 그래프) jsdom 테스트도 그대로 통과

## ⑥ 결정사항
- 환율 탭에 오늘 vs 과거일 환전 비교 제공, 기본 10,000 KRW → MXN (Sebastian, 2026-12-11)

## ⑦ 오픈 이슈
- 은행 실제 환전율(스프레드·수수료)은 반영되지 않음 — 기준환율 비교용

## ⑧ 다음 액션
- 배포 후 KRW→MXN 1년 전 비교 확인
