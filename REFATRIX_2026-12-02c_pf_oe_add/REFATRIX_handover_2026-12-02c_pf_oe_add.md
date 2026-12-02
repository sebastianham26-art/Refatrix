# REFATRIX handover 2026-12-02c · 플랫폼 요청 API 점검 · 차종 등록(0346) + 12/02 추가분 + 샘플 계획표 OE 추가 전용 API · 제품 `ps-1202pg` · 견적 `qt-1202pf`

> **12-02b 와 11/27j 패키지를 대체합니다(누적본).** 12-02b 전체 + 「샘플 계획표 OE 추가는 확인완료로 기록하지 않음」(디렉터 결정 2026-12-02).
> 기준: 레포 코드 `5e64988`(그 뒤 커밋 `2f626ab` 는 12-02b 패키지 폴더만 추가 — 코드 변경 없음).
> `REFATRIX_2026-12-02b_…` · `REFATRIX_2026-11-27j_…` 폴더는 쓰지 마세요.

## ① 설명

### Geely EX2 가 ERP 에 안 생긴 원인
- **11/27j 패키지가 레포에 한 번도 들어가지 않았습니다.** 레포(= origin/main = Railway 배포본)에 `0346_pf_vehicles.sql` · `src/pfVehicles.js` 가 없고, `pfCatalogRoutes.js` 에 `/api/pf-catalog/vehicles` 라우트가 없습니다.
- 그래서 운영 서버는 `POST /api/pf-catalog/vehicles` 에 Fastify 기본 **404**(`Route POST:/api/pf-catalog/vehicles not found`)를 돌려주고, 플랫폼은 규칙대로 「ERP 대기」로 두고 30분마다 다시 보내는 중입니다.
- CORS 는 원인이 아닙니다(모든 출처 허용 · Authorization/Content-Type 허용 · preflight 204).
- 이 패키지를 배포하고 migrate 하면 플랫폼이 다음 재전송 때 Geely EX2 를 자동으로 등록합니다.

### 이번 패키지
1. **11/27j 그대로**: `pf_vehicles` 표(0346) · `POST/GET /api/pf-catalog/vehicles` · 제품찾기(차종) 메이커/모델/연식 목록에 신규 차종(🆕) · 차량 도면 「연결된 제품 없음」 안내 · 저장 시 적용차종 알림.
2. **12/02 · 이미 있는 차종 갱신**(`mergeVehicle`) — 응답 `updated:{oe, fields}`
   - oe_ref: 같은 cat + pos(대소문자·공백 무시)는 새 값으로, 새 자리는 추가. 빈 배열이면 그대로.
   - sales_ytd · segment · origin: 새 값이 있으면 갱신.
   - year_from · year_to: **비어 있을 때만** 채움(이미 있는 값은 덮어쓰지 않음, 거꾸로 되는 값은 안 채움).
   - 동시에 두 건이 와도 둘 다 반영(읽은 판 확인 후 다시).
   - 갱신 이력: 감사 로그 `pf_vehicle update`(사용자 · 바뀐 칸) + 플랫폼 활동 로그.
3. **GET vehicles** — q 가 비면 시장 데이터(`source=refatrix-market` · 빈 source) 차종 전부, 기본 최대 1000.
4. **제품 목록 경쟁사 코드** — `GET /api/pf-catalog/items` 각 줄에 `baw · grob · vazlo · kyb · moog · yoko`(' // ' 구분, 없으면 빈 문자열) + `refs:{BAW, GROB, VAZLO, KYB, MOOG, YOKO}`(있는 것만).
   출처 = 견적 엑셀 경쟁사 열과 같은 함수 `competitorCodesFor()` — ⓐ 크로스레퍼런스 마스터(CTR 의 SYD 또는 CTR 칸으로 이어진 행) ⓑ 제품 교차참조(`product_xref_codes`). VASLO 는 ERP 에서 **VAZLO** 로 통일. `?fields=code,scode,oe,baw,grob,vazlo` 로 줄일 수 있음(id · code · rev 는 늘 포함).
