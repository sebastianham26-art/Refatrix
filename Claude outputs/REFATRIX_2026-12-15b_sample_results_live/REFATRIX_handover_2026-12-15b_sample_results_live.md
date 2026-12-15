# REFATRIX 인수인계 · 2026-12-15b · 샘플 판정 결과 — API(0389) + 화면 3개 · 라이브 기준 재작성 (+ 창고 샘플 404 복구 포함)

**마이그레이션 0389** (`npm run migrate` 필요) · nav 캐시 `20261215a`(모든 화면) · 플랫폼(Netlify) 파일 없음
**산출물**: `refatrix_sample_results_v3_live.zip` (GitHub repo 하나 — 백엔드 + 화면 전부)
**베이스**: 라이브 main `49966d1` (「고」 2026-12-15 14:31) — 12-14의 BAW 코드 칸 · 12-15 거래 구분 · 급여 CFDI(nómina)가 모두 들어 있는 상태 위에 다시 얹었다

> **12-14b(`refatrix_sample_results_api_v1.zip`) · 12-14c(`refatrix_sample_results_v2.zip`)는 버린다.** 둘 다 12-14 오전(`f9c2277`) 기준이라 지금 올리면 BAW 칸 · 급여 CFDI 워커 · 거래 구분 라우트가 지워진다.
> 12-15 핫픽스(`refatrix_hotfix_20261215_sample_routes.zip`, 창고 샘플 404)의 `server.js` 4줄도 이 zip에 들어 있다. 핫픽스를 먼저 올렸든 안 올렸든 이 zip을 덮으면 된다.

### 라이브 기준으로 다시 하면서 달라진 점(12-14c 대비)
- 마이그레이션 번호 **0385 → 0389**. 라이브에 이미 `0385_products_baw.sql`이 있어서 바꿨다. 내용은 같다.
- `pfCatalogCreate.js`: BAW 칸(`baw` 받기 · `syncBaw` · `has_baw`)을 그대로 두고 샘플 진행 규칙만 더했다.
- `pfCatalogRoutes.js`: API 버전 `2026-12-14`(BAW) → **`2026-12-15`**. health의 `items.baw`(0385 BAW 적용 후) 규칙을 그대로 두고 `sample-results` · `migrations.pf_catalog_create` · `migrations.sample_results`를 더했다.
- `server.js`: 라이브 + **6줄만 추가**(샘플 판정 2줄 + 12-15 핫픽스 창고 샘플 4줄), 삭제 0
- 제품 화면 build `ps-1214baw` → **`ps-1215sr`**(BAW 칸 그대로 + 샘플 판정 칸)
- nav 캐시 `20261210a` → **`20261215a`**
- 재발 방지 시험 `server_sample_track_guard.test.mjs` 포함(옛 server.js로 덮이면 실패)

## ① 설명
플랫폼 요청서 [REFATRIX-SAMPLE-RESULT](2026-12-14)의 ERP 쪽 구현이다. 백엔드(12-14b)에 목업 승인(12-14)을 받은 화면 3개를 더했다.

### 화면 (목업 그대로)
- **① 제품·마케팅 › 「샘플 판정 결과」** (`refatrix-sampleresult.html` · 새 메뉴 · build `20261214sr`)
  - 판정 5종 개수 카드(누르면 그 판정만 보고, 다시 누르면 해제) · 판정 · 기간(판정일, 멕시코 날짜) · 판정자 필터 · SYD/OE/CTR 검색(기호 무시 · Enter) · 초기화
  - 표: 판정일 · 샘플 · 차종/품목 · 판정 배지(✓ 초록 · ⇄ 파랑 · ✚ 보라 · ✗ 빨강 · ⏸ 노랑) · CTR 코드(→ 제품 화면 찾기 탭) · 신규 사양(new만) · 사유/메모 · 판정자 · ERP 반영
  - CTR 코드가 ERP에 없으면 「(ERP 없음)」을 함께 표시한다
  - 줄을 누르면 아래에 판정 이력이 펼쳐진다(지금 값 + 바뀐 순서)
  - ⤓ 엑셀: 지금 필터 결과 그대로 18칸(배지는 글자로). XLSX가 막힌 PC에서는 CSV로 받는다
  - 주소 `#id=…` 로 그 샘플을 펼쳐 연다(제품 상세 · 개발요청 배지에서 이동). `#q=` · `#result=` 도 받는다
  - 권한: 개발요청과 같다(devrequest · quote · sales · products · marketing 중 하나 + 디렉터) · 스페인어 메뉴 이름 「Resultados de muestras」
