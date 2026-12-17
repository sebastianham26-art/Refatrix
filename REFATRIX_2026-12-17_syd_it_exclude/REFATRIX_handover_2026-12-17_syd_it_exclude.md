# REFATRIX 인수인계 · 2026-12-17 · SYD 「IT」 접미사 코드 가격 비교 제외

**마이그레이션 0396** · nav 무변경 · 플랫폼(Netlify) 파일 없음
**산출물**: `refatrix_syd_it_exclude_v1.zip` — 9파일(백엔드 3 · 마이그레이션 1 · 화면 1 · 시험 4)
**베이스**: 라이브 main **`814284b` 「가격조정」**(2026-12-16 16:01). 작업 직전 · 직후 두 번 확인했고 변경 없었습니다.
**빌드 토큰**: 가격 마스터 `pm-1216adj` → **`pm-1217it`** (가격 비교 화면은 그대로 `pc-1216f`)

## ① 설명

요청: SYD 품목 코드 중 **IT로 끝나는 제품의 가격은 비교에서 빼기**.

- IT 코드는 SYD의 중복 수입 SKU입니다. 예) `1003002IT` · `12475475-LIT` · `352181-S/RIT`.
  - 6월 22일 CTR VS SYD 기준 파일 확인 결과: SYD 코드 3,233개 중 **1,059개**가 IT로 끝났습니다. 그중 375개는 같은 번호의 기본 코드가 따로 있습니다.
- **규칙**: 정규화한 코드(대문자 · 영숫자)가 `IT`로 끝나면 제외합니다. 단 **`…KIT`는 제외하지 않습니다**(예: `YS4Z-KIT`는 진짜 키트 코드).
- **바뀐 곳**:

| 화면 · 기능 | 변경 |
|---|---|
| 제품 마스터 **SYD List**(`products.list_price_syd`) | 한 CTR의 SYD 여러 개 중 **IT 코드를 빼고** 가장 높은 값. **IT 코드로만** 이어진 제품은 SYD List를 비웁니다(비교 대상 없음). |
| ① 가격표 CTR÷SYD · 「SYD 비율」 일괄 변경 | 위 SYD List를 쓰므로 자동으로 IT 제외 |
| ⑤-2 SYD 가격표 | IT 코드 줄은 **흐리게 + 「IT · 비교 제외」 배지**. CTR 연결 · 우리 List · CTR÷SYD가 비고, 「CTR 연결됨」 KPI에서도 빠집니다. 줄 자체는 리스트 기록이라 그대로 보입니다. |
| ⑤ SYD 리스트 리포트(제품별 제안) | IT 값 제외(IT로만 이어진 제품은 리포트에 없음) |
| ④ 제품별 이력 › SYD 가격 | IT 값 제외 |
| 📱 간편 모드 가격 비교 · ⑤-4 | SYD 가격 = 위 SYD List(IT 제외). SYD 코드 칩에도 IT 코드가 보이지 않습니다. IT 코드로 검색하면 제품은 찾아 주되, 가격은 비교하지 않습니다. |

- **이미 들어 있는 값**: 마이그레이션 0396이 SYD 동기화 표시를 지웁니다. 그러면 가격 마스터 감시(5분 주기)가 배포 후 5분 안에 **지금 유효한 SYD 리스트로 전 제품 SYD List를 새 규칙으로 한 번 다시 계산**합니다. IT로만 이어진 제품은 이때 비워집니다.

## ② 배포단계

1. 라이브(`814284b`) Fetch/Pull → zip을 repo 루트에 풀어 덮어쓰기 → Commit → Push.
   - Push 전 확인: 변경 **7파일 + 새 파일 2개**(0396 · 시험). `refatrix-pricemaster.html`은 +4 / −4.
2. Railway **Success** → 콘솔 `npm run migrate` → **`apply 0396_syd_it_exclude.sql`** 확인.
3. 5분쯤 뒤(감시가 다시 계산) 가격 마스터 `Ctrl+Shift+R` → 탭 제목 `pm-1217it`.
   - Railway 로그에 `[priceMaster] SYD 리스트 #… 적용일 도래 — 제품 SYD List n개 갱신`이 한 번 찍힙니다.

## ③ 테스트방법 (3분)

