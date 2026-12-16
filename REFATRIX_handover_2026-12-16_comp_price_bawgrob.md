# REFATRIX 인수인계 · 2026-12-16 · 가격 마스터 ⑤-3 경쟁사 BAW · GROB 가격 리스트

**마이그레이션 0394** · nav 무변경 · 플랫폼(Netlify) 파일 없음
**산출물**: `refatrix_comp_price_v1.zip` (GitHub repo 하나 — 백엔드 + 화면 + 시험)
**베이스**: 라이브 main `059e5c6` (2026-12-16 13:16 기준)
**빌드 토큰**: 가격 마스터 `pm-1125kt` → **`pm-1216cp`**

## ① 설명

요청: 가격 비교 앱(SYD · BAW · GROB · CTR)에 쓸 BAW · GROB 리스트가를 ERP 가격 마스터에 직접 올릴 수 있게.

**제품·마케팅 › 가격 마스터 › ⑤-3 경쟁사 BAW · GROB** 탭을 새로 만들었습니다(⑤-2 SYD 가격표 바로 뒤). SYD 탭과 같은 흐름을 브랜드별로 씁니다.

| 화면 부분 | 하는 일 |
|---|---|
| 브랜드 선택 (BAW / GROB) | 위쪽 버튼. 바꾸면 업로드 · 목록 · 가격표가 모두 그 브랜드로 바뀜 |
| 올리기 | 파일 + 리스트 기준일 → **올리고 비교**. 같은 브랜드의 바로 앞 리스트와 코드별 비교(인상 · 인하 · 같음 · 신규 · 사라짐) |
| 📄 업로드 엑셀양식 받기 | `Refatrix_BAW_Plantilla.xlsx` / `Refatrix_GROB_Plantilla.xlsx` — 첫 시트 헤더 `Clave BAW · Precio Lista · Familia · Descripcion` + 작성방법 시트 |
| 리스트 목록 | 기준일 · 파일 · 코드 수 · 비교 결과 · 올린 사람 · [가격표] · [삭제(PIN)] |
| 가격표 | 코드 · 품명 · Familia · List Price · 앞 리스트 · 변동 · **연결된 CTR 코드(경로 표시)** · 우리 List · **CTR ÷ BAW(GROB)** · 검색 · 보기 필터 · 제목 정렬 · 엑셀 다운로드 · 코드 누르면 리스트별 가격 이력 |

**파일 읽기 규칙**
- 원본 가격표를 그대로 올려도 됩니다. 예: BAW LISTA GENERAL의 `CODIGO BAW` · `PRECIO` 열.
- 시트가 여러 개면 코드 · 가격 열이 있는 시트를 고릅니다.
- `REFERENCIA n` 열은 코드로 쓰지 않습니다.
- 코드 열을 찾는 순서: **고른 브랜드 이름이 붙은 열**(`CODIGO BAW` · `Clave BAW` · `BAW`)을 먼저, 없으면 일반 코드 열(`CODIGO` · `CLAVE` · `ARTICULO`).
  - 그래서 BAW를 고른 채 `CODIGO GROB`만 있는 파일을 올리면 「열을 찾지 못했습니다」가 나옵니다(브랜드 잘못 고름 방지).
- 가격의 `$` · 콤마는 지웁니다. 같은 코드가 두 번 나오면 첫 줄 값을 씁니다. 0 이하나 숫자가 아닌 값은 오류로 빠집니다.

**CTR 연결** — 저장하지 않고 볼 때마다 찾습니다. 그래서 크로스레퍼런스 마스터나 대응품번이 바뀌면 바로 반영됩니다.
1. **크로스레퍼런스 마스터**: BAW 코드가 있는 행 → 같은 행 SYD → ERP 대응품번(Clave SyD) → CTR. 또는 마스터 CTR 칸.
2. **제품 교차참조**(product_xref_codes): 그 브랜드로 등록된 코드. `GROB1` · `VASLO` 같은 표기도 같은 브랜드로 봅니다.

**가격 비교 앱용 API**: `GET /api/price-master/comp/compare?codes=CQ0728R,CB0011`
- CTR별로 우리 List · SYD List · BAW · GROB의 **가장 최신 리스트** 가격을 줍니다.
- 한 CTR에 같은 브랜드 코드가 여럿이면 **가장 높은 값**을 씁니다(SYD와 같은 결정).

**제품 마스터 가격은 바뀌지 않습니다.**

## ② 배포단계

1. zip을 repo 루트에 풀어 덮어씁니다 → GitHub Desktop Fetch/Pull → Commit → Push.
   - Push 전에 변경 파일이 ④ 표의 9개인지 확인합니다. `refatrix-pricemaster.html`은 +232 / −7여야 합니다. 이보다 크면 낡은 사본입니다.
