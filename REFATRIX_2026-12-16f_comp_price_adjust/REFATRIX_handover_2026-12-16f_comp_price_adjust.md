# REFATRIX 인수인계 · 2026-12-16f · 경쟁사 가격 일괄 % 인상 · 인하 (적용일 예약) + 모바일 연동

**마이그레이션 0395 (새 파일)** · nav 무변경 · 플랫폼(Netlify) 파일 없음
**산출물**: `refatrix_comp_adjust_v1.zip` — 12파일(백엔드 4 · 마이그레이션 1 · 화면 2 · 시험 5)
**베이스**: 라이브 main **`83a1e58` 「경쟁사 가격입력」**(15:19 push · 가격 비교 v4 배포본)을 다시 받아서 그 위에 만들었습니다.
- 그 사이 라이브에서 바뀐 `approvalRoutes.js`는 건드리지 않았습니다(이 묶음에 없음).

**빌드 토큰**: 가격 마스터 `pm-1216cmp` → **`pm-1216adj`** · 가격 비교 `pc-1216e` → **`pc-1216f`**

> ⚠ **0394는 이미 돌린 상태라고 보고 새 파일 0395로 만들었습니다.** 마이그레이션은 파일 이름으로 한 번만 돕니다. 그래서 0394에 덧붙이면 운영 DB에서 실행되지 않습니다. 0394 파일은 라이브 그대로입니다.

## ① 설명

요청: 경쟁사 가격을 파일로 올리는 것 말고도, 「○월 ○일부터 전 품목 ○% 인상/인하」 정보를 받으면 **전 제품에 일률적으로 %를 적용**하고 싶습니다. 그리고 그 결과가 모바일과 연동되는지 확인하고 싶습니다.

**가격 마스터 › ⑤-3 맨 위 「📈 경쟁사 가격 일괄 % 인상 · 인하 (적용일 예약)」** — 수정 권한 + PIN

| 입력 | 내용 |
|---|---|
| 브랜드 | **SYD · BAW · GROB** |
| 방향 · % | ▲ 인상(최대 100%) / ▼ 인하(최대 50%) |
| 적용일 | 오늘 또는 미래 날짜. 미래면 **예약** |
| 메모 | 선택. 예) 「BAW 공문 12/10」 |

- **동작**:
  - 그 브랜드에서 「기준일 ≤ 적용일」인 **가장 최신 리스트 × (1 ± %)**(0.01 반올림)로 **새 리스트**를 만들고, 기준일 = 적용일로 둡니다.
  - 파일로 올린 리스트와 똑같이 다룹니다: 앞 리스트 비교(전 품목 인상 / 인하) · 가격표 · 코드 이력 · CTR 연결 · 엑셀.
  - 목록에는 **「예정」 · 「일괄 +5%」** 배지가 붙습니다.
  - 되돌리기 = 그 리스트 **삭제(PIN)**.
- **「지금 유효한 리스트」 규칙(새로 정함)** = 기준일이 오늘(멕시코) 이전인 리스트 중 가장 최신. 미래 기준일 리스트는 그날부터 쓰입니다.
  - BAW · GROB: 가격 비교(휴대폰 · ⑤-4) · ⑤-3 가격표 기본값 · 앱 API가 이 규칙을 따릅니다.
  - **SYD**: 적용일이 되면 **제품 마스터 SYD List도 자동으로** 바뀝니다. 가격 마스터 감시(5분 주기)가 00:00 이후 5분 안에 한 번 처리합니다.
  - SYD 파일 업로드 · 삭제 · ⑤-2 SYD 가격표 기본값도 같은 규칙을 씁니다. 그래서 예약 리스트가 있어도 오늘 리스트를 올리면 바로 반영됩니다.
