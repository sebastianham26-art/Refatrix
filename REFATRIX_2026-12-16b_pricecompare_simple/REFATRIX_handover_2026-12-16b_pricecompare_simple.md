# REFATRIX 인수인계 · 2026-12-16b~e · 📱 간편 모드 「Comparar precios」(가격 비교) + 브랜드 할인률 회사 고정 + SYD 대비 가격 포지션 + 가격 마스터 ⑤-3 BAW · GROB · ⑤-4 가격 비교

**마이그레이션 0394** · **nav 변경 있음**(`refatrix-nav.js?v=20261216a`) · 플랫폼(Netlify) 파일 없음
**산출물 zip 2개 (둘 다 GitHub repo)**
- `refatrix_pricecompare_v4.zip` — 핵심 13파일(백엔드 · 화면 4 · 시험). **오늘 드린 v1 ~ v3 전체를 포함한 누적본**입니다. 앞의 zip은 버리고 v4만 올리면 됩니다.
- `refatrix_navbump_20261216a.zip` — 나머지 HTML 67개. 바뀐 것은 `refatrix-nav.js?v=` **한 줄뿐**입니다(메뉴 캐시 갱신용).

**베이스**: 라이브 main `059e5c6` (2026-12-16 13:16 · 작업 중 재확인, 변경 없음)
**빌드 토큰**: 가격 마스터 `pm-1216cmp` · 가격 비교 `pc-1216e` · 사용자·권한 `u1216pc` · nav `v20261216a`

## ① 설명

요청: 별도 앱 대신 ERP 휴대폰 **간편 모드**에서 쓰는 가격 비교 기능. CTR 할인률을 넣으면 SYD · BAW · GROB와의 가격 차이가 보이게 합니다.

**A. 📱 간편 모드 5번째 기능 「💲 가격 비교 / Comparar precios」** — 새 화면 `refatrix-pricecompare.html`

화면은 전부 스페인어이고, 휴대폰 폭에 맞췄습니다.

| 부분 | 하는 일 |
|---|---|
| 검색 | CTR · SYD · BAW · GROB 코드 아무거나 넣습니다(기호 · 대소문자 무시). 결과가 여러 개면 목록(「BAW SU042 → CQ0728R」처럼 찾은 경로 표시), 1개면 바로 비교 화면으로 갑니다. |
| 제품 카드 | 품명 · 적용차종 · 브랜드별 코드 칩 |
| 브랜드별 순가 | 리스트가 × (1 − 브랜드 할인률)을 **싼 순서**로 보여 줍니다.<br>• 브랜드마다 **CTR 대비 $ 차이 · % 차이**(초록 = CTR이 쌈, 빨강 = CTR이 비쌈)<br>• 가격이 없는 브랜드는 「Sin precio de lista」 |
| CTR 할인률 | 직접 입력(쉼표 소수 가능) · 슬라이더(0~70%) · ±0.5/1% 버튼. 바꾸는 즉시 순가 · 순위 · 차이를 다시 계산합니다. |
| 목표 → 권장 할인률 | 「Neto SYD −5%」 · 「Igual al competidor más bajo」 · 「Competidor más bajo −5%」. 누르면 그 할인률(0.5 단위)이 적용됩니다. |
| Descuentos de competidores · simulación | 처음 값 = **회사 공통 고정값**(SYD 23 · BAW 10 · **GROB 30** · CTR 시작 49). **누구나 SYD · BAW · GROB를 ±로 바꿔 시뮬레이션**합니다. 이 값은 **저장되지 않고**, 다시 들어오면 고정값으로 돌아갑니다. 바뀐 값은 노란색 + 옆에 「fijo 10%」 · 위에 「Simulación」 표시가 나오고, 「Volver a los fijos」로 되돌립니다. **디렉터만** CTR 시작값 ±와 「Guardar para todos」(지금 값을 회사 고정값으로 저장 → 다음에 바꿀 때까지 모두에게 유지)가 있습니다. |

- **간편 모드 연결**:
  - 간편 홈 타일 「💲 가격 비교」 · 하단 탭 「가격비교 / Precios」 · 고르기 창 문구를 추가했습니다.
  - 전체 메뉴 › 제품·마케팅 › 「가격 비교」에도 들어갔습니다.