1. ⑤-2 SYD 가격표 → 검색 `IT` → IT 줄이 흐리고 「IT · 비교 제외」 배지가 있으며 CTR 칸이 비었는지 봅니다.
2. ① 가격표에서 예전에 IT 코드만 대응품번이던 제품을 찾습니다 → SYD List가 비었는지 봅니다. 기본 코드 + IT 코드가 함께 있던 제품은 기본 코드 가격인지 봅니다.
3. 휴대폰 간편 모드 💲 가격 비교에서 같은 제품을 찾습니다 → SYD 줄이 IT 제외 가격(또는 「Sin precio de lista」)인지 봅니다.

## ④ 변경파일

| 파일 | repo 경로 | 구분 |
|---|---|---|
| 0396_syd_it_exclude.sql | `refatrix-api/migrations/0396_syd_it_exclude.sql` | **신규** — SYD 동기화 표시 삭제 → 감시가 새 규칙으로 한 번 다시 계산 |
| priceMaster.js | `refatrix-api/src/priceMaster.js` | `isSydIT` · `SYD_IT_SQL` · `SYD_NOT_IT_SQL`. `syncProductSydPrices`가 IT를 빼고 계산하며, IT로만 이어지면 NULL |
| priceMasterRoutes.js | `refatrix-api/src/routes/priceMasterRoutes.js` | ⑤-2 CTR 연결(SYD_LINK_CTE) · 리포트 · ④ SYD 이력에서 IT 제외 · 줄마다 `is_it` |
| compPriceRoutes.js | `refatrix-api/src/routes/compPriceRoutes.js` | 가격 비교 검색의 SYD 코드 칩에서 IT 제외 |
| refatrix-pricemaster.html | `refatrix-pricemaster.html` (repo 루트) | ⑤-2 「IT · 비교 제외」 표시 · 안내문 · `pm-1217it` |
| syd_it_exclude_pg.test.mjs | `refatrix-api/test/syd_it_exclude_pg.test.mjs` | **신규** 실 DB 시험 |
| pricemaster_syd_items_ui · pricemaster_comp_ui · pricemaster_table_cost_ui .test.mjs | `refatrix-api/test/` | IT 표시 시험 · 빌드 토큰 |

## ⑤ 검증결과

- 빈 DB에 **0001 ~ 0396 전체 마이그레이션 성공**. pglast로 0396 · 동기화 SQL VALID. `node --check` 3파일 통과.
- **실 PostgreSQL 16** `syd_it_exclude_pg` **6/6** 통과. 확인한 항목:
  - 규칙: `1003002IT` · `12475475LIT` · `352181SRIT` · `ES2012SIT`는 제외. `YS4ZKIT` · `ITA123`은 남김.
  - 0396 후 감시가 한 번만 다시 계산: 기본+IT 제품은 150 → 100, IT만 있는 제품은 80 → 없음, KIT 제품은 60.
  - ⑤-2: IT 줄은 연결 없음 · `is_it` · KPI 연결 2. ⑤ 리포트 · ④ 이력: IT 제외.
  - 📱 검색: SYD 칩 · 가격 IT 제외, IT 코드로도 제품은 찾음.
- **회귀** 전부 통과: `price_syd_items_pg` 8/8 · `price_table_cost_pg` 9/9 · `comp_price_pg` 21/21 · jsdom `pricemaster_syd_items_ui` 8/8(IT 배지 포함) · `pricemaster_comp_ui` 22/22 · `pricemaster_table_cost_ui` 8/8 · `pricecompare_ui` 20/20.

## ⑥ 결정사항

- IT 판정은 「정규화 코드가 IT로 끝남, 단 …KIT 제외」입니다(기준 파일 3,233개 코드로 확인).
- IT 코드 줄은 SYD 가격표에서 숨기지 않고 표시만 합니다. 리스트 기록이기 때문입니다.
- IT로만 이어진 제품은 SYD List를 **비웁니다**. 그 제품은 SYD 비교 · SYD 비율 변경에서 빠집니다.

## ⑦ 오픈이슈

- 대응품번이 IT 코드뿐인 CTR 제품(기준 파일 기준 약 680개 IT 코드에 기본 코드가 없음)은 이제 SYD 비교값이 없습니다. 기본(IT 없는) SYD 코드를 대응품번에 더하면 다시 비교됩니다.
- 크로스레퍼런스 마스터(BAW · GROB → SYD → CTR) 연결은 이번에 바꾸지 않았습니다(코드 연결용이고 가격 비교가 아님).

## ⑧ 다음액션

1. ② 순서로 배포 → `npm run migrate`(0396) → 5분 뒤 ③ 확인.
2. 필요하면 IT만 있는 제품 목록을 뽑아 기본 SYD 코드를 보완합니다.