2. Railway **Success** 확인 → 콘솔에서 `npm run migrate` 실행(**0394_comp_price_lists.sql**).
3. 가격 마스터 화면 `Ctrl+Shift+R` → 탭 제목에 **`pm-1216cp`**가 보이는지 확인.
   - 마이그레이션 전에는 ⑤-3 탭에만 「서버 마이그레이션(0394) 후에 쓸 수 있습니다」가 나오고, 다른 탭은 종전대로 동작합니다.

## ③ 테스트방법 (5분)

1. ⑤-3 탭 → **BAW** → BAW 가격표 원본(LISTA GENERAL) 선택.
   - 메시지 「읽음(BAW): 시트 … · 코드 열 「CODIGO BAW」 · 가격 열 「PRECIO」」를 확인합니다.
   - 기준일을 맞추고 **올리고 비교**를 누릅니다.
2. 결과 메시지의 **CTR 연결 n개**와 아래 가격표 KPI(코드 · CTR 연결 · 평균 List)를 확인합니다.
3. 가격표 「보기 = CTR 연결됨」에서 아는 제품 하나를 찾습니다.
   - 우리 List와 CTR ÷ BAW가 맞는지 봅니다.
   - BAW 코드를 누르면 이력 창이, CTR 코드를 누르면 ④ 제품별 이력이 열립니다.
4. **GROB**로 바꾸고 같은 순서로 GROB 리스트를 올립니다.
5. 앱용 API를 확인합니다. 브라우저 콘솔에서:
   `fetch(JSON.parse(sessionStorage.refatrix_session).api+'/api/price-master/comp/compare?codes=<CTR코드>',{headers:{Authorization:'Bearer '+JSON.parse(sessionStorage.refatrix_session).token}}).then(r=>r.json()).then(console.log)`
   → `competitors.BAW.price` · `competitors.GROB.price`가 나오는지 봅니다.
6. 시험으로 올린 리스트는 목록의 **삭제(PIN)**로 지울 수 있습니다.

## ④ 변경파일

| 파일 | repo 경로 | 구분 |
|---|---|---|
| 0394_comp_price_lists.sql | `refatrix-api/migrations/0394_comp_price_lists.sql` | **신규** — `comp_price_lists`(brand · 기준일 · 비교 결과) · `comp_price_items`(코드 · 가격 · Familia · 품명) |
| compPrice.js | `refatrix-api/src/compPrice.js` | **신규** — 브랜드 정리 · 파서(SYD 규칙 재사용) · 앞 리스트 비교 · CTR 연결 · CTR별 경쟁사 가격 |
| compPriceRoutes.js | `refatrix-api/src/routes/compPriceRoutes.js` | **신규** — status · lists(올리기 · 목록 · 삭제) · items · history · compare |
| server.js | `refatrix-api/src/server.js` | import 1줄 + register 1줄 |
| refatrix-pricemaster.html | `refatrix-pricemaster.html` (repo 루트) | ⑤-3 탭 · 파일 읽기 · 양식 · 목록 · 가격표 · 이력 · 엑셀 · 빌드 `pm-1216cp` |
| comp_price_pg.test.mjs | `refatrix-api/test/comp_price_pg.test.mjs` | **신규** 실 DB 시험 |
| pricemaster_comp_ui.test.mjs | `refatrix-api/test/pricemaster_comp_ui.test.mjs` | **신규** 화면 시험 |
| pricemaster_syd_items_ui.test.mjs | `refatrix-api/test/pricemaster_syd_items_ui.test.mjs` | 빌드 토큰만 갱신 |
| pricemaster_table_cost_ui.test.mjs | `refatrix-api/test/pricemaster_table_cost_ui.test.mjs` | 빌드 토큰만 갱신 |

API 요약 (권한 = 가격 마스터 `pricemaster` 열람 · 수정, 디렉터 전체)

| 메서드 · 경로 | 권한 |
|---|---|
| `GET /api/price-master/comp/status` | 열람 |
| `POST /api/price-master/comp/lists` | 수정 |
| `GET /api/price-master/comp/lists?brand=` | 열람 |
| `GET /api/price-master/comp/items?brand=&list_id=&q=&familia=&view=&sort=&dir=&offset=&limit=` | 열람 |
| `GET /api/price-master/comp/items/history?brand=&code=` | 열람 |
| `DELETE /api/price-master/comp/lists/:id` (PIN) | 수정 |
| `GET /api/price-master/comp/compare?codes=&brands=` | 열람 |

## ⑤ 검증결과