- **권한**:
  - **견적 · 매출 · 가격 마스터 · 가격 비교** 중 하나만 있으면 볼 수 있습니다. 그래서 견적을 쓰는 영업사원은 따로 켜지 않아도 됩니다.
  - 그 밖의 사람은 관리 › 사용자·권한 › 제품·마케팅 › **「가격 비교」**로 켭니다.
  - 이 화면은 **리스트가만** 씁니다. FOB · 원가는 보내지 않습니다.
  - 가격 마스터 API(`/api/price-master/*`)는 종전처럼 가격 마스터 권한자만 씁니다.

**F. 경쟁사 할인률 시뮬레이션 (1216e · 디렉터 요청)**
- 「경쟁사 할인률 · 시뮬레이션」 카드를 CTR 할인률 바로 아래로 옮겼습니다. 영업사원 포함 누구나 SYD · BAW · GROB 할인률을 ±1%씩 바꿔 볼 수 있습니다.
- 서버에도, 휴대폰에도 **저장하지 않습니다**. 화면을 새로 열면 회사 고정값입니다. 같은 화면에서 다른 제품을 찾으면 시뮬레이션 값이 그대로 유지됩니다.
- 디렉터에게만 「Guardar para todos」가 보입니다. 시뮬레이션한 값을 그대로 회사 고정값으로 저장할 수 있습니다(예전의 「Cambiar」 · 「Cancelar」 단계는 없앴습니다).
- 가격 마스터 ⑤-4(한국어)에서는 「경쟁사 할인률 · 시뮬레이션」 · 「고정값으로」 · 「전체 적용 저장」으로 표시됩니다.

**D. SYD 대비 가격 포지션 (1216d · 디렉터 요청)**
- 브랜드 줄마다 할인률 배지(색 채움 `−30%`) 옆에 **가격 포지션 배지(검은 테두리 `90%`)**를 붙였습니다.
- 계산: 그 브랜드 순가 ÷ SYD 순가 × 100. 예) SYD 1,000 · CTR 900 → **90%**. SYD 줄은 기준이라 점선 테두리 `100%`입니다.
- 위에 범례(「−23% 할인률 · 90% SYD 대비 가격 포지션」)를 달아 두 숫자를 헷갈리지 않게 했습니다.
- SYD 가격이 없는 제품은 포지션 배지를 표시하지 않습니다.

**E. 가격 마스터 ⑤-4 💲 가격 비교 (1216d · 디렉터 요청)**
- 가격 마스터에 **⑤-4 💲 가격 비교** 탭을 추가했습니다. 휴대폰 화면과 **같은 파일**(`refatrix-pricecompare.html?embed=1&lang=ko`)을 탭 안에 한국어로 띄웁니다.
  - 그래서 계산 · 목표 · 포지션 · 고정 할인률이 두 곳에서 항상 같습니다.
  - 상단 메뉴는 숨기고, 내용 높이에 맞춰 늘어납니다.
- ④ 제품별 이력에서 **「💲 이 제품 가격 비교」** 단추를 누르면 그 코드로 바로 엽니다.
- 디렉터는 이 탭의 「변경」으로 회사 공통 할인률을 바꿀 수 있습니다. 바꾼 값은 휴대폰 간편 모드에도 그대로 적용됩니다.

**C. 브랜드별 할인률 회사 고정 (1216c · 디렉터 요청)**
- GROB 기본 할인률을 **30%**로 바꿨습니다. 휴대폰마다 따로 저장하던 방식(v2)은 없애고, 서버 한 곳(`price_master_settings`의 `cmp_disc_SYD/BAW/GROB/CTR`)에 둡니다.
- 0394 마이그레이션이 처음 값 23 · 10 · 30 · 49를 넣습니다. 이미 값이 있으면 건드리지 않습니다.
- API:
  - `GET /api/price-compare/discounts` — 가격 비교 권한자 누구나 읽음.
  - `PUT /api/price-compare/discounts` — **디렉터만** 바꿈. 값 0~90, 바꾼 사람 · 시각 기록, 감사 로그.
