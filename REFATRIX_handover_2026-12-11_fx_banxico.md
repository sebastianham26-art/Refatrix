# REFATRIX 인수인계 — USD→MXN 환율 출처를 Banxico 공식 환율로 변경 (2026-12-11 fxbmx)

마이그레이션 **없음** · 화면 build `fin-1211fxbmx` · 기준 커밋 `22a337b` (REP내역) · 산출물 `REFATRIX_2026-12-11_fx_banxico.zip`

## ① 설명
- **바꾼 이유:** 회계사무소와 SAT는 Banxico가 DOF에 고시한 환율을 씁니다(CFF 20조). ERP는 시장 환율(open.er-api.com)을 써 왔습니다. 그래서 USD 거래의 MXN 금액이 회계사무소 기장 금액과 매일 조금씩 달랐습니다.
- **새 출처:** Banxico SIE API 시리즈 **SF60653**입니다. Banxico 환율표의 「Para pagos」 열, 즉 그날 달러 채무를 페소로 환산할 때 쓰는 공식 환율(전 영업일 DOF 고시 FIX)입니다.
- **토큰:** 관리 › 외부 서비스 키 › **Banxico (공식 환율 · SIE API)** 에 `BANXICO_TOKEN`을 넣습니다.
  - **토큰이 있을 때:** USD→MXN은 Banxico가 1순위입니다. 오늘 환율, 거래일 환율, 기간 추이, 과거 백필이 모두 해당됩니다.
  - **토큰이 없을 때:** 지금과 똑같이 시장 환율로 동작합니다. 안전한 기본값입니다.
- **환율을 쓰는 곳:** `getUsdMxnRate`와 `getRateForDate`를 쓰는 곳은 모두 자동으로 Banxico 환율이 적용됩니다. 거래 등록(USD 실제 거래의 거래일 환율), 전자결재, 수입원가, 일일 자금, 계좌 잔액 환산이 여기에 해당합니다.
- **주말·휴일:** 값이 없으면 직전 값(최대 7일 전)을 씁니다.
- **덮어쓰기 규칙:**
  - Banxico 값은 같은 날짜의 시장·ECB 값을 덮어씁니다.
  - 반대로 시장 환율 갱신(open.er-api)은 Banxico 값을 덮지 못합니다.
  - KRW 환율은 Banxico 대상이 아니라 기존 출처를 그대로 씁니다.
- **이미 등록된 거래의 fx_rate와 amount_mxn은 바꾸지 않습니다.** 바뀌는 것은 환율표와 앞으로의 환산뿐입니다.
- **재무 › 환율 화면:**
  - 오늘 환율 아래에 출처가 표시됩니다(「Banxico 공식(DOF)」 또는 「시장 환율(...) — Banxico 토큰 미설정」).
  - 디렉터에게만 「Banxico 공식 환율로 다시 받기」 상자가 보입니다. 기간을 고르면 그 기간의 환율표를 Banxico 값으로 다시 받습니다. 최대 5년 전까지이고, 1년 단위로 나눠 요청합니다.

## ② 배포 단계
1. zip을 repo 루트에 풀어 덮어씁니다. 파일 경로는 ④ 표를 보세요.
2. GitHub Desktop에서 Fetch/Pull → Commit → Push 순서로 진행하고, Railway가 **Success**가 될 때까지 기다립니다.
3. 마이그레이션은 **없습니다**. `npm run migrate`를 실행하지 않아도 됩니다.
4. GitHub Pages 반영 후 재무 화면에서 **Ctrl+Shift+R**을 누르고, 탭 제목이 `fin-1211fxbmx`인지 확인합니다.
5. Banxico 토큰을 발급받습니다. https://www.banxico.org.mx/SieAPIRest/service/v1/token 에서 이메일을 입력하면 64자리 토큰이 나옵니다.
6. ERP 관리 › 외부 서비스 키 › Banxico에 토큰을 넣고 저장한 뒤 **연결 테스트**를 누릅니다. 「토큰이 유효합니다 — 최신 환율 …」이 나오면 정상입니다.
7. 재무 › 환율에서 「Banxico 공식 환율로 다시 받기」를 실행합니다. 기간은 2026-01-01 ~ 오늘을 권장합니다. 회계 기준을 맞추려면 2023-01-01부터 받아도 됩니다.

배포 확인:
```
curl -s "https://raw.githubusercontent.com/sebastianham26-art/Refatrix/main/refatrix-api/src/fx.js?nc=$(date +%s)" | grep -c "SF60653"          # 3 이상
curl -s "https://raw.githubusercontent.com/sebastianham26-art/Refatrix/main/refatrix-finance.html?nc=$(date +%s)" | grep -c "fin-1211fxbmx"   # 1
```

## ③ 테스트 방법 (운영)
1. **토큰을 넣기 전:** 재무 › 환율의 오늘 환율 아래에 「시장 환율(open.er-api.com) — Banxico 토큰 미설정」이 보이고, 다시 받기 버튼은 비활성입니다.
2. **토큰을 넣고 연결 테스트:** 성공하면 재무 화면에서 Ctrl+Shift+R → 「Banxico 공식(DOF)」으로 바뀝니다. 오늘 값을 https://www.banxico.org.mx/tipcamb/main.do 의 「Para pagos」와 비교합니다.
3. **다시 받기:** 2026-01-01 ~ 오늘을 실행하면 「… N일치 Banxico 환율로 저장했습니다」가 나옵니다. 기간 추이에서 값이 Banxico와 같은지 확인합니다.
4. **거래 등록:** USD 계좌로 실제 거래를 하나 등록하고 거래 상세의 적용 환율을 봅니다. 그 거래일의 Banxico 「Para pagos」 값과 같아야 합니다.
5. **권한:** 재무담당으로 로그인하면 출처 표시는 보이고 다시 받기 상자는 보이지 않습니다.

