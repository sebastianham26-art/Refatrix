# REFATRIX 인수인계 · 2026-12-14b · 샘플 판정 결과 API · 샘플 진행 신규 CTR (0385) — 백엔드

**마이그레이션 0385** (`npm run migrate` 필요) · ERP 화면 무변경(화면 3개는 목업 승인 대기) · 플랫폼(Netlify) 파일 없음
**산출물**: `refatrix_sample_results_api_v1.zip` (GitHub repo — 마이그레이션 1 · 백엔드 5 · 시험 2)
**베이스**: 라이브 main `f9c2277` (2026-12-14)

## ① 설명
플랫폼 요청서 [REFATRIX-SAMPLE-RESULT](2026-12-14)의 ERP 쪽 구현이다. 이번에는 백엔드만 보낸다. 이것만 배포해도 플랫폼의 「ERP 대기」 건이 [⟳ ERP 대기 다시 보내기]로 들어온다. 화면 3개는 목업(`refatrix-sample-result-mockup.html`)을 승인받은 뒤 만든다.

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
  - 생성 기록(`pf_catalog_creates`)에 `sample`(어느 샘플) · `created_by_name`(by)을 남긴다(0385 칸). note · source는 기존대로 남는다.
  - ERP 상태: **「개발 중 (샘플 신규)」** — 판매 비활성 + 공장상태 개발(development). 비활성 사유 = `개발 중 (샘플 신규) — REFATRIX Platform 샘플 진행 신규 생성`. 가격 · 재고 · 원가는 비워 둔다(0).
  - 201 응답: `{ ok, status: "개발 중 (샘플 신규)", item: { …기존 칸, erp_status: "개발 중 (샘플 신규)", active: false }, warnings }`. `item.status`는 카탈로그 점검 상태(ok)라서 기존 의미를 그대로 둔다.
- 모든 출처 공통: **409**에 `item: { id, code, name, deleted, active }`을 추가했다. 기존 `existing`도 그대로 있다.
- 제품 검색 · 제품 찾기(`/api/products?q=` — 코드 · OE · SYD)와 경쟁사 코드 화면(`/api/finder/search` — CTR · SYD)에 바로 나온다. OE 색인(`product_oe_codes`) · SYD 연결(`product_syd_codes`)은 생성 트랜잭션 안에서 채운다(기존).
- SYD가 다른 CTR에 연결돼 있어도 막지 않는다. warnings `syd_linked_elsewhere`로 알려 준다(기존).

### 2. `POST /api/pf-catalog/sample-results` — 신규
- 인증: pf-catalog 로그인 토큰(items · confirm과 같음). 0385 전에는 **501** → 플랫폼 「ERP 대기」.
- 처음 온 ref → **201**. 같은 ref
  - 내용이 같으면 **200** `changed:false`. 이력은 남기지 않는다(대기 일괄 재전송에 안전). JSON 키 순서가 달라도 같은 내용으로 본다.
  - 내용이 바뀌었으면 **200** `changed:true`. 이전 행 전체를 `pf_sample_result_hist`에 남기고 최신 값으로 덮어쓴다. `revisions`가 늘어난다.
- `ref` · `result`가 없거나 result가 5종(match · alt · new · nomatch · hold)이 아니면 **422** `{ "error": "ref · result 필수" }`. 한글 이름(매칭 확정 등)으로 와도 받는다.
- 응답 `item`: `{ id, ref, sample:{kind,code,label,rows}, result, result_label, ctr, product_id(그 CTR의 ERP 제품 · 없으면 null), note, spec, effect, by, at, received_by, revisions, history }`
- 가격 · 재고 · 제품은 건드리지 않는다. 기록과 화면 표시만 한다.

### 3. ERP 화면용 읽기 API (화면은 목업 승인 뒤)
| 경로 | 내용 |
|---|---|
| `GET /api/sample-results?result=&from=&to=&by=&q=` | 목록 · 판정별 개수 · 판정자 목록. q = SYD · OE · CTR(기호 무시) · 메모 · 차종 |
| `GET /api/sample-results/:id/history` | 지금 값 + 바뀌기 전 값들(최근 순) |
| `GET /api/sample-results/product/:id` | 제품 상세 「샘플 판정」 — 이 CTR로 판정된 샘플 + 샘플 신규 생성 출처(샘플 · 입력자 · 날짜) |
| `GET /api/sample-results/badges` | 개발요청 배지 — 샘플 코드(대문자 · 영숫자만) → 최신 판정 |

권한은 개발요청과 같다: devrequest · quote · sales · products · marketing 중 하나 + 디렉터. 0385 전에는 목록 503, 배지 · 제품 상세는 빈 값을 돌려준다(화면이 깨지지 않게).

## ② 배포단계
1. zip을 repo 루트에 풀어 덮어쓰기 → GitHub Desktop **Fetch/Pull → Commit → Push**
   - `Claude outputs` 폴더는 커밋하지 않는다(체크 해제)