- 검색 응답에도 현재 할인률이 같이 와서, 다른 사람이 바꾼 값이 바로 반영됩니다.
- CTR 슬라이더 범위를 0~70%에서 **0~80%**로 넓혔습니다. GROB 30%면 「최저가 −5%」 권장값이 70%를 넘을 수 있어서입니다.

**B. 가격 마스터 ⑤-3 경쟁사 BAW · GROB** (오늘 앞서 드린 v1과 같은 내용, 이번 zip에 포함)
- BAW · GROB 가격 리스트를 브랜드별로 기준일과 함께 올립니다. 원본 LISTA GENERAL(`CODIGO BAW` · `PRECIO`)을 그대로 올려도 됩니다.
- 같은 브랜드의 앞 리스트와 비교합니다.
- CTR 연결은 크로스레퍼런스 마스터와 제품 교차참조로 찾습니다.
- 코드별 가격표 · 이력 · 엑셀 · 삭제(PIN)를 지원합니다.
- 가격 비교 화면의 BAW · GROB 가격은 **각 브랜드의 가장 최신 리스트**에서 읽습니다. 한 CTR에 코드가 여럿이면 가장 높은 값을 씁니다.

## ② 배포단계

1. `refatrix_pricecompare_v3.zip`과 `refatrix_navbump_20261216a.zip`을 **둘 다** repo 루트에 풀어 덮어씁니다 → GitHub Desktop Fetch/Pull → Commit → Push.
   - Push 전 확인 1: HTML 변경이 **69개 + 새 파일 1개**(`refatrix-pricecompare.html`)여야 합니다.
   - Push 전 확인 2: pricemaster · users를 뺀 HTML은 각각 **1줄만**(`?v=20261216a`) 바뀌어야 합니다. 더 많이 바뀌었으면 낡은 사본입니다.
2. Railway **Success** 확인 → 콘솔에서 `npm run migrate`(**0394**).
3. 휴대폰과 PC에서 **Ctrl+Shift+R**(휴대폰은 새로고침).
   - 콘솔에 `[refatrix-nav] v20261216a loaded (1216b …`가 나와야 합니다.
   - 탭 제목: 가격 비교 `pc-1216e` · 가격 마스터 `pm-1216cmp`.
   - 마이그레이션 전에도 가격 비교 화면은 열립니다. 다만 BAW · GROB 가격이 「Sin precio」로 나오고, CTR · SYD는 정상입니다.

## ③ 테스트방법 (5분)

1. 휴대폰 → ERP → ☰ → 「📱 간편 모드」 → 타일에 **💲 가격 비교**가 보이는지 확인합니다.
2. CTR 코드(예: CQ0728R)로 검색 → 4개 브랜드 줄이 싼 순서로 나오는지 봅니다. 가격 마스터 가격표의 List · SYD List와 맞는지도 봅니다.
3. 슬라이더를 움직이면 CTR 순가와 각 줄의 차이(초록 / 빨강)가 바로 바뀌는지 봅니다.
4. 「Neto SYD −5%」를 누르면 할인률이 바뀌고 그 버튼이 빨간 테두리가 되는지 봅니다.
5. SYD 코드나 BAW 코드로도 검색해 봅니다. BAW · GROB 가격은 ⑤-3에 리스트를 올린 뒤에 나옵니다.
6. 견적 권한만 있는 영업사원 계정으로 들어가서 같은 타일이 보이는지 확인합니다. 시뮬레이션 카드가 23 · 10 · 30 · 49이어야 합니다. BAW를 +로 바꾸면 비교가 바로 바뀌고 「Simulación」이 보여야 합니다. 「Guardar para todos」는 없어야 하고, 새로고침하면 10%로 돌아와야 합니다.
7. 각 브랜드 줄의 검은 테두리 배지가 「순가 ÷ SYD 순가」(SYD 줄 = 100%)인지 봅니다.
8. PC → 가격 마스터 → **⑤-4 💲 가격 비교**에서 같은 코드를 찾아 휴대폰과 같은 값인지 봅니다. ④ 제품별 이력의 「💲 이 제품 가격 비교」 단추도 눌러 봅니다.
9. 디렉터 계정 → 시뮬레이션 카드에서 값을 하나 바꾸고 「Guardar para todos」(가격 마스터에서는 「전체 적용 저장」)를 누릅니다. 영업사원 휴대폰에서 새로고침했을 때 같은 값이 나오는지 확인합니다. 시험 뒤 원래 값으로 되돌립니다.