- **② 제품 상세(제품 화면 줄 펼침) 「🧪 샘플 판정」** (`refatrix-products.html` · build `ps-1214sr`)
  - 장착 위치 · OE 아래에 칸이 생긴다
  - 샘플에서 신규 생성된 제품이면 「✚ 샘플 1505033에서 신규 생성 · CTR Kim · 2026-12-14」(OE 샘플이면 「OE …」)
  - 이 CTR로 판정된 샘플 목록이 나온다. 샘플을 누르면 ①에서 그 샘플이 열린다. 판정이 없으면 「샘플 판정 없음」 한 줄
  - 0389 전 · 권한 없음이면 칸 자체를 숨긴다
- **③ 개발요청 목록 배지** (`refatrix-devrequest.html` · build `20261214sr`)
  - 경쟁사코드 칸 옆에 최신 판정 배지가 붙는다(예: 「✚ 신규 CQ7001」 · 「⇄ 대체 CT0420」 · 「✗ 매칭 없음」 · 「⏸ 보류」)
  - 입력 코드로 먼저 찾고, 없으면 검토 SYD로 찾는다(「SYD 2003114 ⇄ 대체 CT0420」 한 줄). 대문자 · 영숫자만 비교하므로 하이픈 · 공백은 무시한다. 한 칸에 코드가 여러 개면 4자 이상 조각마다 본다
  - 배지를 누르면 ①에서 그 샘플이 열린다. 0389 전이면 배지 없이 그대로 보인다

### 1. `POST /api/pf-catalog/items` — 이미 라이브(11/11 · 0326). 이번에 샘플 진행용으로 보강했다
- **「지금 404」의 원인은 ERP가 아니다.** 라이브 코드(`f9c2277`)에 이 경로가 있고, `GET /api/pf-catalog/health`의 routes에도 `items.create`가 나온다(12/14 확인). ERP가 이 경로로 줄 수 있는 답은 다음뿐이다.
  - 401: 토큰 없음 · 만료
  - 501: 0326 migrate 전
  - 201 · 409 · 400(422)
- 플랫폼이 실제로 404를 받았다면 두 가지를 확인해야 한다.
  - 호출 주소: `https://refatrix-production.up.railway.app`이어야 한다. `erp.refatrix.com` 같은 화면 주소로 보내면 API가 없어 404가 날 수 있다.
  - 경로 철자
- 이번 배포부터 health의 `migrations`에 `pf_catalog_create` · `sample_results`가 나온다. false이면 그 API는 501이다.
- `source: "refatrix-sample-track"`일 때 바뀌는 것(다른 출처는 기존 동작 그대로)
  - code · name · category가 비면 **422** `{ "error": "code · name · category 필수", "code": "category_required" … }`. 다른 출처는 기존 400이다.
  - 카테고리는 대문자 영어 이름을 받는다: CONTROL ARM → 컨트롤암(ctl), BALL JOINT · TIE ROD END · INNER TIE ROD · STABILIZER LINK · BUSHING · STRUT MOUNT · SHOCK ABSORBER · IDLER ARM 모두 확인했다. 모르는 값이면 막지 않고 warnings에 넣는다(기존 규칙).
  - 장착위치: `Front Lower LH` → `Delantera Inferior Izquierda`. 읽을 수 없는 표기이면 **막지 않고** 위치를 비운다. 원문은 생성 기록 `payload.pos_in`에 남기고 warnings `pos_unknown`을 준다. 다른 출처는 기존대로 400 `bad_pos`다.
  - 생성 기록(`pf_catalog_creates`)에 `sample`(어느 샘플) · `created_by_name`(by)을 남긴다(0389 칸). note · source는 기존대로 남는다.
  - ERP 상태: **「개발 중 (샘플 신규)」** — 판매 비활성 + 공장상태 개발(development). 비활성 사유 = `개발 중 (샘플 신규) — REFATRIX Platform 샘플 진행 신규 생성`. 가격 · 재고 · 원가는 비워 둔다(0).
  - 201 응답: `{ ok, status: "개발 중 (샘플 신규)", item: { …기존 칸, erp_status: "개발 중 (샘플 신규)", active: false }, warnings }`. `item.status`는 카탈로그 점검 상태(ok)라서 기존 의미를 그대로 둔다.