5. **confirm** — OE 수정은 원래 허용돼 있었음(확인만). rev/loaded 충돌 409 에 `message`(사람이 읽을 문장) · `current`(지금 값) 추가. `error` 코드(stale_review · stale · conflict)는 카탈로그 점검 화면이 쓰므로 그대로.
6. **`GET /api/pf-catalog/health`**(인증 없음) — `{ ok, version:'2026-12-02', migrations:{pf_catalog, pf_vehicles, xref_master}, routes:[…] }`.
7. **샘플 계획표 OE 추가 — 확인완료 아님(12-02c)**
   - 새 주소 `POST /api/pf-catalog/items/:id/oe-add` `{ oe: '54500-1G999' | ['…'], note, source }` → 그 CTR 제품 OE 칸 **끝에 새 번호만** 덧붙임(이미 있는 번호는 하이픈·공백 무시하고 건너뜀). 응답 `200 { ok, code, added:[…], already:[…], item }` · OE 없음 422 · 없는 제품 404.
   - **카탈로그 점검 기록(pf_catalog_review · pf_catalog_confirms)은 전혀 건드리지 않음** → 미검토는 미검토 그대로. 확인자 · 확인 횟수 · 확인 이력 안 생김.
   - 서버가 지금 값에 붙이므로 rev 검사 없음 · 동시에 와도 둘 다 남음.
   - OE 색인 즉시 갱신(제품 검색 · 제품찾기) · CRM 전송 · 개발요청 자동 매칭 점검(확인완료와 같은 후속 처리).
   - 제품 이력: 출처 「샘플 계획표 OE 추가(Platform)」 · 메모(note) · 사용자(플랫폼 이름) · OE 이전 → 새.
   - **과도기 안전장치**: 플랫폼 v12 는 아직 confirm 으로 보냄 → confirm 에 `mode:'oe_add'` 또는 note 가 「샘플 계획표 · 견적 OE 추가」로 시작하면 **확인완료로 처리하지 않고 oe-add 와 똑같이** OE 만 추가(응답은 confirm 모양 + `mode:'oe_add'`, `added`, `already`). 배포만 하면 플랫폼 수정 전에도 바로 적용됨.
8. 기존 버그 수정: pf-catalog 로그인 감사 기록이 `result:'ok'` 라 DB 제약(success/denied)에 걸려 저장된 적이 없었음 → `success`.

## ② 배포단계
1. GitHub Desktop **Fetch/Pull** (기준 `5e64988`). 그 사이 아래 백엔드 3개 파일(pfCatalogRoutes · productRoutes · vehicleMapRoutes) 또는 프론트 3개가 바뀌었으면 덮어쓰지 말고 알려 주세요.
2. `REFATRIX_2026-12-02c_pf_oe_add_BACKEND.zip` → 레포 루트에 풀어 덮어쓰기 → 푸시 → Railway **Success**.
3. Railway 콘솔 `npm run migrate` → `apply 0346_pf_vehicles.sql` 확인.
4. `..._FRONTEND.zip` 3개 파일 → 푸시 → `Ctrl+Shift+R` → 탭 제목 제품 **`ps-1202pg`** · 견적 **`qt-1202pf`**.
5. 브라우저로 `https://refatrix-production.up.railway.app/api/pf-catalog/health` → `"version":"2026-12-02b"` · `"pf_vehicles": true` · routes 에 `oe-add`.
6. (11-27h 뒤 아직이면) 제품 › 제품 마스터 업로드 탭 「분해 데이터 전체 재동기화」 1회.
7. 플랫폼 📈 시장 데이터 열기 → 「ERP 대기」 차종 자동 재전송(또는 [🚗 신규 차종 → ERP]).

