# REFATRIX handover 2026-12-14 · ERP 제품(CTR) BAW 코드 칸 — [REFATRIX-BAW-COLUMN]

## ① 설명
플랫폼 「BAW 카탈로그」에서 확정한 BAW 코드가 ERP 제품(CTR)의 새 **BAW 칸**에 들어갑니다. 지금 SYD 확정이 SYD 칸(scode)에 들어가는 것과 같은 방식입니다.
그래서 고객이 견적에 BAW 코드를 넣으면 그 BAW가 붙은 CTR로 자동 매칭됩니다.

- DB: `products.baw` (원문 · `' // '` 구분 · 빈 값 `''`) + 색인 표 `product_baw_codes` (하이픈 · 공백 · 대소문자 무시)
- 플랫폼 API: 목록 · 상세 `baw` · q 검색 · `fields=baw` · confirm `fields.baw`/`loaded.baw` · 신규 생성 `baw` · health `routes: "items.baw"`
- ERP 화면: 제품 수정(SYD 칸 옆 BAW 칸) · 제품 목록 BAW 줄 · 제품 검색 · 제품찾기 · 견적 코드 해석 · 견적 제품 검색 · 개발요청 자동 매칭 · 제품 마스터 엑셀 BAW 열
- 기존 경쟁사 교차참조(product_xref_codes)와 크로스레퍼런스 마스터는 그대로 둡니다. 이 칸과 서로 지우지 않습니다.

## ② 배포단계
1. 백엔드 push (아래 ④ 파일 · BACKEND zip) → Railway 「Success」 확인
2. Railway 콘솔 `npm run migrate` → `apply 0385_products_baw.sql`
   - push 와 migrate 사이 몇 분 동안 플랫폼 카탈로그 API는 503 `migration_required`. health 에는 `items.baw`가 없습니다. 그동안 플랫폼은 「ERP 대기」로 쌓아 둡니다. ERP 제품 · 견적 화면은 BAW 기능만 쉬고 정상으로 돕니다.
3. 프론트 push (`refatrix-products.html` · `refatrix-quote.html` · FRONTEND zip) → `Ctrl+Shift+R`
4. 탭 제목 확인: 제품 조회 `ps-1214baw` · 견적 `qt-1214baw`
5. `GET /api/pf-catalog/health` → `version "2026-12-14"` · `routes`에 `"items.baw"` · `migrations.products_baw: true`
6. (승인 후에만) 4번 「옮겨 담기」 — ⑦ 참고

## ③ 테스트방법
- 자동: `TEST_PG_URL=… node --test --test-concurrency=1 test/baw_column_1214.test.mjs` · `node --test test/baw_column_front.test.mjs`
- 운영 수동 (요청서 6번):
  1. ERP 제품 수정에서 시험 제품 BAW 칸 `ZZBAW1 // ZZBAW2` 저장 (또는 플랫폼 confirm) → 이력 1건
  2. 같은 제품 SYD만 수정 → BAW 그대로
  3. 제품 조회에서 `zzbaw1` 검색 → 그 제품 (목록 SYD 칸 아래 「BAW …」 줄)
  4. 견적 입력에 `ZZBAW2` → 그 CTR로 매칭 (보라색 「BAW ZZBAW2」 표시)
  5. health 확인
  6. BAW 칸을 비우고 저장 (시험 값 지우기)

## ④ 변경파일
| 파일 | 레포 경로 | 구분 |
|---|---|---|
| 0385_products_baw.sql | `refatrix-api/migrations/0385_products_baw.sql` | 신규 · 마이그레이션 |
| bawCodes.js | `refatrix-api/src/bawCodes.js` | 신규 |
| pfCatalog.js | `refatrix-api/src/pfCatalog.js` | 수정 |
| pfCatalogCreate.js | `refatrix-api/src/pfCatalogCreate.js` | 수정 |
| quoteBuild.js | `refatrix-api/src/quoteBuild.js` | 수정 |
| devMatchSweep.js | `refatrix-api/src/devMatchSweep.js` | 수정 |
| productDelete.js | `refatrix-api/src/productDelete.js` | 수정 |
| pfCatalogRoutes.js | `refatrix-api/src/routes/pfCatalogRoutes.js` | 수정 |
| productRoutes.js | `refatrix-api/src/routes/productRoutes.js` | 수정 (루트의 오래된 사본 `refatrix-api/productRoutes.js` 아님) |
| quoteRoutes.js | `refatrix-api/src/routes/quoteRoutes.js` | 수정 |
| finderRoutes.js | `refatrix-api/src/routes/finderRoutes.js` | 수정 |
| devRequestRoutes.js | `refatrix-api/src/routes/devRequestRoutes.js` | 수정 |
| baw_existing_count.sql | `refatrix-api/scripts/baw_existing_count.sql` | 신규 · 읽기 전용 건수 조회 |
| baw_backfill_from_xref.sql | `refatrix-api/scripts/baw_backfill_from_xref.sql` | 신규 · **승인 전 실행 금지** |
| baw_column_1214.test.mjs | `refatrix-api/test/baw_column_1214.test.mjs` | 신규 테스트 |
| baw_column_front.test.mjs | `refatrix-api/test/baw_column_front.test.mjs` | 신규 테스트 |
| (테스트 9개) | `refatrix-api/test/pf_api_1202 · pf_v3_1204 · *_front …` | 버전 · 탭 토큰 문자열만 |
| refatrix-products.html | `refatrix-products.html` (레포 루트) | 수정 · 프론트 |
| refatrix-quote.html | `refatrix-quote.html` (레포 루트) | 수정 · 프론트 |