2. Railway **Success** 확인
3. Railway 콘솔 `npm run migrate` → `apply 0385_pf_sample_results.sql`
4. 확인: `https://refatrix-production.up.railway.app/api/pf-catalog/health` → `version: "2026-12-14"` · `migrations.pf_catalog_create: true` · `migrations.sample_results: true`
5. 플랫폼 [⟳ ERP 대기 다시 보내기]

## ③ 테스트방법 (운영)
1. 플랫폼에서 시험 샘플 1건을 「신규 코드」로 판정하고, 시험 코드 `ZZ9001`로 [✓ 입력 완료 · ERP 전송]
2. ERP 제품 화면에서 `ZZ9001` 검색 → 비활성 · 사유 「개발 중 (샘플 신규) …」 · OE 54500-1E000 · SYD 1505033 검색에도 나온다
3. 같은 코드로 다시 → 플랫폼 「이미 있음」
4. 판정 결과는 아직 화면이 없다. `GET /api/sample-results`(디렉터 로그인 상태에서 브라우저 주소창)로 들어온 것을 확인한다
5. 시험 후 ERP 제품 화면에서 ZZ9001 삭제. 시험 ref는 아래 SQL로 지운다
```sql
DELETE FROM pf_sample_result_hist WHERE ref = 'trk:<시험 샘플 코드>';
DELETE FROM pf_sample_result      WHERE ref = 'trk:<시험 샘플 코드>';
```

## ④ 변경파일
| 파일 | repo 경로 | 구분 |
|---|---|---|
| 0385_pf_sample_results.sql | `refatrix-api/migrations/0385_pf_sample_results.sql` | **신규**: `pf_sample_result` · `pf_sample_result_hist` · `pf_catalog_creates.sample/created_by_name` |
| pfSampleResults.js | `refatrix-api/src/pfSampleResults.js` | **신규**: 검사 · 덮어쓰기 · 이력 · 목록 · 제품 · 배지 |
| sampleResultRoutes.js | `refatrix-api/src/routes/sampleResultRoutes.js` | **신규**: ERP 읽기 API 4개 |
| pfCatalogCreate.js | `refatrix-api/src/pfCatalogCreate.js` | 샘플 진행 규칙 · 409 item · 생성 기록 sample/by |
| pfCatalogRoutes.js | `refatrix-api/src/routes/pfCatalogRoutes.js` | sample-results 받기 · items 422 · 201 status · health |
| server.js | `refatrix-api/src/server.js` | import 1 · register 1 (2줄) |
| pf_sample_results.test.mjs | `refatrix-api/test/pf_sample_results.test.mjs` | **신규** 시험 |
| pf_v3_1204.test.mjs | `refatrix-api/test/pf_v3_1204.test.mjs` | health 버전 값만 |

## ⑤ 검증결과
- `node --check` 5개 · pglast 33문 + 0385 파싱 · 0385 두 번 실행(멱등)
- **실 PostgreSQL 16 (0001~0385) + Fastify** — `pf_sample_results` 2/2. 요청서 6번 결과:
  - 1) `201 {"id":2,"code":"ZZ9001","status":"개발 중 (샘플 신규)","warnings":[]}`
    - 비활성 · development · 위치 Delantera Inferior Izquierda · 재질 · 가격/재고 0 · SYD 2개 · 생성 기록 ctl/sample/CTR Kim
    - 제품 검색 ZZ9001 · OE 54500-1E000 · SYD 1505033 · 경쟁사 코드 화면 SYD · 플랫폼 목록에 나온다
  - 2) `409 {"error":"CODE_EXISTS","item":{"id":2,"code":"ZZ9001","name":"CONTROL ARM FRONT LOWER LH","deleted":false,"active":false}}`. category 빈 값 → 422, 다른 출처 name 빈 값 → 400(기존), 둘 다 아무것도 만들지 않는다
  - 3) `201 {"ref":"trk:1505033","result":"new","ctr":"ZZ9001","product_id":2}`
    - 목록에 나온다. 제품 상세: 판정 1건 + 출처 `{"source":"refatrix-sample-track","sample":{"kind":"syd","code":"1505033","label":"1505033"},"by":"CTR Kim"}`
    - 같은 내용 재전송 → 200 changed:false · 이력 0. 키 순서만 다른 사양도 같은 내용으로 본다
  - 4) 같은 ref match · CB0999 → `200 {"result":"match","ctr":"CB0999"}` · 이력 `[{"result":"new","ctr":"ZZ9001"}]` · revisions 2. ZZ9001 제품 상세 판정 0건, 신규 생성 출처는 그대로 남는다
  - 5) `201 {"ref":"trk:ZZT-OE1","result":"nomatch","ctr":"","note":"수요 적음 — 개발 안 함"}` → `?result=nomatch` 필터에 나온다(화면 빨간 배지는 화면 작업 때 확인)
  - 보강: 필터(기간 · 판정자) · 검색(OE 샘플 · CTR · 기호 무시) · 배지 index(1505033 → match · ZZT48820X → nomatch) · 422 2종 · ERP 토큰으로 쓰기 401 · 창고 403 · 로그인 없음 401 · 0385 전 501/503/배지 ready:false
  - 6) 시험 후 ZZ9001 · 시험 ref 삭제(시험 마무리에서 자동)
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
- 화면 3개(목록 · 제품 상세 · 개발요청 배지)는 목업 승인 대기