## ④ 변경파일

**zip 1 · `refatrix_pricecompare_v3.zip`**

| 파일 | repo 경로 | 구분 |
|---|---|---|
| 0394_comp_price_lists.sql | `refatrix-api/migrations/0394_comp_price_lists.sql` | 신규 — BAW · GROB 리스트 표 + 할인률 처음 값(23 · 10 · 30 · 49) |
| compPrice.js | `refatrix-api/src/compPrice.js` | 신규(v1) |
| compPriceRoutes.js | `refatrix-api/src/routes/compPriceRoutes.js` | 신규 — v1 API + **`GET /api/price-compare/search?q=`**(간편 모드 검색 · 권한 `COMPARE_PAGES`) + **`GET · PUT /api/price-compare/discounts`**(회사 공통 할인률 · PUT 디렉터) |
| server.js | `refatrix-api/src/server.js` | import · register 2줄(v1) |
| refatrix-pricecompare.html | `refatrix-pricecompare.html` (repo 루트) | **신규** — Comparar precios 화면(`pc-1216e` · 고정 할인률 + 누구나 시뮬레이션(저장 안 함) · 디렉터 저장 · SYD 대비 포지션 · 가격 마스터용 embed/한국어) |
| refatrix-nav.js | `refatrix-nav.js` (repo 루트) | 화면 `priceCompare` · 권한 목록 · 제품·마케팅 메뉴 · 스페인어 이름 · 간편 모드 타일/하단 탭/고르기 문구 · 버전 `v20261216a` |
| refatrix-users.html | `refatrix-users.html` (repo 루트) | 권한 키 「가격 비교(pricecompare)」 + nav 토큰 · 빌드 `u1216pc` |
| refatrix-pricemaster.html | `refatrix-pricemaster.html` (repo 루트) | ⑤-3 탭(v1) · **⑤-4 💲 가격 비교 탭** · ④ 「이 제품 가격 비교」 단추 · nav 토큰 · 빌드 `pm-1216cmp` |
| comp_price_pg.test.mjs | `refatrix-api/test/comp_price_pg.test.mjs` | 실 DB 시험(검색 · 권한 추가) |
| pricemaster_comp_ui.test.mjs | `refatrix-api/test/pricemaster_comp_ui.test.mjs` | 화면 시험(v1) |
| pricecompare_ui.test.mjs | `refatrix-api/test/pricecompare_ui.test.mjs` | **신규** 화면 + 간편 모드 시험 |
| pricemaster_syd_items_ui · pricemaster_table_cost_ui .test.mjs | `refatrix-api/test/` | 빌드 토큰만 |

**zip 2 · `refatrix_navbump_20261216a.zip`** — repo 루트의 HTML 67개. `refatrix-nav.js?v=20261215a`(finance는 `20261215c`) → `20261216a` 한 줄만 바뀜.

## ⑤ 검증결과

- `node --check`: nav.js · compPrice.js · compPriceRoutes.js · server.js · 화면 인라인 스크립트(pricecompare · pricemaster · users) 통과.
- **pglast**: compPriceRoutes SQL 22개 + compPrice SQL 전부 VALID · 0394 마이그레이션 VALID.
- **마이그레이션**: 빈 DB에 0001~0394 적용 성공, 0394 재실행 무오류.
- **실 PostgreSQL 16** `comp_price_pg` **17/17** 통과(v1 12개 + 검색 · 권한 3개 + 할인률 2개).
  - 할인률: 기본 23 · 10 · 30 · 49(마이그레이션 시드) · 영업사원 읽기 가능 · 수정 불가(can_edit false)
  - 할인률 변경: 영업사원 PUT 403 · 95%는 400 · 빈 요청은 400 · 디렉터 저장 → 다른 사용자 조회 · 검색 응답에 그대로 유지
  - 그 밖에 이번에 더한 항목:
  - 검색: CTR 앞부분 · SYD(기호 무시) · BAW(마스터) · GROB(교차참조 GROB1) · 적용차종 · 4개 브랜드 가격 · 최신 리스트에 없는 코드는 가격 없음
  - 권한: 견적 권한 영업사원 200 · 권한 없음 403 · 그 영업사원도 가격 마스터 API는 403 · `pricecompare` 부여 후 200