- 모든 출처 공통: **409**에 `item: { id, code, name, deleted, active }`을 추가했다. 기존 `existing`도 그대로 있다.
- 제품 검색 · 제품 찾기(`/api/products?q=` — 코드 · OE · SYD)와 경쟁사 코드 화면(`/api/finder/search` — CTR · SYD)에 바로 나온다. OE 색인(`product_oe_codes`) · SYD 연결(`product_syd_codes`)은 생성 트랜잭션 안에서 채운다(기존).
- SYD가 다른 CTR에 연결돼 있어도 막지 않는다. warnings `syd_linked_elsewhere`로 알려 준다(기존).

### 2. `POST /api/pf-catalog/sample-results` — 신규
- 인증: pf-catalog 로그인 토큰(items · confirm과 같음). 0389 전에는 **501** → 플랫폼 「ERP 대기」.
- 처음 온 ref → **201**. 같은 ref
  - 내용이 같으면 **200** `changed:false`. 이력은 남기지 않는다(대기 일괄 재전송에 안전). JSON 키 순서가 달라도 같은 내용으로 본다.
  - 내용이 바뀌었으면 **200** `changed:true`. 이전 행 전체를 `pf_sample_result_hist`에 남기고 최신 값으로 덮어쓴다. `revisions`가 늘어난다.
- `ref` · `result`가 없거나 result가 5종(match · alt · new · nomatch · hold)이 아니면 **422** `{ "error": "ref · result 필수" }`. 한글 이름(매칭 확정 등)으로 와도 받는다.
- 응답 `item`: `{ id, ref, sample:{kind,code,label,rows}, result, result_label, ctr, product_id(그 CTR의 ERP 제품 · 없으면 null), note, spec, effect, by, at, received_by, revisions, history }`
- 가격 · 재고 · 제품은 건드리지 않는다. 기록과 화면 표시만 한다.

### 3. ERP 화면용 읽기 API
| 경로 | 내용 |
|---|---|
| `GET /api/sample-results?result=&from=&to=&by=&q=` | 목록 · 판정별 개수 · 판정자 목록. q = SYD · OE · CTR(기호 무시) · 메모 · 차종 |
| `GET /api/sample-results/:id/history` | 지금 값 + 바뀌기 전 값들(최근 순) |
| `GET /api/sample-results/product/:id` | 제품 상세 「샘플 판정」 — 이 CTR로 판정된 샘플 + 샘플 신규 생성 출처(샘플 · 입력자 · 날짜) |
| `GET /api/sample-results/badges` | 개발요청 배지 — 샘플 코드(대문자 · 영숫자만) → 최신 판정 |

권한은 개발요청과 같다: devrequest · quote · sales · products · marketing 중 하나 + 디렉터. 0389 전에는 목록 503, 배지 · 제품 상세는 빈 값을 돌려준다(화면이 깨지지 않게).

## ② 배포단계
1. zip을 repo 루트에 풀어 덮어쓰기 → GitHub Desktop **Fetch/Pull → Commit → Push**
   - `Claude outputs` 폴더는 커밋하지 않는다(체크 해제)
2. Railway **Success** 확인
3. Railway 콘솔 `npm run migrate` → `apply 0389_pf_sample_results.sql`
4. 화면: **Ctrl+Shift+R** → 제품·마케팅 메뉴에 「샘플 판정 결과」가 보이는지 확인. 개발요청 탭 제목 `20261214sr` · 제품 탭 제목 `ps-1215sr` · 창고 「📦 샘플 진행」 목록이 다시 나온다(핫픽스분)
5. 확인: `https://refatrix-production.up.railway.app/api/pf-catalog/health` → `version: "2026-12-15"` · `migrations.pf_catalog_create: true` · `migrations.sample_results: true` · `products_baw: true`(BAW 그대로)
6. 플랫폼 [⟳ ERP 대기 다시 보내기]

