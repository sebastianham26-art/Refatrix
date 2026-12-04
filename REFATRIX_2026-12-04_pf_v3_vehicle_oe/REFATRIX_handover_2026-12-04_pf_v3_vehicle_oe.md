# REFATRIX 인수인계 — 2026-12-04 · 플랫폼 API v3 (기존 차종 견적 OE 덧붙이기 · 미연결 OE)

빌드 토큰: API `2026-12-04` (health version) · 제품 `ps-1204pv` · 견적 `qt-1204pv` · 도면 모듈 `refatrix-vehiclemap.js?v=20261204pv`

## ① 설명
플랫폼 「REFATRIX-API-PROTOCOL v3」(12/04 통합본)의 ERP 쪽 구현.

- **404 원인 확인**: 운영 서버를 직접 조회한 결과 `POST/GET /api/pf-catalog/vehicles`는 이미 배포되어 있음(인증 없이 401, health `2026-12-02b`, `pf_vehicles` 마이그레이션 완료). 404는 새로 요청된 `vehicles/oe`뿐. 플랫폼이 본 404는 12-02 배포 전 기록으로 판단.
- **mode:"append"**: 견적 OE를 지우지 않고 덧붙임. 같은 (cat, pos, OE)면 dup(단가·출처·날짜만 갱신).
- **기존 차종 찾기**: `KIA K3 Sedán` → 브랜드 반복·차체 단어를 빼고 **ERP 제품찾기 모델 목록(제품 적용차종)** 까지 비교 → ERP 모델 `K3`로 저장. 예전에 플랫폼 이름으로 따로 생긴 줄은 다음 전송 때 ERP 키로 옮김.
- **연결 상태(linked/unlinked)**: 저장하지 않고 읽을 때 판정(OE가 ERP 제품 OE 색인에 있거나 ctr 제품이 있으면 linked). 제품 OE에 번호가 들어가는 순간 자동으로 linked.
- **새 API**: `GET /api/pf-catalog/vehicles/oe?linked=false|true|all&q=` · `GET vehicles`에 `oe_lines`·`oe_unlinked` · health version/routes 갱신.
- **ERP 화면**: 차량 도면에 「견적 OE (미연결)」 + 견적 단가·날짜·보낸 사람 / 제품 검색에서 OE 번호로 찾으면 「🚗 견적 OE」 상자.

## ② 배포단계
1. GitHub push (아래 ④ 파일 전부 — 백엔드와 화면이 같은 레포)
2. Railway 배포 **Success** 확인
3. `npm run migrate` — **필요 없음**(새 마이그레이션 없음. 해도 무해)
4. `https://refatrix-production.up.railway.app/api/pf-catalog/health` → `"version":"2026-12-04"` 확인
5. ERP 화면 `Ctrl+Shift+R` → 탭 제목 `ps-1204pv`(제품) · `qt-1204pv`(견적)
6. 플랫폼 📈 시장 데이터 → KIA K3 [OE 입력] 다시 보내기(혹시 예전 서버가 "KIA K3 Sedán"으로 따로 만든 줄이 있으면 이때 K3로 옮겨짐)

## ③ 테스트방법
- 프로토콜 11번 curl ①~⑪ 그대로(ERP 회신 test 항목 참고).
- ERP 제품찾기 → 차종으로 → KIA → K3: 「견적 OE (미연결)」 56540AW000 · 54500BCAA0, 단가·날짜 표시.
- 제품 검색창에 `56540AW000` → 위에 「🚗 견적 OE」 상자 "KIA K3 · INNER TIE ROD Front · 미연결 · 견적 $735.72".
- 그 OE를 CTR 제품 OE 칸에 넣은 뒤(제품 수정 또는 플랫폼 [⇪ ERP 제품 OE]) 다시 검색 → "연결 CE…".
- Geely EX2가 제조사 목록에 🆕로 나오는지.