## ③ 테스트방법
- health 주소(위 5번).
- 플랫폼 📈 시장 데이터 → Geely EX2 [OE 입력] → 상태 줄 「🚗 ERP 등록 #id」 또는 「ERP에 있음」.
- ERP 제품 › 🚗 차종으로 제품찾기 → Geely 🆕 → 2025 → EX2 🆕 → 「연결된 제품 없음」.
- 📋 샘플 계획표 BAW · GROB · VASLO 배지 마우스오버 → 「출처: ERP …」.
- 📋 샘플 계획표 [⇪ERP] 로 견적 OE 추가 → ERP 제품 OE 칸 끝에 번호 · 제품 › 변경 이력 출처 「샘플 계획표 OE 추가(Platform)」 + 메모 · **플랫폼 카탈로그 점검에서 그 품목 상태가 「확인완료」로 바뀌지 않는지**(미검토면 미검토 그대로).
- DB 확인: `SELECT id, brand, model, year_from, year_to, sales_ytd, jsonb_array_length(oe_ref), created_by FROM pf_vehicles ORDER BY id DESC LIMIT 20;`
- curl 은 회신 test 항목.

## ④ 변경파일

| 레포 경로 | 구분 | 내용 |
|---|---|---|
| `refatrix-api/migrations/0346_pf_vehicles.sql` | 신규 | pf_vehicles 표(11/27j 그대로) |
| `refatrix-api/src/pfVehicles.js` | 신규 | 11/27j + `mergeVehicle()` 갱신 규칙 · 갱신 저장(판 확인) · GET q 없음 = 시장 데이터 전부(1000) |
| `refatrix-api/src/pfCatalog.js` | 수정 | `addOe()` · `oeTokens()` — OE 번호만 추가(확인완료 기록 없음) |
| `refatrix-api/src/productHistory.js` | 수정 | 이력 라벨: 출처 `sample_plan` 「샘플 계획표 OE 추가(Platform)」 · `_note` 「메모」 |
| `refatrix-api/src/routes/pfCatalogRoutes.js` | 수정 | **`POST /items/:id/oe-add`** · confirm 과도기 안전장치(샘플 계획표 note → OE 추가만) · vehicles POST/GET · existed `updated` · items 경쟁사 코드 + `fields=` · confirm 409 `message/current` · `GET /api/pf-catalog/health` · 로그인 감사 result 수정 · confirm `app_warnings` |
| `refatrix-api/src/routes/productRoutes.js` | 수정 | 11/27j — app-makers/models/years 에 pf_vehicles 합침 · PATCH `app_warnings` |
| `refatrix-api/src/routes/vehicleMapRoutes.js` | 수정 | 11/27j — 응답 `pf_vehicle` |
| `refatrix-api/src/productImport.js` | 수정 | 11/27j — `appWarnings()` 추가만 |
| `refatrix-api/test/pf_vehicles.test.mjs` | 신규 | 11/27j 시험(캐시 토큰만 20261202pf) |
| `refatrix-api/test/pf_api_1202.test.mjs` | 신규 | 프로토콜 8번 ①~⑥ + health · 갱신 규칙 · OE 추가(확인완료 아님 · 과도기 confirm · 동시 · 재확인) |
| `refatrix-api/test/` 화면 시험 8개 | 수정 | 빌드 토큰 qt-1202pf · ps-1202pf 만 |
| `refatrix-vehiclemap.js` (루트) | 수정 | 11/27j 🆕 · 연결된 제품 없음 · version 20261202pf |
| `refatrix-products.html` (루트) | 수정 | 11/27j 저장 뒤 메이커 새로 · 적용차종 경고 · `?v=20261202pf` · 변경 이력 출처 `sample_plan` · 메모 표시 · ps-1202pg |
| `refatrix-quote.html` (루트) | 수정 | `?v=20261202pf` · qt-1202pf |

## ⑤ 검증결과
- `node --check` 전 파일 통과. pglast: 정적 SQL 10건 통과(동적 조립 2건은 실 PostgreSQL 에서 실행 확인).
- 실 PostgreSQL 16 에 0001~0362 전체 마이그레이션(0346 포함) 적용 성공.
- `pf_api_1202.test.mjs` 2/2(OE 추가: 미검토 그대로 · 확인 기록 0건 · 카탈로그 점검 행 안 생김 · 중복 번호 건너뜀 · 같은 번호 재전송 무변화 · 422/404 · 동시 2건 둘 다 · 과도기 confirm → mode oe_add · 일반 confirm 은 예전대로 확인완료) · `pf_vehicles.test.mjs` 3/3(화면 jsdom 포함 — 오늘 프론트 위에서도 통과).
- 회귀: 관련 시험 27개 파일을 변경 전(5e64988)과 변경 후에 똑같이 돌림 — **새로 실패한 것 없음**.
  양쪽 다 실패(이번과 무관 · 환경/기존): product_ref_new_front 2 · product_sort_all 3 · quote_avail_partial_front 1(견적 목록 토큰 · requestAnimationFrame) · quote_devreq_on_save 1 · quote_kit_filter_front · quote_kit_lines_front(xlsx-js-style 모듈 없음) · xref_master_front 2.
  pf_catalog_front 는 한 번 흔들렸고 3회 연속 통과(11/27 인수인계와 같은 흔들리는 시험).