## ③ 테스트방법 (운영)
1. 플랫폼에서 시험 샘플 1건을 「신규 코드」로 판정하고, 시험 코드 `ZZ9001`로 [✓ 입력 완료 · ERP 전송]
2. ERP 제품 화면에서 `ZZ9001` 검색 → 비활성 · 사유 「개발 중 (샘플 신규) …」 · OE 54500-1E000 · SYD 1505033 검색에도 나온다
3. 같은 코드로 다시 → 플랫폼 「이미 있음」
4. 제품·마케팅 › 샘플 판정 결과 → 그 샘플이 ✚ 보라 배지 · 신규 사양 · 「ERP 신규 제품 생성 완료」로 보인다. 줄을 누르면 이력이 펼쳐진다
5. 제품 화면 → ZZ9001 줄 펼침 → 「🧪 샘플 판정」에 「샘플 …에서 신규 생성 · 이름 · 날짜」
6. 플랫폼에서 같은 샘플을 다른 판정으로 바꾼다 → ① 목록이 바뀌고 이력이 1건 생긴다
7. 그 샘플 코드로 개발요청이 있으면 개발요청 목록에 배지가 붙는다
8. 시험 후 ERP 제품 화면에서 ZZ9001 삭제. 시험 ref는 아래 SQL로 지운다
```sql
DELETE FROM pf_sample_result_hist WHERE ref = 'trk:<시험 샘플 코드>';
DELETE FROM pf_sample_result      WHERE ref = 'trk:<시험 샘플 코드>';
```

## ④ 변경파일
| 파일 | repo 경로 | 구분 |
|---|---|---|
| 0389_pf_sample_results.sql | `refatrix-api/migrations/0389_pf_sample_results.sql` | **신규**: `pf_sample_result` · `pf_sample_result_hist` · `pf_catalog_creates.sample/created_by_name` |
| pfSampleResults.js | `refatrix-api/src/pfSampleResults.js` | **신규**: 검사 · 덮어쓰기 · 이력 · 목록 · 제품 · 배지 |
| sampleResultRoutes.js | `refatrix-api/src/routes/sampleResultRoutes.js` | **신규**: ERP 읽기 API 4개 |
| pfCatalogCreate.js | `refatrix-api/src/pfCatalogCreate.js` | 샘플 진행 규칙 · 409 item · 생성 기록 sample/by |
| pfCatalogRoutes.js | `refatrix-api/src/routes/pfCatalogRoutes.js` | sample-results 받기 · items 422 · 201 status · health |
| server.js | `refatrix-api/src/server.js` | 라이브 + 6줄(샘플 판정 2 · 창고 샘플 복구 4) · 삭제 0 |
| server_sample_track_guard.test.mjs | `refatrix-api/test/server_sample_track_guard.test.mjs` | **신규**: 창고 샘플 라우트 재발 방지 |
| baw_column_1214.test.mjs | `refatrix-api/test/baw_column_1214.test.mjs` | health 버전 값만(2026-12-15) |
| pf_sample_results.test.mjs | `refatrix-api/test/pf_sample_results.test.mjs` | **신규** 시험 |
| pf_v3_1204.test.mjs | `refatrix-api/test/pf_v3_1204.test.mjs` | health 버전 값만 |
| refatrix-sampleresult.html | `refatrix-sampleresult.html` (repo 루트) | **신규** 화면 ① |
| refatrix-products.html | `refatrix-products.html` (repo 루트) | 🧪 샘플 판정 칸 · build ps-1215sr (BAW 칸 그대로) |
| refatrix-devrequest.html | `refatrix-devrequest.html` (repo 루트) | 판정 배지 · build 20261214sr |
| refatrix-nav.js | `refatrix-nav.js` (repo 루트) | 메뉴 「샘플 판정 결과」 · 권한 · 스페인어 이름 |
| 그 밖의 화면 66개 | repo 루트 `*.html` | **nav 캐시 `?v=20261210a` → `20261215a` 한 줄만**(규칙: nav.js가 바뀌면 전 화면 동시 갱신) |
| product_positions_ctr.test.mjs · xref_master_front.test.mjs | `refatrix-api/test/` | 화면 build 토큰 값만 |