- **jsdom** `pricecompare_ui` **19/19** 통과(영업사원 시뮬레이션 → 재계산 · 서버/휴대폰 저장 없음 · 고정값으로 되돌리기 · 디렉터 저장 PUT 포함 · SYD 포지션 49.2 · 59.9 · 100% · 점선 기준 · SYD 가격 없으면 미표시 · embed 한국어 · 상단 메뉴 없음 · 높이 알림 포함)(할인률 고정 표시 · 예전 휴대폰 저장값 삭제 · 디렉터 Cambiar → PUT → 재계산 · Cancelar 포함). 확인한 항목:
  - 스페인어 화면, 3자 미만 차단, 여러 결과 목록 · 1개 자동 선택
  - 순가 정렬 · CTR 대비 $/% 차이 · 가격 없음
  - 목표 3종 권장값(19.1 · 58.1 · 60.2%)과 적용
  - 슬라이더 · 직접 입력(45,5) · ± 버튼
  - 회사 고정 할인률 표시와 디렉터 변경
  - **nav.js를 실제로 함께 실행**해 간편 모드 하단 탭에 「가격비교」가 선택 상태로 나오는지
- **실제 크롬** 캡처: 휴대폰(390×844 · 스페인어)과 가격 마스터 embed(600 · 한국어)에서 겹침 · 잘림이 없는지 확인했습니다(`pricecompare_mobile_vs_pricemaster.png` · `pricecompare_simulation.png`). 슬라이더 색을 CTR 빨강으로 고정했습니다(공통 테마가 파랑으로 덮던 것).
- **회귀 · 가격 마스터**: `pricemaster_comp_ui` **17/17**(⑤-4 탭 위치 · iframe 주소 · 높이 맞춤 · 다른 출처 메시지 무시 포함) · `pricemaster_syd_items_ui` 7/7 · `pricemaster_table_cost_ui` 8/8 통과.

## ⑥ 결정사항

- 별도 앱(APK · iOS) 대신 **ERP 간편 모드 화면**으로 만들었습니다(디렉터 결정 2026-12-16). 로그인 · 권한 · 배포는 ERP와 같습니다.
- 권한은 견적 · 매출 · 가격 마스터 · 가격 비교 중 하나입니다. 화면에는 리스트가만 나오고 원가 · FOB는 나오지 않습니다.
- 브랜드별 할인률은 **회사 공통 고정값**입니다(SYD 23 · BAW 10 · GROB 30 · CTR 시작 49). 디렉터만 저장하고, 저장한 값은 다음 변경 전까지 유지됩니다(1216c). 경쟁사 할인률은 누구나 시뮬레이션할 수 있지만 저장되지 않습니다(1216e).
- 권장 할인률은 0.5% 단위로 반올림해 적용합니다.

## ⑦ 오픈이슈

- **차종 검색**: 지금은 코드로만 찾습니다. 「Aveo 2015」처럼 차종으로 찾기는 제품 찾기 화면에 있으니, 필요하면 같은 검색을 붙이겠습니다.
- v1의 오픈이슈(제품 찾기 화면의 BAW 가격 비교는 예전 교차참조 가격 사용 · 마스터에 SYD 없는 행은 CTR과 이어지지 않음)는 그대로입니다.

## ⑧ 다음액션

1. ② 순서로 배포 → `npm run migrate`(0394) → ③ 시험.
2. 가격 마스터 ⑤-3에 최신 BAW · GROB 가격표를 올립니다.
3. 영업사원 휴대폰에서 간편 모드 → 💲 가격 비교를 안내합니다.