- 운영 서버 직접 호출은 이 작업 환경에서 막혀 있어 못 함 — 원인 판단은 레포(=배포본) 코드 기준.

## ⑥ 결정사항(제가 정한 것 — 바꾸려면 말씀하세요)
- 「ERP 에서 사람이 고친 연식」: ERP 에 신규 차종 편집 화면이 없으므로 **값이 이미 있으면 덮어쓰지 않음**으로 처리(첫 등록값도 보호). ERP 가 다듬은 연식은 GET 의 `app_year_from/app_year_to`(제품 적용차종 기준)로 따로 보냄.
- OE 줄 「바뀜」 수 = OE 번호(하이픈·공백 무시) 또는 단가가 달라진 줄 + 새 줄. 견적서 출처(src)만 바뀐 것은 세지 않음(값은 새 것으로 저장).
- 경쟁사 칸 이름은 `vazlo`(ERP 이름). `yoko` 는 ERP 브랜드 `YOKOMITSU`.
- 409 의 `error` 는 기존 코드 유지 + `message` 추가(프로토콜 예시의 문장은 message 에).
- 샘플 계획표 OE 추가 = 카탈로그 점검 「확인」이 아님(디렉터 결정). 확인완료는 SYD 카탈로그 [확인완료] 같은 사람이 검토한 경우만.
- 새 마이그레이션 없음(0346 만). 갱신 이력은 감사 로그 + updated_at.

## ⑦ 오픈이슈
- 이미 **확인완료였던** 품목에 OE 를 덧붙이면, 기존 규칙(확인 뒤 ERP 값이 바뀌면 재확인)대로 카탈로그 점검에서 「재확인」으로 보입니다. 확인 기록 · 횟수는 그대로. 확인완료 상태를 그대로 두길 원하면 말씀해 주세요.
- 플랫폼은 새 주소 `oe-add` 로 바꾸는 것을 권장(과도기 안전장치는 note 글자에 기대므로).
- 메이커 줄임말(VW ↔ VOLKSWAGEN)은 합치지 않음(11/27j 그대로).
- 제품 목록 200개 × 6번 동시 호출에 경쟁사 조회가 붙어 조금 느려질 수 있음 → 느리면 플랫폼에서 `fields=` 사용.

## ⑧ 다음액션
1. 배포 → migrate → health 확인 → 플랫폼 📈 시장 데이터 열어 Geely EX2 자동 등록 확인.
   (12-02b 폴더는 `_OLD_DO_NOT_USE` 로 이름을 바꿔 두었습니다.)
2. ERP 제품찾기 Geely → 2025 → EX2 확인 → CTR 제품 적용차종 연결.
3. 아래 회신을 플랫폼 프로젝트에 붙여넣기.

---

## ⑨ 회신 (플랫폼 프로젝트에 붙여넣기)

