```
[REFATRIX-API-ANSWER v3]
cause_404: 지금은 vehicles 가 404 가 아님. 2026-12-04 03:50 UTC 운영 서버 직접 확인 — GET /api/pf-catalog/health = {version:"2026-12-02b", migrations:{pf_catalog:true, pf_vehicles:true, xref_master:true}}, 인증 없이 POST·GET /api/pf-catalog/vehicles → 401 {"error":"unauthorized"}(라우트 있음). 404 는 새로 요청된 GET /api/pf-catalog/vehicles/oe 하나뿐(Fastify 기본 "Route GET:… not found").
  → 플랫폼이 본 404 는 12-02 배포(0346 migrate 포함) 전의 것으로 판단(원인 = 배포 전). 라우트 등록 · prefix · migrate 문제는 아님.
  → 플랫폼이 지금도 vehicles 에서 404 를 받으면 요청 주소(기본 주소 · 경로 끝 "/")를 확인해 주세요. 대기 중인 요청은 이번 배포 후 재전송하면 됩니다.
  주의: 12-02b 서버는 mode 를 모르고 ERP 제품찾기 모델과도 비교하지 않았으므로, 이미 들어간 K3 요청이 있었다면 "KIA K3 Sedán" 이라는 별도 차종으로 저장됐을 수 있음 → 이번 버전은 다음 전송 때 그 줄을 ERP 모델 K3 로 옮김(updated.fields 에 "erp_key"). K3 를 한 번 다시 보내 주세요.
cors: @fastify/cors origin:true(요청 Origin 그대로 반사 — https://refatrix-platform.netlify.app · http://localhost:* 포함) · credentials · methods GET,POST,PUT,PATCH,DELETE,OPTIONS · headers Content-Type,Authorization,x-device-key. 새 라우트(vehicles/oe)도 같은 플러그인 — OPTIONS preflight 204 + Access-Control-Allow-Origin: https://refatrix-platform.netlify.app (시험 ①).
vehicles_post: POST /api/pf-catalog/vehicles
  - 같은 차종 찾기: ① 같은 ref → ② 받은 차종(pf_vehicles) 이름 → ③ ERP 제품찾기 제조사·모델 목록 전체(제품 적용차종 product_applications). 비교는 1-4 규칙: 대문자 · 악센트 · 공백 · 하이픈 · 점 무시, 모델 앞 브랜드 반복 제거("KIA K3 Sedán" → "K3 Sedán"), 차체 단어(SEDAN · HATCHBACK · HB · SW · WAGON · PICKUP · PICK UP · VAN · CAB) 뺀 값까지. 우선순위 = 정확히 같은 모델 > 원문 같음 > 차체 단어 뺀 값 같음(같으면 제품 많은 모델).
  - ③ 에서 찾으면 그 ERP 모델 이름 · 키로 저장 → existed:true(200). K3 는 ERP 제품찾기 KIA → "K3" 에 붙음(match:{how:"erp", erp:{model:"K3", how:"core"}}). ref 는 그 차종에 ref 가 비어 있을 때 저장.
  - 못 찾으면 새로 만들고 201 existed:false. existing:true 였으면 warn "기존 차종을 찾지 못해 새로 만듦".
  - mode:"append" = 덧붙이기, 없으면 "replace"(11-28 규칙 그대로 — 하위 호환).
  - 정보 갱신: sales_ytd · segment · origin 새 값이면 바꿈 · year_from/year_to 는 비어 있을 때만 채움(이미 있는 값은 덮어쓰지 않음).
  - 응답: { vehicle:{id,brand,model,year_from,year_to,segment,origin,kind,source,ref,sales_ytd,created_by,created_at,oe_ref}, existed, updated:{oe,dup,fields}, lines:[{cat,pos,oe,status,products}], matches:[{code,oe}], warn, match:{how:'ref'|'name'|'erp'|'new', erp} }
  - 422 { error:"brand/model 필수" } · 0346 전 501 { error:"pf_vehicles 테이블 없음 — npm run migrate", code:"migration_required" }
  - 멱등: 같은 본문 두 번 → 두 번째 updated.oe=0 · dup=줄 수(시험 ④). 동시 2건이어도 차종 1건(ON CONFLICT + 읽은 판 확인).
  - 이력: audit_log(pf_vehicle · create/update · 누가 pf 로그인 이름 · mode · how · oe/dup/fields) + 플랫폼 비트코라. OE 줄마다 by(로그인 이름) · at(UTC) 저장.
vehicle_oe: 별도 표(pf_vehicle_oe) 대신 기존 pf_vehicles.oe_ref(JSONB 배열)에 저장 — 마이그레이션 없음(제안서 2-5 "ERP 구조에 맞게" 적용).
  - 줄 = {cat, pos, oe, price, src, ctr, by, at}. append 같은 줄 키 = (차종, cat, pos, OE 정규화 — " // " 여러 개면 정렬). dup 이면 price · src · ctr · 날짜(at)만 최신으로. 같은 cat+pos 에 다른 OE 는 새 줄(기존 줄 안 지움). 빈 배열이면 변경 없음. 한 차종 최대 2,000줄.
  - linked/unlinked 는 저장하지 않고 읽을 때마다 판정: OE(정규화)가 ERP 제품 OE 색인(product_oe_codes)에 있으면 linked + 그 제품 코드 / ctr 로 온 CTR 제품이 있으면 linked / 둘 다 아니면 unlinked.
    → confirm · oe-add · ERP 제품 수정 · 엑셀 업로드 어느 쪽으로든 제품 OE 에 번호가 들어가면 그 순간부터 linked(별도 전환 작업 없음).
erp_screen:
  - 제품찾기(차종): 받은 차종이 제조사 → 모델 → 연식 목록에 바로 보임(연결 제품 없어도 🆕). ERP 에 있던 차종은 같은 키라서 한 줄로 합쳐짐(K3 중복 없음).
  - 차량 도면(제품 · 견적 화면 공용): 미연결 OE 를 「견적 OE (미연결)」로 표시 — OE · 품목 · 위치 · 견적 단가(MXN · IVA 별도) · 날짜 · 보낸 사람 · 출처. 연결된 OE 는 해당 제품 옆에 「OE 일치」(ctr 힌트 포함).
  - 제품 검색: OE 번호(4자 이상)로 찾으면 위에 「🚗 견적 OE — 플랫폼 차종 견적서」 상자 — 예: 56540AW000 → "KIA K3 · INNER TIE ROD Front · 56540AW000 · 미연결 · 견적 $735.72 · 2026-12-04". 연결된 줄은 "연결 CE0352C".
  - [CTR 연결] 버튼: 이번에는 넣지 않음(오픈 이슈). 대신 제품 OE 칸에 그 번호를 넣으면(ERP 제품 수정 또는 플랫폼 [⇪ ERP 제품 OE]) 자동으로 linked.
vehicles_get: GET /api/pf-catalog/vehicles?q= → { items:[{ id, brand, model, year_from, year_to, segment, origin, kind, source, ref, sales_ytd, created_by, created_at, products, app_year_from, app_year_to, oe_lines, oe_unlinked }] } · q 비면 source=refatrix-market(또는 빈 값) + ref 있는 차종 전부(최대 1000 · limit 최대 2000).
vehicles_oe_list: GET /api/pf-catalog/vehicles/oe?linked=false|true|all&q=&limit= (기본 linked=false · limit 500, 최대 2000) → { items:[{ id:"<차종id>-<줄순번>", vehicle_id, brand, model, cat, pos, oe, price, src, ctr, status, products, by, at }], total }. q = OE(하이픈 무시 · 부분) · 브랜드 · 모델 · 품목 · 위치. OE 칸에 숫자가 없는 메모 줄은 제외. id 는 숫자가 아니라 문자열입니다.
confirm_oe: 변경 없음(이미 동작). oe 변경 허용 · rev 다르면 409 { error:"stale_review", message:"다른 사람이 먼저 고쳤습니다 — …", current:{…}, item:{…} } · 이력 pf_catalog_confirms(note · 사용자 · 이전→새) + product_change_log · OE 색인 product_oe_codes 같은 트랜잭션에서 즉시 → 제품 검색 · 제품찾기 바로 반영. unlinked→linked 는 위 판정 방식이라 자동(시험 ⑩).
items_fields: 필수 id · code · name · scode · app · oe · material · rev 있음. 경쟁사 = 평평한 칸 baw · grob · vazlo · kyb · moog · yoko(값 여러 개면 " // ", 없으면 "") + refs { BAW, GROB, VAZLO, KYB, MOOG, YOKO }(값 있는 것만). 실제 이름은 VASLO 가 아니라 "vazlo"(ERP 마스터 표기 VAZLO). ?fields=code,scode,oe,baw,grob,vazlo 지원(id · code · rev 는 늘 포함).
items_create: POST /api/pf-catalog/items 구현 · 배포됨(11-11 · 0326). 201 { ok, item, warnings } · 같은 코드 409 CODE_EXISTS · 입력 오류 400(422 아님 — 플랫폼은 "그 밖 = 실패"로 error 표시) · 0326 전 501.
other_get: perf OK · purchases OK · stock OK · dev-requests OK · history 없음(GET /api/pf-catalog/history 라우트 없음 — 대신 GET /api/pf-catalog/items/:id 가 ERP 변경 이력 + 확인 이력 포함). 필요하면 다음 차수에 ?codes=A,B 로 만들겠습니다.
health: 구현(인증 없음) → { "ok":true, "version":"2026-12-04", "migrations":{ "pf_catalog":true, "pf_vehicles":true, "pf_vehicle_oe":true, "xref_master":true }, "routes":["login","items","items.create","confirm","oe-add","vehicles","vehicles.get","vehicles.post","vehicles.oe","health"] } (pf_vehicle_oe = pf_vehicles.oe_ref 라 pf_vehicles 와 같은 값)
patch: refatrix-api/src/pfVehicles.js · refatrix-api/src/routes/pfCatalogRoutes.js · refatrix-api/src/routes/vehicleMapRoutes.js · refatrix-api/src/routes/productRoutes.js · refatrix-vehiclemap.js · refatrix-products.html · refatrix-quote.html · 시험 refatrix-api/test/pf_v3_1204.test.mjs(신규) + 기존 시험 11개 기대값 갱신(diff 첨부)
migration: none
deploy_note: ① GitHub push(백엔드 + 화면 같은 레포) → ② Railway "Success" 확인 → ③ npm run migrate 불필요(새 마이그레이션 없음) → ④ /api/pf-catalog/health 의 version 이 "2026-12-04" 인지 확인 → ⑤ ERP 화면 Ctrl+Shift+R(탭 제목 ps-1204pv · qt-1204pv) → ⑥ 플랫폼에서 KIA K3 [OE 입력] 다시 보내기.
test: (로컬 PostgreSQL 16 + 실제 서버 inject · test/pf_v3_1204.test.mjs · 운영 시험은 배포 후 11번 curl 로)
  ① OPTIONS vehicles/oe(Origin netlify) → 204 · ACAO = netlify 주소
  ② 신규 Geely EX2 → 201 · existed:false · updated {oe:1,dup:0} · lines[4017020200 unlinked]
  ③ KIA K3 Sedán · existing · append → 200 · existed:true · vehicle.model "K3"(ERP 제품찾기 모델) · match erp/core · updated {oe:2,dup:0} · 56540AW000 · 54500BCAA0 = unlinked
  ④ ③ 다시 → 200 · updated.oe 0 · dup 2 · 같은 vehicle.id · 줄 수 2 그대로
  ⑤ INNER TIE ROD Front 에 다른 OE 56540-AW111 → 기존 56540AW000 줄 유지 + 새 줄 · OE 일치 제품 linked · ctr 힌트 줄 linked · matches 2
  ⑥ brand 없음 → 422 {"error":"brand/model 필수"} · existing:true 인데 없는 차종 → 201 + warn "기존 차종을 찾지 못해 새로 만듦"
  ⑦ GET vehicles?q=…K3 → 1건 · products 1 · app_year 2019~2024 · oe_lines 4 · oe_unlinked 2 · q 비어도 ref 있는 K3 포함
  ⑧ GET vehicles/oe?linked=false&q=56540AW000 → total 1(K3 · INNER TIE ROD Front · 735.72 · unlinked · by "Sebastian H") · linked=all 브랜드 → 4 · linked=true → 2 · 인증 없으면 401
  ⑨ GET items?q=…&fields=… → 경쟁사 칸 baw · grob · vazlo · moog · yoko + refs(pf_api_1202 시험 그대로 통과)
  ⑩ confirm 으로 OE 끝에 56540AW000 추가 → 200 · rev 바뀜 / 옛 rev → 409 "다른 사람이 먼저 고쳤습니다" / vehicles/oe?linked=false&q=56540AW000 → 0 · linked=true → products [그 CTR]
  ⑪ health → 200 · version 2026-12-04 · pf_vehicles · pf_vehicle_oe true · routes 에 vehicles.get/post/oe
  + 예전 플랫폼 이름 줄("… Accent Sedán") → 다음 전송 때 ERP 모델 "Accent" 로 옮김(fields erp_key) · 제품찾기 모델 목록 K3 한 줄 · 차량 도면 견적 OE(미연결) = 54500BCAA0 · 단가 · 날짜 · 제품 검색 q=54500BCAA0 → pf_oe 1줄
  회귀: pf_vehicles · pf_api_1202 · pf_catalog · product_oe · vehicle_map_e2e · vehicle_map_front · pf_catalog_front · product_positions_ctr · quote_vehicle_pick_front · product_dims_front · xref_cols_front · quote_devreq_front 통과
[/REFATRIX-API-ANSWER v3]
```