## ④ 변경 파일
| repo 경로 | 변경 |
|---|---|
| `refatrix-api/src/fx.js` | Banxico SF60653: `parseBanxico`·`syncBanxico`(1년 단위 분할·30분 throttle·덮어쓰기)·`banxicoRateOn`(주말 → 직전 값, 7일 이내) · `getUsdRate`/`getRateForDate`/`ensureFxHistory` 가 토큰 있으면 Banxico 우선 · open.er-api upsert 가 Banxico 행을 덮지 않음 |
| `refatrix-api/src/secrets.js` | 외부 서비스 키에 **Banxico** 항목(`BANXICO_TOKEN`) + 연결 테스트(`/datos/oportuno`) |
| `refatrix-api/src/routes/financeRoutes.js` | `/api/fx/usd-mxn` 응답에 `banxico_enabled` · 신규 `POST /api/fx/banxico/sync` (디렉터, `{from,to}`) |
| `refatrix-finance.html` (루트) | 환율 탭: 출처 표시 · 「Banxico 공식 환율로 다시 받기」 상자(디렉터) · build `fin-1211fxbmx` |
| `refatrix-api/test/fx_banxico.test.mjs` | 신규 — 실 PostgreSQL E2E |
| `refatrix-api/test/fx_banxico_front.test.mjs` | 신규 — jsdom 화면 테스트 |

## ⑤ 검증 결과
- `node --check`로 fx.js, secrets.js, financeRoutes.js, finance.html 인라인 스크립트를 검사했고 모두 OK입니다.
- pglast로 신규·변경 SQL 4개를 파싱했고 모두 OK입니다.
- **실제 PostgreSQL 16 E2E** `fx_banxico.test.mjs` 통과:
  - 파서(N/E 값 건너뛰기, 날짜 dd/mm/aaaa 처리)
  - 토큰 없음 → 기존 동작
  - ECB 값 덮어쓰기, KRW는 그대로
  - 토큰을 헤더로만 보냄(URL에 없음)
  - 주말 → 직전 금요일 값
  - 2년 구간 → 2회로 나눠 요청
  - 30분 throttle, 401 실패 처리
  - 오늘 환율에서 Banxico 우선
  - 시장 갱신이 Banxico 값을 덮지 못함
  - ensureFxHistory: MXN은 Banxico, KRW는 ECB
- **회귀:** 기존 `fx_5y.test.mjs`, `fx_compare.test.mjs` 모두 통과(토큰 없는 상태).
- **jsdom** `fx_banxico_front.test.mjs` 통과:
  - 디렉터 + 토큰 있음 → 「Banxico 공식」 표시, 상자 보임, POST body 정확
  - 토큰 없음 → 안내 문구, 버튼 비활성
  - 재무담당 → 상자 숨김
- `service_secrets.test.mjs` C3(관리 메뉴 등록) 실패는 이번 변경 **이전 main에서도 같은 실패**입니다. 이번 변경과 무관합니다.
- Banxico 실제 서버 호출은 이 작업 환경 네트워크에서 막혀 있어 확인하지 못했습니다. ③-2의 연결 테스트로 운영에서 확인해야 합니다.

## ⑥ 결정사항 (Sebastian · 2026-12-11)
- USD→MXN 환율 출처를 Banxico 공식 환율로 바꿉니다. 회계사무소·SAT 기장과 MXN 금액을 맞추기 위해서입니다.
- 시리즈는 SF60653(「Para pagos」)을 씁니다. Claude가 고른 것으로, SAT가 거래일 환산에 쓰는 값입니다.
- 이미 등록된 거래의 환율과 MXN 금액은 소급해서 바꾸지 않습니다. Claude 판단으로, 마감된 숫자를 바꾸지 않기 위해서입니다.

## ⑦ 오픈이슈
- 토큰을 넣기 전 기간의 환율표는 시장·ECB 값으로 남아 있습니다. ②-7의 다시 받기로 교체해야 합니다.
- 과거 USD 거래를 Banxico 환율로 다시 계산할지는 미정입니다. 필요하면 별도 작업으로 「선택 기간 USD 거래 MXN 재계산(디렉터)」을 만들 수 있습니다.
- 「오늘」 판단은 기존처럼 UTC 날짜 기준입니다. 멕시코 저녁 6시 이후에는 다음 날짜의 Para pagos 값이 보일 수 있습니다. Banxico는 이 값을 미리 고시하므로 회계상 문제는 없습니다.

## ⑧ 다음 액션
- 위 배포 후 토큰을 등록하고 2026년 환율표를 다시 받습니다.
- 거래 구분(이체·환전·SAT·차입) 목업 v2가 확정되면 본 개발을 시작합니다. 화면의 「ERP 환율 자동 적용」은 이번에 바꾼 Banxico 환율을 그대로 씁니다.