```
[REFATRIX-API-ANSWER]
checklist: 원인 = 11/27 차종 패키지(0346)가 ERP 레포에 반영되지 않았음. ① Railway 최신 배포(레포 HEAD 5e64988)에 0346 커밋 없음 → 아니오. ② pf_vehicles 표 없음(마이그레이션 파일 자체가 레포에 없었음). ③ POST/GET /api/pf-catalog/vehicles 라우트 미등록 → 운영 서버는 Fastify 기본 404 "Route POST:/api/pf-catalog/vehicles not found" → 플랫폼 「ERP 대기」 · 30분 재전송(정상 동작). ④ CORS 정상: origin 반사(모든 출처 · netlify 포함) · methods GET/POST/PUT/PATCH/DELETE/OPTIONS · headers Content-Type/Authorization/x-device-key · preflight 204. ⑤ pf_cat JWT(1시간) guard 정상 — 토큰 없음/ERP 토큰 401. ⑥ Railway 로그는 이 작업 환경에서 볼 수 없음 — 예상 기록은 POST /api/pf-catalog/vehicles 404. 이번 패키지(REFATRIX_2026-12-02c_pf_oe_add) 배포 + npm run migrate 후 플랫폼 재전송 때 Geely EX2 자동 등록.
vehicles_post: 구현(11/27j 반영) + 12/02 existed 갱신 규칙 반영. 같은 차종 = 같은 ref 또는 이름 키(대소문자·공백·하이픈·점·악센트 무시). 새로 201 {vehicle, existed:false, matches}. 있음 200 {vehicle, existed:true, matches, updated:{oe:n, fields:[…]}} — oe_ref 같은 cat+pos 교체 · 새 줄 추가 · 빈 배열 그대로 / sales_ytd·segment·origin 새 값 있으면 갱신 / year_from·year_to 비어 있을 때만 채움(있는 값 덮어쓰지 않음). 동시 요청도 둘 다 반영. 등록 즉시 ERP 제품찾기 메이커·연식·모델 목록에 🆕(연결 제품 없어도). matches = products OE 색인(하이픈·공백 무시) 같은 ERP 제품 [{code, oe}]. created_by = pf-catalog 로그인 이름 · source 저장 · 갱신은 감사 로그(사용자·바뀐 칸). 422 {"error":"brand/model 필수"} · 0346 전 501 {"error":"migration_required"}.
vehicles_get: 확인. {items:[{id, brand, model, year_from, year_to, segment, origin, kind, source, ref, sales_ytd, created_by, created_at, products, app_year_from, app_year_to}]}. q 비면 source=refatrix-market(및 빈 source) 전부 · 기본 최대 1000(limit 최대 2000).
items_fields: 각 줄에 id, code, name, scode, app, oe, material, rev 있음 + 경쟁사: baw, grob, vazlo, kyb, moog, yoko (문자열 · 여러 개 ' // ' · 없으면 '') 와 refs {BAW, GROB, VAZLO, KYB, MOOG, YOKO}(있는 것만). ERP 이름은 VASLO 가 아니라 VAZLO. 출처 = 크로스레퍼런스 마스터(CTR 의 SYD/CTR 로 이어진 행) + 제품 교차참조. fields= 지원(id·code·rev 는 늘 포함) 예: fields=code,scode,oe,baw,grob,vazlo. total 그대로.
oe_add: 신규 POST /api/pf-catalog/items/:id/oe-add {oe:'54500-1G999'|['…'], note, source:'refatrix-sample-plan'} → 200 {ok, code, added:[새로 붙인 번호], already:[이미 있던 번호], item}. OE 칸 끝에 새 번호만 ' // ' 로 덧붙임(하이픈·공백 무시 중복 제외) · 카탈로그 점검 확인완료로 기록하지 않음(상태 · 확인자 · 확인 횟수 · 확인 이력 그대로 — 미검토면 미검토) · rev 불필요(서버가 지금 값에 붙임, 동시 요청 안전) · OE 색인 즉시 · 제품 이력 출처 「샘플 계획표 OE 추가(Platform)」 + note + 사용자. 422 OE 없음 · 404. 📋 샘플 계획표 [⇪ERP] 는 confirm 대신 이 주소로 바꿔 주세요(새 번호만 보내면 됨, fields/loaded/rev 불필요). 과도기: ERP 는 confirm 에 mode:'oe_add' 또는 note 가 「샘플 계획표 · 견적 OE 추가」로 시작하면 같은 처리(확인완료 아님)를 하고 confirm 모양 응답 + mode:'oe_add' · added · already 를 돌려줌 — 지금 v12 그대로도 안전. 이미 확인완료였던 품목은 OE 가 바뀌었으므로 기존 규칙대로 「재확인」으로 보임.
confirm_oe: oe 변경 원래 허용(확인). rev(또는 loaded) 다르면 409 {error:'stale_review'|'stale'|'conflict', message:'다른 사람이 먼저 고쳤습니다 — …', current:{…지금 값, rev}, item} — error 는 기존 코드 유지, 사람이 읽을 문장은 message. 409 면 아무것도 안 바뀜. 이력: pf_catalog_confirms(note · 사용자 · applied {oe:{from,to}}) + 제품 이력 product_change_log(source platform). 200 {ok, code, applied, item:{…, rev(새 값)}}. OE 색인(product_oe_codes) 즉시 갱신 → 제품 검색 · 제품찾기 바로 반영. 샘플 계획표 OE 추가는 위 oe_add 로(확인완료 아님).
health: 구현. GET /api/pf-catalog/health (인증 없음) → {"ok":true,"version":"2026-12-02b","migrations":{"pf_catalog":true,"pf_vehicles":true,"xref_master":true},"routes":["login","items","confirm","oe-add","vehicles","health"]}
cors: 허용 origin 모두(요청 Origin 반사 · https://refatrix-platform.netlify.app 포함, credentials true) · preflight OPTIONS 204 · allow-methods 에 POST · allow-headers 에 Authorization, Content-Type. 변경 없음.
patch: 패키지 REFATRIX_2026-12-02c_pf_oe_add(12-02b 대체 · 누적) — BACKEND.zip(migrations/0346_pf_vehicles.sql 신규 · src/pfVehicles.js 신규 · src/pfCatalog.js(addOe) · src/productHistory.js · src/routes/pfCatalogRoutes.js · src/routes/productRoutes.js · src/routes/vehicleMapRoutes.js · src/productImport.js · test/pf_vehicles.test.mjs · test/pf_api_1202.test.mjs · 빌드토큰 시험 8개) + FRONTEND.zip(refatrix-vehiclemap.js · refatrix-products.html · refatrix-quote.html) + existing-files.diff.
migration: 0346_pf_vehicles.sql 1개(IF NOT EXISTS · 재실행 안전). 그 밖 none.
deploy_note: Fetch/Pull → BACKEND 푸시 → Railway Success → npm run migrate(apply 0346) → FRONTEND 푸시 → Ctrl+Shift+R(제품 ps-1202pg · 견적 qt-1202pf) → /api/pf-catalog/health 에서 version 2026-12-02b · pf_vehicles:true · routes 에 oe-add. 새 npm 패키지 · 환경변수 없음. 가격·재고·제품 데이터 변경 없음(confirm fields 제외).
test: 실 PostgreSQL 16 + 실제 서버(app.inject) — ① 201 existed:false created_by=test ② 같은 차종(소문자·'ex-2') + OE 1줄 추가 → 200 existed:true updated.oe=1 · fields [sales_ytd, segment, origin, year_to] · year_from 2025 유지 · 같은 내용 재전송 updated {oe:0, fields:[]} · 동시 2건 OE 둘 다 남음 ③ 422 {"error":"brand/model 필수"} ④ OPTIONS 204 · allow-origin netlify · POST · authorization ⑤ items: oe '54500-1E000' · baw 'BW1234' · grob 'GR-55 // GR-56' · vazlo 'V778' · moog 'K500' · yoko 'YK-1' · kyb '' · refs · fields= 로 줄이기 ⑥ confirm oe '54500-1E000 // 54500-1G999' → 200 · rev 바뀜 · OE 색인 2개 · 이력 note·사용자·from→to · 가격/재고 불변 / 같은 rev 재전송 → 409 stale_review + message + current, 값 불변. health 200 pf_vehicles:true. oe-add: 미검토 품목에 ['545001E000','54500-1G999'] → added ['54500-1G999'] · already ['545001E000'] · 상태 pending 그대로 · 확인 기록 0 · 이력 source sample_plan + note / 과도기 confirm(note 샘플 계획표) → mode oe_add · 상태 pending / 일반 confirm 은 확인완료(ok). 회귀 27개 시험 파일 새 실패 없음. 운영 서버 curl 은 배포 후 디렉터가 프로토콜 8번 명령으로 확인.
[/REFATRIX-API-ANSWER]
```