## ④ 변경파일
| 레포 경로 | 내용 |
|---|---|
| `refatrix-api/src/pfVehicles.js` | 이름 비교(브랜드 반복·차체 단어) · ERP 모델 찾기 · append/replace 합치기 · 연결 상태 linkLines · listVehicleOe · 목록 oe_lines/oe_unlinked |
| `refatrix-api/src/routes/pfCatalogRoutes.js` | POST vehicles 응답(lines · warn · updated.dup · match) · GET vehicles/oe · health 2026-12-04 · 501 문구 |
| `refatrix-api/src/routes/vehicleMapRoutes.js` | ctr 힌트 연결 · oe_parts 에 price · at · by |
| `refatrix-api/src/routes/productRoutes.js` | `/api/products` 응답 `pf_oe`(OE 번호 검색 · 첫 페이지 · 최대 10) |
| `refatrix-vehiclemap.js` (레포 루트) | 「견적 OE (미연결)」 문구 · 단가/날짜 줄 · version 20261204pv |
| `refatrix-products.html` (레포 루트) | `pfOeHtml` 상자 · 모듈 캐시 토큰 · 제목 ps-1204pv |
| `refatrix-quote.html` (레포 루트) | 모듈 캐시 토큰 · 제목 qt-1204pv |
| `refatrix-api/test/pf_v3_1204.test.mjs` | 신규 시험 |
| `refatrix-api/test/pf_vehicles.test.mjs` · `pf_api_1202.test.mjs` · `product_dims_front` · `product_positions_ctr` · `quote_avail_partial_front` · `quote_devreq_front` · `quote_kit_filter_front` · `quote_kit_lines_front` · `quote_vehicle_pick_front` · `xref_cols_front` (`.test.mjs`) | 기대값 갱신(빌드 토큰 · 문구 · dup · 견적 단가) |

마이그레이션: 없음.

## ⑤ 검증결과
- `node --check` 전 파일 통과 · 제품 화면 인라인 스크립트 3개 구문 오류 0.
- 실제 PostgreSQL 16(0001~0365 마이그레이션 적용 DB) + 서버 inject: `pf_v3_1204` 2/2, `pf_vehicles` 3/3, `pf_api_1202` 2/2, `pf_catalog` 6/6, `product_oe` 23/23, `vehicle_map_e2e` 12/12, `vehicle_map_front`, `pf_catalog_front`, `product_positions_ctr`, `quote_vehicle_pick_front`, `product_dims_front`, `xref_cols_front`, `quote_devreq_front` 통과. 새 SQL은 실제 PostgreSQL에서 실행 검증(pglast 대신).
- `quote_avail_partial_front` · `quote_kit_*_front`는 이 검증 환경에 다른 화면 파일이 없어서 실행 불가(이번 변경과 무관, 토큰만 갱신).
- 운영 서버 확인(배포 전): health 2026-12-02b · vehicles 401 · vehicles/oe 404.

## ⑥ 결정사항
- 차종 OE 참조는 새 표 `pf_vehicle_oe` 대신 기존 `pf_vehicles.oe_ref`(JSONB)에 둠 — 마이그레이션 없이 바로 동작, 도면·제품찾기 기존 코드 그대로 사용.
- linked/unlinked는 저장하지 않고 읽을 때 판정 — confirm·oe-add·ERP 수정·엑셀 업로드 모두 별도 작업 없이 반영.
- 기존 차종은 ERP 제품찾기 모델 이름·키로 저장(같은 모델이 목록에 두 줄로 나오지 않게).
- 12-02e의 "도면에 견적 단가 안 보냄"을 v3 요구대로 바꿈 — 딜러 OE 견적 단가(MXN·IVA 별도)를 「견적 OE (미연결)」에 표시. 우리 원가·판매가는 여전히 보내지 않음.
- 제품 검색의 견적 OE 상자는 **OE 번호로 찾을 때만**(브랜드 글자로 찾을 때 붙지 않게).

## ⑦ 오픈이슈
- [CTR 연결] 버튼(미연결 줄에서 제품을 골라 OE 덧붙이기) 미구현 — 지금은 제품 OE 칸에 넣으면 자동 연결.
- `GET /api/pf-catalog/history?codes=` 라우트 없음(프로토콜 8번 표) — 필요하면 다음 차수.
- `vehicles/oe` 의 id는 `"차종id-줄순번"` 문자열(숫자 아님) — 플랫폼이 숫자를 기대하면 알려 주세요.
- 예전 서버(12-02b)가 K3 요청을 이미 받았다면 "KIA K3 Sedán" 별도 줄이 있을 수 있음 → K3 재전송 시 자동으로 옮겨짐. 재전송 전까지는 제품찾기 KIA 모델 목록에 따로 보일 수 있음.
- 운영 preflight는 브라우저 확장 충돌로 직접 확인 못 함 — 로컬 서버에서 204 + netlify Origin 확인.

## ⑧ 다음액션
1. push → Railway Success → health version 2026-12-04 확인
2. 플랫폼에 「ERP 회신 v3」(REFATRIX-API-ANSWER_v3_20261204.md) 붙여넣기
3. 플랫폼에서 K3 [OE 입력] 재전송 → ERP 제품찾기 KIA → K3 에서 확인
4. 필요 시 [CTR 연결] 버튼 · history API 요청