- **모바일 연동 — 예**:
  - 휴대폰 간편 모드 「Comparar precios」와 가격 마스터 ⑤-4는 서버에서 「지금 유효한 리스트」의 가격을 읽습니다. 그래서 적용일이 되면 **아무것도 안 해도 바뀐 가격으로 비교**합니다.
  - 적용일 전에는 비교 화면 위에 노란 안내가 나옵니다. 스페인어 예) 「⏳ Cambios programados (aún no aplicados): BAW +5% desde 2027-01-02」. 한국어 화면에서는 「예약된 경쟁사 가격 변경」.

## ② 배포단계

1. 라이브(`83a1e58`)를 Fetch/Pull → zip을 repo 루트에 풀어 덮어쓰기 → Commit → Push.
   - Push 전 확인: 변경이 **11파일 + 새 파일 1개(0395)**여야 합니다.
   - `refatrix-pricemaster.html` 약 +57 / −8, `refatrix-pricecompare.html` 약 +6 / −3. 이보다 크면 낡은 사본입니다.
2. Railway **Success** → 콘솔 `npm run migrate` → **`apply 0395_comp_price_adjust.sql`** 확인.
   - 0394를 아직 안 돌렸다면 0394 · 0395가 차례로 적용됩니다.
   - 마이그레이션 전에는 📈 카드에서 「서버 마이그레이션(0395) 후에 쓸 수 있습니다」가 나오고, 나머지는 종전대로 동작합니다.
3. `Ctrl+Shift+R` → 탭 제목 `pm-1216adj` · `pc-1216f`.

## ③ 테스트방법 (5분)

1. 가격 마스터 → ⑤-3 → 📈 카드 → BAW · ▲ · 5 · **내일 날짜** → 「만들기」.
   - 확인 창에 기준 리스트(날짜 · 코드 수)가 맞는지 봅니다 → PIN.
2. 아래 BAW 리스트 목록 맨 위에 「내일 날짜 · **예정 · 일괄 +5%**」가 생기고, 인상 수 = 코드 수인지 봅니다.
3. 가격표 리스트 선택: 기본이 「(현재)」 리스트인지, 「(예정)」을 고르면 +5% 가격이 보이는지 봅니다.
4. 휴대폰 → 간편 모드 → 💲 가격 비교 → BAW 코드가 있는 제품을 찾습니다.
   - 노란 「⏳ … BAW +5% desde (내일)」 안내가 나오고, 가격은 아직 그대로인지 봅니다.
5. 시험이면 목록에서 그 리스트를 **삭제**(PIN)합니다.
   - 오늘 날짜로 만들면 즉시 바뀝니다. SYD라면 ① 가격표의 SYD List도 바로 바뀝니다.

## ④ 변경파일

| 파일 | repo 경로 | 구분 |
|---|---|---|
| 0395_comp_price_adjust.sql | `refatrix-api/migrations/0395_comp_price_adjust.sql` | **신규** — `comp_price_lists` · `syd_price_lists`에 `adj_pct` · `base_list_id`, SYD 동기화 표시 `syd_synced_list` |
| compPrice.js | `refatrix-api/src/compPrice.js` | `currentCompListId` · `adjustCompetitorPrices`(SYD · 경쟁사 공통) · 앱 가격 = 지금 유효한 리스트 |
| compPriceRoutes.js | `refatrix-api/src/routes/compPriceRoutes.js` | **`POST /api/price-master/comp/adjust`**(PIN · 0395 확인) · 목록에 adj_pct · scheduled · note · 가격표 기본 = 지금 유효한 리스트 · 검색 응답에 `upcoming`(예약 변경) |
| priceMaster.js | `refatrix-api/src/priceMaster.js` | `currentSydListId` · `syncCurrentSyd` · `syncDueSyd`(5분 감시에 추가) |
| priceMasterRoutes.js | `refatrix-api/src/routes/priceMasterRoutes.js` | SYD 업로드 · 삭제 동기화 = 지금 유효한 리스트 · SYD 가격표 기본 = 지금 유효한 리스트 · 목록에 adj_pct · scheduled |
| refatrix-pricemaster.html | `refatrix-pricemaster.html` (repo 루트) | 📈 카드 · 확인 창 · 「예정」/「일괄 %」 배지(⑤ SYD · ⑤-3) · 리스트 선택 「(현재)/(예정)」 · `pm-1216adj` |
| refatrix-pricecompare.html | `refatrix-pricecompare.html` (repo 루트) | 예약 변경 안내(스페인어 · 한국어) · `pc-1216f` |
| 시험 5개 | `refatrix-api/test/comp_price_pg · pricecompare_ui · pricemaster_comp_ui · pricemaster_syd_items_ui · pricemaster_table_cost_ui .test.mjs` | 새 시험 + 빌드 토큰 |