## ⑧ 다음액션
- 배포 → migrate → health 확인 → 플랫폼 대기 재전송
- 목업 승인 → 화면 3개 만들기(nav 「제품·마케팅 › 샘플 판정 결과」 · 제품 상세 칸 · 개발요청 배지 · 엑셀)

---

```
[REFATRIX-SAMPLE-RESULT-ANSWER]
items.create: 구현 · 라이브 배포 상태(2026-11-11, 0326). ERP 라이브 코드에 POST /api/pf-catalog/items 가 있고 health routes 에 items.create 가 나옴
              → 플랫폼이 받은 404 는 ERP 경로 없음이 아님. 호출 주소가 https://refatrix-production.up.railway.app 인지 확인 부탁
                (erp.refatrix.com 같은 화면 주소로 보내면 404 가능). ERP 응답은 401(토큰) · 501(migrate 전) · 201 · 409 · 422/400 뿐.
              이번 보강(0385 배포 후): source refatrix-sample-track 이면 code·name·category 필수 422 · 409 에 item · 201 에 status
              초기 상태 = 「개발 중 (샘플 신규)」 — 판매 비활성 + 공장상태 개발(development) · 가격·재고 0(비움)
              pos → products.mount_pos(장착위치 칸 · "Front Lower LH" → "Delantera Inferior Izquierda"; 읽을 수 없으면 비우고 원문은 생성 기록 + warnings pos_unknown)
              category → 생성 기록 pf_catalog_creates.category(CONTROL ARM → ctl · 원문 보존) · sample · by · note · source 도 생성 기록에
              oe·scode·app·material → 기존 칸 그대로(' // ' 규칙) + OE 색인 · SYD 연결 · 적용차종 동시 갱신 → 제품 검색 · 제품 찾기(OE·SYD)에 바로
sample-results: 구현 완료 · 배포는 이번 zip(0385). 처음 201 · 같은 ref 200
                내용이 같으면 changed:false(이력 없음 · 재전송 안전), 바뀌면 이전 행 전체를 pf_sample_result_hist 에 남기고 덮어씀(revisions+1)
                ref·result 없음 / 5종 밖 → 422 "ref · result 필수" · 0385 전 501
screens: 목업 승인 대기 — ① 제품·마케팅 › 「샘플 판정 결과」(판정 배지 5색 · 필터 판정/기간/판정자 · 검색 SYD·OE·CTR · 엑셀 · 줄 누르면 판정 이력)
         ② 제품 상세 「🧪 샘플 판정」(이 CTR 판정 목록 + 「샘플 1505033에서 신규 생성 · CTR Kim · 2026-12-14」)
         ③ 개발요청 목록 입력 코드·검토 SYD 옆 배지(예 "✚ 신규 CQ7001", "✗ 매칭 없음")
         화면용 API(목록 · 이력 · 제품별 · 배지)는 이번 배포에 포함
migration: 0385_pf_sample_results.sql — pf_sample_result(요청서 제안 + sample_norm · result_label · revisions) · pf_sample_result_hist ·
           pf_catalog_creates.sample(JSONB) · created_by_name 추가
patch: 신규 src/pfSampleResults.js · src/routes/sampleResultRoutes.js · migrations/0385 / 수정 src/pfCatalogCreate.js · src/routes/pfCatalogRoutes.js
       (sample-results 라우트 · items 422/status · health migrations.pf_catalog_create·sample_results · version 2026-12-14) · src/server.js(2줄)
test: (실 PostgreSQL 16 + ERP 서버)
  1) 201 {"code":"ZZ9001","status":"개발 중 (샘플 신규)","warnings":[]} — 제품 검색 ZZ9001 · OE 54500-1E000 · SYD 1505033 에서 나옴
  2) 409 {"error":"CODE_EXISTS","item":{"code":"ZZ9001","deleted":false,"active":false}}
  3) 201 {"ref":"trk:1505033","result":"new","ctr":"ZZ9001","product_id":2} — 목록 · 제품별(판정 1 + 신규 생성 출처) API 에 보임
  4) 200 {"result":"match","ctr":"CB0999"} · 이력 [{"result":"new","ctr":"ZZ9001"}] 1건
  5) 201 {"ref":"trk:ZZT-OE1","result":"nomatch","ctr":"","note":"수요 적음 — 개발 안 함"} — nomatch 필터에 나옴(빨간 배지는 화면 작업 후)
  시험 후 ZZ9001 · 시험 ref 삭제
[/REFATRIX-SAMPLE-RESULT-ANSWER]
```