- `node --check`: compPrice.js · compPriceRoutes.js · server.js · 화면 인라인 스크립트 3블록 통과.
- **pglast**: 새 SQL 30개 전부 VALID(`${}` → 1 치환) + 0394 마이그레이션.
- **마이그레이션**: 빈 DB에 0001~0394 전부 적용 성공. 0394를 한 번 더 실행해도 오류 없음(IF NOT EXISTS).
- **실 PostgreSQL 16 종단** `comp_price_pg` **12/12** 통과. 확인한 항목:
  - 입력 검증: 브랜드(SYD · 모르는 브랜드 거부) · 날짜 · 미래 날짜 · 빈 줄
  - 중복 · 오류 줄 처리, 브랜드 별칭(`baw` → BAW)
  - 앞 리스트 비교(인상 1 · 인하 1 · 같음 1 · 신규 2 · 사라짐 1). BAW와 GROB는 따로 비교
  - CTR 연결: 마스터 SYD · 마스터 CTR 칸 · 교차참조 `GROB1`. 삭제된 제품과 ERP에 없는 SYD는 「연결 없음」
  - 가격표: 보기 6종 · 검색(기호 무시 · CTR 코드) · Familia · 정렬 · 페이지. 다른 브랜드 리스트 id는 404
  - 코드 이력
  - compare: 코드 여럿이면 가장 높은 값(250) · 없는 코드
  - 옛 리스트를 나중에 올리면 뒤 리스트의 비교 대상이 다시 맞춰짐
  - 삭제: PIN 틀림 403 · CASCADE · 뒤 리스트 재비교 · 최신가 변경
  - 제품 마스터 가격 불변
- **jsdom 화면** `pricemaster_comp_ui` **15/15** 통과. 확인한 항목:
  - 탭 위치 · 기본 조회 · 9열 표 · KPI
  - 보기 · 정렬 쿼리, 이력 창
  - 여러 시트 원본(LISTA GENERAL · `CODIGO BAW` · `REFERENCIA` 제외 · `$1,140.50` → 1140.50)
  - 올리기 요청 본문, 브랜드를 잘못 고르면 열을 못 찾음
  - 브랜드 전환 시 초기화
  - 양식 파일, 엑셀 10열, 삭제 PIN
- **회귀**:
  - 통과: `pricemaster_syd_items_ui` 7/7 · `pricemaster_table_cost_ui` 8/8 · `price_syd_items_pg` 8/8 · `price_table_cost_pg` 9/9 · `xref_master_e2e` · `syd_names`
  - `price_master_pg`(44건)와 `xref_master_front`(2건)는 실패하지만, 이번 변경 전 main에서도 똑같이 실패합니다(시험 환경 문제 · 이번 변경과 무관).

## ⑥ 결정사항

- 이번 변경은 SYD 표(`syd_price_lists`)를 건드리지 않습니다. 새 표에 brand 칸을 둔 별도 구조입니다. SYD 쪽 제안가 · 비율 · 제품 SYD List 동기화 로직이 영향받지 않게 하려는 것입니다.
- BAW · GROB 가격은 **제품 마스터 칸에 쓰지 않습니다**. 비교와 앱은 최신 리스트에서 바로 읽습니다.
- 한 CTR에 같은 브랜드 코드가 여럿이면 **가장 높은 값**을 씁니다(SYD와 같음).
- 서버는 크로스레퍼런스 경쟁사 5개(BAW · GROB · VAZLO · KYB · MOOG)를 받습니다. 화면에는 BAW · GROB만 보입니다. 나중에 화면 버튼만 추가하면 다른 브랜드도 쓸 수 있습니다.
- 올리기는 SYD처럼 PIN 없이(수정 권한) 합니다. 삭제는 PIN이 필요합니다.

## ⑦ 오픈이슈

- **앱 사용 권한**: `/comp/compare`는 지금 「가격 마스터 열람」 권한이 필요합니다. 영업사원이 앱에서 쓰려면 다음 중 하나가 필요합니다.
  - 그 사람들에게 가격 마스터 열람 권한을 주거나,
  - 앱 전용 권한 키를 따로 만듭니다. 앱을 만들 때 결정합니다.
- **제품 찾기 BAW 가격 비교**: 기존 제품 찾기 화면은 예전 교차참조 업로드의 `product_xref_codes.list_price`를 씁니다. 이번 리스트와는 연결하지 않았습니다. 필요하면 별건으로 이번 리스트를 보게 바꿀 수 있습니다.
- 크로스레퍼런스 마스터에서 SYD가 없는 행(약 2,856)의 BAW · GROB 코드는 CTR과 이어지지 않아 「CTR 연결 없음」으로 나옵니다.
- BAW · GROB 원본 파일의 실제 열 이름은 LISTA GENERAL(`CODIGO BAW` · `PRECIO`) 기준으로 맞췄습니다. GROB 원본 열 이름이 다르면 알려 주시거나, 양식에 옮겨 붙여 올려 주세요.

## ⑧ 다음액션

1. ② 순서로 배포 → `npm run migrate`(0394) → ③ 시험.
2. 최신 BAW · GROB 가격표를 올립니다(옛 리스트가 있으면 옛것부터).
3. 가격 비교 앱 개발: 「Comparar precios」 화면이 `/api/price-master/comp/compare`를 부르게 연결하고, 앱 사용자 권한(⑦)을 결정합니다.