## ⑤ 검증결과
- `node --check`: 바뀐 JS 11개 통과
- pglast: 마이그레이션과 새 SQL 6개 파싱 통과
- 실제 PostgreSQL 16 (마이그레이션 0001~0385 새 DB):
  - `baw_column_1214` 2/2 통과: 요청서 6번 ①~⑥, 409, create, PATCH, 검색, 제품찾기, 엑셀, 개발요청 자동 매칭, 한 BAW → 두 CTR
  - 기존 pf_catalog · pf_catalog_create · pf_api_1202 · pf_v3_1204 · pf_catalog_pos · xref_master_e2e · product_oe · product_delete · vehicle_map_e2e · lead_portal · products_kit_search_pg 모두 통과
- 0385 전 DB (반쪽 배포): 제품 목록 · 상세 · 수정 · 신규, 견적 resolve · search, 제품찾기, 엑셀 모두 200. pf-catalog는 503, health에 items.baw 없음 (의도대로)
- jsdom: `baw_column_front` 5/5 통과
- 기존에 실패하던 화면 테스트 (product_oe_front 2 · product_ref_new_front 2 · product_dims_front 5 · xref_cols_front 2 · xref_master_front 3 · quote_vehicle_pick_front 5 · quote_kit_filter_front 1)와 batch_delete · safe_delete · crm_quote_inbound 2 · quote_devreq_on_save 1 · quote_summary_search 1은 원본 코드에서도 같은 건수로 실패합니다. 이번 변경과 무관합니다.

## ⑥ 결정사항 (이번에 정한 것 — 바꾸려면 알려 주세요)
1. **응답 `baw`의 뜻이 바뀝니다.** 12-02부터 `items[].baw`는 크로스레퍼런스 마스터의 BAW였습니다. 이제는 **ERP 제품 BAW 칸**입니다. 마스터 BAW는 `baw_xref`로 옮겼고, `refs.BAW`는 그대로 마스터 값입니다. 플랫폼 BAW 카탈로그가 마스터 BAW를 참고값으로 쓰고 있었다면 `baw_xref`로 바꿔 읽어야 합니다.
2. BAW는 SYD 카탈로그 점검 지문에 넣지 않았습니다. 그래서 ERP에서 BAW만 고쳐도 「확인완료 → 재확인」으로 뒤집히지 않고, 기존 확인완료도 모두 그대로입니다.
3. 견적 매칭 순서: ① CTR 정확 → ② SYD ∪ OE → **②ᵇ ERP BAW 칸** → ③ 크로스레퍼런스 마스터 → ④ 제품 교차참조. 사람이 확정한 연결이 마스터 추정보다 앞섭니다. 브랜드를 BAW로 고르거나 비우면 봅니다. GROB · KYB 등을 고르면 보지 않습니다.
4. 한 BAW가 여러 CTR에 붙어도 막지 않습니다. 견적에서는 후보 여럿으로 떠서 사람이 고릅니다.
5. 저장 모양: 대문자 · 정규화 중복 제거 · `' // '`. 구분자는 `//`, 줄바꿈, `;`, `,`를 받습니다.
6. 제품 마스터 엑셀의 BAW 열은 정보용입니다. 업로드 파서는 읽지 않습니다 (BAW는 제품 수정 화면이나 플랫폼에서).

## ⑦ 오픈이슈
1. **옮겨 담기 건수 회신 필요**: `scripts/baw_existing_count.sql`을 Railway Postgres Query에서 실행해 결과 표를 플랫폼에 보내 주세요. 운영 DB 건수는 이 작업에서 볼 수 없었습니다. 승인되면 `scripts/baw_backfill_from_xref.sql`을 실행합니다.
2. 플랫폼 BAW 카탈로그의 confirm은 SYD 카탈로그와 같은 경로라서, 그 제품을 SYD 카탈로그 「확인완료」로도 기록합니다 (요청서대로 「규칙은 SYD와 같다」). 샘플 계획표 OE 추가처럼 「확인완료로 남기지 않음」이 필요하면 `mode:'baw_only'`를 따로 만들어야 합니다.
3. 제품찾기(코드 검색) 결과 카드의 브랜드별 코드 목록에는 아직 BAW 칸이 나오지 않습니다. 찾기는 됩니다.

## ⑧ 다음액션
- Sebastian: 배포 (②) → health 확인 → `baw_existing_count.sql` 결과를 플랫폼에 회신
- 플랫폼: health `items.baw` 확인 후 BAW 확정 전송 시작 · `baw_xref` 읽기로 전환 (⑥-1)
- 승인 후: `baw_backfill_from_xref.sql` 실행