zip에는 repo 경로 그대로 들어 있다(루트 HTML 69개 = 신규 1 + 수정 68).

## ⑤ 검증결과
### 12-15 라이브(`49966d1`) 기준 재검증
- 실 PostgreSQL 16(0001~0389 · 라이브의 0383 거래구분 · 0385 BAW · 0386~0388 급여 포함) + 라이브 전체 코드
  - `pf_sample_results` 2/2 · `sample_track` 2/2 · `server_sample_track_guard` 2/2
  - BAW · 카탈로그 회귀: `baw_column_1214` 2/2 · `pf_catalog_create` 2/2 · `pf_api_1202` 2/2 · `pf_v3_1204` 2/2 · `pf_catalog` 6/6 · `pf_catalog_pos` 3/3 · `pf_catalog_perf` 2/2 · `pf_catalog_inventory` 1/1 · `pf_catalog_erp_front` 7/7
- **실제 Chromium 화면 27/27**(① 목록 · 이력 · 필터 · 검색 · 엑셀 · 링크 / ② 제품 상세 · ps-1215sr / ③ 개발요청 배지) · pageerror 0
- 변경 화면을 읽는 기존 시험 32개 파일: 이번 zip 285 통과 · 34 실패 / 라이브 원본 285 통과 · 34 실패 — **실패 목록이 완전히 같다(새 실패 0)**
- zip 안의 HTML 69개 = 신규 1 + 수정 2(개발요청 · 제품) + nav 한 줄만 바뀐 66. 줄바꿈 LF 그대로

### 12-14 기준 검증(참고)
- `node --check` 5개 · pglast 33문 + 0389 파싱 · 0389 두 번 실행(멱등)
- **실 PostgreSQL 16 (0001~0389) + Fastify** — `pf_sample_results` 2/2. 요청서 6번 결과:
  - 1) `201 {"id":2,"code":"ZZ9001","status":"개발 중 (샘플 신규)","warnings":[]}`
    - 비활성 · development · 위치 Delantera Inferior Izquierda · 재질 · 가격/재고 0 · SYD 2개 · 생성 기록 ctl/sample/CTR Kim
    - 제품 검색 ZZ9001 · OE 54500-1E000 · SYD 1505033 · 경쟁사 코드 화면 SYD · 플랫폼 목록에 나온다
  - 2) `409 {"error":"CODE_EXISTS","item":{"id":2,"code":"ZZ9001","name":"CONTROL ARM FRONT LOWER LH","deleted":false,"active":false}}`. category 빈 값 → 422, 다른 출처 name 빈 값 → 400(기존), 둘 다 아무것도 만들지 않는다
  - 3) `201 {"ref":"trk:1505033","result":"new","ctr":"ZZ9001","product_id":2}`
    - 목록에 나온다. 제품 상세: 판정 1건 + 출처 `{"source":"refatrix-sample-track","sample":{"kind":"syd","code":"1505033","label":"1505033"},"by":"CTR Kim"}`
    - 같은 내용 재전송 → 200 changed:false · 이력 0. 키 순서만 다른 사양도 같은 내용으로 본다
  - 4) 같은 ref match · CB0999 → `200 {"result":"match","ctr":"CB0999"}` · 이력 `[{"result":"new","ctr":"ZZ9001"}]` · revisions 2. ZZ9001 제품 상세 판정 0건, 신규 생성 출처는 그대로 남는다
  - 5) `201 {"ref":"trk:ZZT-OE1","result":"nomatch","ctr":"","note":"수요 적음 — 개발 안 함"}` → `?result=nomatch` 필터에 나온다(화면 빨간 배지는 화면 작업 때 확인)
  - 보강: 필터(기간 · 판정자) · 검색(OE 샘플 · CTR · 기호 무시) · 배지 index(1505033 → match · ZZT48820X → nomatch) · 422 2종 · ERP 토큰으로 쓰기 401 · 창고 403 · 로그인 없음 401 · 0389 전 501/503/배지 ready:false
  - 6) 시험 후 ZZ9001 · 시험 ref 삭제(시험 마무리에서 자동)