## ⑤ 검증결과

- **빈 DB에서 0001 ~ 0395 전체 마이그레이션 성공**(0394 → 0395 순서). 0395 재실행 무오류. pglast로 0395 · 새 SQL 40개 VALID.
- `node --check`: compPrice · compPriceRoutes · priceMaster · priceMasterRoutes · server · 화면 인라인 스크립트.
- **실 PostgreSQL 16** `comp_price_pg` **21/21**(기존 17 + 일괄 % 4). 확인한 항목:
  - 검증: 브랜드 · 0% · −60% · 지난 날짜 · PIN 틀림 · 기준 리스트 없음 · 영업사원 403
  - BAW +10% 오늘: 기준 08-01 × 1.1 = 99, 비교 인상 2, 앱 가격 즉시 반영
  - GROB −5% 미래: 오늘은 420 그대로 · 예약 안내 · 가격표 기본은 현재 리스트 · 적용일에 399
  - SYD +5% 오늘: 제품 SYD List 1140 → 1197 즉시
  - SYD −10% 미래: 감시가 오늘은 아무것도 안 함 → 적용일에 1077.3으로 갱신 → 다시 돌려도 한 번만
- **SYD 회귀**: `price_syd_items_pg` 8/8 · `price_table_cost_pg` 9/9.
  - `price_master_pg`는 3 / 44로, 이번 변경 전 main과 같습니다(시험 환경 문제 · 무관).
- **jsdom**: `pricemaster_comp_ui` **22/22**(📈 카드 잠김 · 안내 · 인하 전환 · 기준 리스트 확인 창 · PIN → POST 본문 · 결과 · 배지 · 현재 리스트 기본) · `pricecompare_ui` **20/20**(예약 안내) · `pricemaster_syd_items_ui` 7/7 · `pricemaster_table_cost_ui` 8/8.

## ⑥ 결정사항

- 일괄 %는 **새 리스트를 만드는 방식**입니다. 기존 리스트를 고치지 않으므로 이력 · 비교 · 되돌리기(삭제)가 업로드와 같습니다.
- 「지금 유효한 리스트」 = 기준일 ≤ 오늘(멕시코) 중 최신. 미래 기준일 = 예약.
- 한 브랜드 안에서 %는 전 품목 동일합니다(품목별 %는 다음 단계).
- 반올림은 0.01입니다. 인상 최대 100%, 인하 최대 50%.

## ⑦ 오픈이슈

- **품목(Familia)별 %**: 「로툴라만 7%」 같은 경우는 지금은 안 됩니다. 필요하면 Familia 선택칸을 붙이겠습니다.
- 예약 리스트 위에 또 예약을 걸면(같은 브랜드, 더 늦은 날짜) 앞 예약 리스트를 기준으로 겹쳐 계산합니다(복리). 확인 창에 기준 리스트 날짜가 보이니 확인하고 만드세요.
- VAZLO · KYB · MOOG도 서버는 받지만, 화면 브랜드 선택에는 SYD · BAW · GROB만 있습니다.

## ⑧ 다음액션

1. ② 순서로 배포 → `npm run migrate`(0395) → ③ 시험.
2. 다음 경쟁사 인상 · 인하 공지를 받으면 📈 카드로 적용일 예약.