- **화면 — 실제 Chromium + 실 ERP 서버 + 실 PG(시드: 신규 생성 제품 1 · 판정 3건(그중 1건은 보류→신규로 바뀜) · 개발요청 3건)** 27/27:
  - ① 3샘플 · 배지 3종 · 신규 사양 · ERP 반영 · 「이력 1」 · 매칭 없음 배지 빨강(rgb 192,83,59)
  - ① 줄 → 이력(⏸ 보류 → ✚ 신규) · 개수 카드 필터 · 검색 CTR · 검색 OE(하이픈 무시) · 초기화 · 엑셀 다운로드(파일명 `샘플판정결과_날짜`) · CTR 링크 · `#id=` 열기 · nav 메뉴에 「샘플 판정 결과」
  - ② 제품 ZZ9001 펼침 → 「✚ 샘플 E2E1505033에서 신규 생성 · CTR Kim · 2026-12-14」 + 판정 목록
  - ③ 입력 코드 배지(✗ 매칭 없음, 코드 하이픈 무시) · 검토 SYD 배지(⇄ 대체 CT0420) · 판정 없는 줄은 배지 없음 · 배지 링크
  - 세 화면 pageerror 0. 이 작업 환경은 cdnjs가 막혀 엑셀은 CSV 대체 경로로 확인했다. 사무실 브라우저에서는 다른 화면 20개와 같은 cdnjs XLSX가 쓰인다
- 화면을 읽는 기존 시험 29개 파일: 지금 284 통과 · 30 실패 / 원본 `f9c2277` 281 통과 · 33 실패. **실패 이름이 모두 원본에도 있다(새 실패 0)**. 원본에만 있는 3건은 날짜에 따라 갈리는 재무 시험이다
- 회귀: pf_api_1202 2/2 · pf_catalog 6/6 · **pf_catalog_create 2/2(기존 출처 동작 그대로)** · pf_catalog_erp_front 7/7 · pf_catalog_inventory 1/1 · pf_catalog_perf 2/2 · pf_catalog_pos 3/3 · pf_v3_1204 2/2
  - `pf_catalog_front` 0/2 · `pf_vehicles` C는 이 작업 전 원본(`f9c2277`)에서도 같은 실패다. 시험이 `templates/` 파일을 읽는데 작업 사본에 없어서 그렇고, 이번 변경과는 무관하다

## ⑥ 결정사항
- 샘플 진행 신규 제품의 ERP 상태 이름 = **「개발 중 (샘플 신규)」**(판매 비활성 + 공장상태 개발)
- 카테고리 저장 칸 = 생성 기록 `pf_catalog_creates.category`(코드: ctl 등) + 원문. `products`에는 품목 칸이 없다(11/11 결정 그대로)
- 장착위치 저장 칸 = `products.mount_pos`(기존 장착위치 칸 · 표기 정규화). 읽을 수 없으면 비우고 원문을 생성 기록에 남긴다
- 판정 결과는 ERP에서 보기 전용이다(바꾸는 곳은 플랫폼뿐)
- 같은 내용 재전송은 이력을 남기지 않는다(대기 일괄 재전송 때 이력이 쌓이지 않게)

## ⑦ 오픈이슈
- 플랫폼이 받은 404 — ERP 라이브에는 경로가 있다. 플랫폼 호출 주소 · 실제 응답을 확인해야 한다(회신에 적음)

## ⑧ 다음액션
- 배포 → migrate → health 확인 → 플랫폼 대기 재전송 → 아래 회신을 플랫폼 대화에 붙여넣기
- 운영 판정이 쌓이면 개발요청 배지가 맞게 붙는지 한 번 확인한다(입력 코드 표기가 플랫폼 샘플 코드와 다르면 안 붙는다)

---

```
[REFATRIX-SAMPLE-RESULT-ANSWER]
items.create: 구현 · 라이브 배포 상태(2026-11-11, 0326). ERP 라이브 코드에 POST /api/pf-catalog/items 가 있고 health routes 에 items.create 가 나옴
              → 플랫폼이 받은 404 는 ERP 경로 없음이 아님. 호출 주소가 https://refatrix-production.up.railway.app 인지 확인 부탁
                (erp.refatrix.com 같은 화면 주소로 보내면 404 가능). ERP 응답은 401(토큰) · 501(migrate 전) · 201 · 409 · 422/400 뿐.
              이번 보강(0389 배포 후): source refatrix-sample-track 이면 code·name·category 필수 422 · 409 에 item · 201 에 status
              초기 상태 = 「개발 중 (샘플 신규)」 — 판매 비활성 + 공장상태 개발(development) · 가격·재고 0(비움)
              pos → products.mount_pos(장착위치 칸 · "Front Lower LH" → "Delantera Inferior Izquierda"; 읽을 수 없으면 비우고 원문은 생성 기록 + warnings pos_unknown)
              category → 생성 기록 pf_catalog_creates.category(CONTROL ARM → ctl · 원문 보존) · sample · by · note · source 도 생성 기록에
              oe·scode·app·material → 기존 칸 그대로(' // ' 규칙) + OE 색인 · SYD 연결 · 적용차종 동시 갱신 → 제품 검색 · 제품 찾기(OE·SYD)에 바로
sample-results: 구현 완료 · 배포는 이번 zip(0389). 처음 201 · 같은 ref 200
                내용이 같으면 changed:false(이력 없음 · 재전송 안전), 바뀌면 이전 행 전체를 pf_sample_result_hist 에 남기고 덮어씀(revisions+1)
                ref·result 없음 / 5종 밖 → 422 "ref · result 필수" · 0389 전 501
screens: 구현 완료 — ① 제품·마케팅 › 「샘플 판정 결과」(refatrix-sampleresult.html · 판정 배지 5색 · 필터 판정/기간/판정자 · 검색 SYD·OE·CTR · 엑셀 · 줄 누르면 판정 이력 · CTR → 제품)
         ② 제품 상세 「🧪 샘플 판정」(이 CTR 판정 목록 + 「샘플 1505033에서 신규 생성 · CTR Kim · 2026-12-14」)
         ③ 개발요청 목록 경쟁사코드 옆 배지(입력 코드 → 없으면 검토 SYD · 예 "✚ 신규 CQ7001", "✗ 매칭 없음") · 배지 → ①
migration: 0389_pf_sample_results.sql — pf_sample_result(요청서 제안 + sample_norm · result_label · revisions) · pf_sample_result_hist ·
           pf_catalog_creates.sample(JSONB) · created_by_name 추가
patch: 신규 src/pfSampleResults.js · src/routes/sampleResultRoutes.js · migrations/0389 · refatrix-sampleresult.html
       수정 src/pfCatalogCreate.js · src/routes/pfCatalogRoutes.js(sample-results 라우트 · items 422/status · health migrations.pf_catalog_create·sample_results · version 2026-12-14)
            src/server.js(2줄) · refatrix-products.html · refatrix-devrequest.html · refatrix-nav.js(메뉴) · 전 화면 nav 캐시 20261214a
test: (실 PostgreSQL 16 + ERP 서버)
  1) 201 {"code":"ZZ9001","status":"개발 중 (샘플 신규)","warnings":[]} — 제품 검색 ZZ9001 · OE 54500-1E000 · SYD 1505033 에서 나옴
  2) 409 {"error":"CODE_EXISTS","item":{"code":"ZZ9001","deleted":false,"active":false}}
  3) 201 {"ref":"trk:1505033","result":"new","ctr":"ZZ9001","product_id":2} — 「샘플 판정 결과」 목록 · 제품 상세 「샘플 판정」(신규 생성 출처 포함)에 보임
  4) 200 {"result":"match","ctr":"CB0999"} · 이력 [{"result":"new","ctr":"ZZ9001"}] 1건
  5) 201 {"ref":"trk:ZZT-OE1","result":"nomatch","ctr":"","note":"수요 적음 — 개발 안 함"} — 목록에 빨간 ✗ 매칭 없음 배지(브라우저 확인)
  시험 후 ZZ9001 · 시험 ref 삭제
[/REFATRIX-SAMPLE-RESULT-ANSWER]
```
