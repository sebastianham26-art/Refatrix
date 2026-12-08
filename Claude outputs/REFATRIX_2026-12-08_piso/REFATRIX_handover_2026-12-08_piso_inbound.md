# REFATRIX 인수인계 · 2026-12-08 · 수입입고 PISO(바닥) 임시 위치

빌드: 백엔드 `RACK_BUILD 20261208piso` · 프런트 `refatrix-inbound.html build 20261208piso`
기준 소스: live main `7578a19` (주급_주유비)

## ① 설명
수입입고 검수 → 마감(PIN)을 하면, 랙 적치 전이라도 실측 수량이 재고에 등재되어 바로 판매할 수 있습니다(기존 기능). 이번 변경으로 **아직 랙에 안 올린 수량이 「위치 미지정」 대신 실제 위치 `PISO`(바닥)로 등록**됩니다.

- 마감 시: 항목별 `입고 반영 EA − 이미 적치한 EA` 만큼 `PISO` 에 등록됩니다. 마감 전에 일부 적치한 경우에도 이중으로 계산되지 않습니다.
- 적치 스캔(+): 랙에 더하고, 같은 수량을 그 항목의 PISO 분량에서 뺍니다. 결과적으로 **PISO → 랙 이동**입니다.
- 적치 취소(−): 랙에서 빼고 바닥(PISO)으로 되돌립니다. 그 항목이 PISO에서 옮겨 간 분량까지만 되돌립니다.
- 피킹·판매 차감 순서: **fast 랙 → 일반 랙 → PISO(마지막)** 입니다(선입선출). PISO는 수량이 많아도 랙이 모자랄 때만 쓰입니다.
- 포장지시서·제품찾기·랙별 재고 화면에 `PISO ×N` 으로 표시됩니다(위치 이름이 그대로 나옴, 화면 수정 없음).
- 마감 완료 메시지에 `(랙 적치 전 PISO 바닥 N EA)` 가 추가됩니다.
- 예정수량과 다른 SKU도 **실측 수량으로 등재**합니다(보류 없음, 기존 동작 유지).

## ② 배포단계
1. GitHub Desktop → **Fetch/Pull** 먼저.
2. 백엔드 파일 2개를 교체(아래 ④ 표)하고 push → Railway **Success** 를 확인합니다.
3. **마이그레이션 없음**(`npm run migrate` 불필요). 원장 reason 은 기존 값 `putaway` 를 사용하고, ref 로 구분합니다.
4. 프런트 `refatrix-inbound.html` push → `Ctrl+Shift+R` → 탭 제목에 `build 20261208piso` 가 보이는지 확인합니다.
5. (선택) 테스트 파일 2개 push.

## ③ 테스트방법
1. 검수가 끝난 팔렛이 있는 입고 건에서 **마감(PIN)** 을 누릅니다. 메시지에 「PISO 바닥 N EA」가 나오는지 봅니다.
2. 📍 랙별 재고(또는 제품찾기)에서 해당 SKU 위치가 `PISO` 로 나오는지 확인합니다.
3. 적치 화면에서 2카톤을 랙에 스캔하면, 그 랙은 늘고 PISO는 같은 만큼 줄어야 합니다.
4. 같은 SKU로 견적을 만들어 포장지시서를 출력합니다. 기존 랙(fast 먼저)이 먼저 나오고, 모자라는 분량만 `PISO` 로 나와야 합니다.

## ④ 변경파일
| 저장소 경로 | 구분 | 내용 |
|---|---|---|
| `refatrix-api/src/rackStock.js` | 백엔드 | `PISO_RACK` 상수, `pickOrder` PISO 최후순위, `RACK_BUILD 20261208piso` |
| `refatrix-api/src/routes/inboundRoutes.js` | 백엔드 | 마감 시 PISO 등록(`piso_applied` 응답), 적치 ± 시 PISO↔랙 이동, `pisoBal` 헬퍼 |
| `refatrix-inbound.html` (저장소 루트) | 프런트 | 마감 토스트에 PISO 수량, 빌드 토큰 `20261208piso` |
| `refatrix-api/test/rack_piso_e2e.test.mjs` | 테스트(신규) | 실 PostgreSQL 종단 검증 5건 |
| `test/inbound_paste_ui.test.mjs` (저장소 루트 test/) | 테스트 | 빌드 토큰 기대값 갱신 |

## ⑤ 검증결과
- `node --check`: rackStock.js, inboundRoutes.js 통과
- `pglast`: 신규 SQL 2개 파싱 통과
- 실 PostgreSQL 16 (전체 마이그레이션 0001~0369 적용 DB):
  - 신규 `rack_piso_e2e` **5/5 통과**: 마감→PISO 48 / 적치 2카톤→B5-1 32·PISO 16 / 취소 −1→PISO 복귀 / 전부 적치→PISO 0, 마감 전 일부 적치→PISO 32만, 실측 차이(3→2카톤)→20 등재, 피킹 순서 fast→일반→PISO
  - 기존 `rack_stock_e2e` 14/14, `rack_edit_pick_e2e` 13/13, `rack_stock_logic` 6/6, `rack_relocate_multi`, `rack_lookup` 통과 — 회귀 없음
- jsdom `inbound_paste_ui` 19/19 통과
- 변경 전 원본에서도 실패하던 테스트(환경·기존 이슈, 이번 변경과 무관): `packing_rack_sql`, `rack_relocate_sql`, `inbound_lines`, `inbound_registered_view`, `inbound_zone_multi`, `inbound_wh_finish`, `scan_label`, `zone_ui`

## ⑥ 결정사항 (Sebastian, 2026-12-08)
- 검수 후 랙 적치 전에 재고를 먼저 등재하고, 위치가 없으면 임시 위치를 PISO(바닥)로 합니다.
- PISO 장기 체류 경고는 만들지 않습니다.
- 피킹 우선순위는 fast moving 랙이 먼저입니다(선입선출). PISO는 마지막입니다.
- 예정수량과 다른 SKU도 실측 수량으로 등재합니다.
- 원가는 기존대로 수입원가 배치 승인 때 반영합니다(수량 선등재 · 이중 증가 방지 `inbound_prestock`).

## ⑦ 오픈이슈
- 이번 배포 **이전에** 마감했지만 아직 적치 안 된 분량은 계속 「위치 미지정」으로 남습니다. 필요하면 랙별 재고 → 위치수정(위치 미지정 → PISO)으로 옮기면 됩니다.
- 입고 WMS를 거치지 않고 수입원가 배치 승인만으로 늘어난 재고는 PISO가 아니라 「위치 미지정」입니다(기존과 같음).
- 바닥 PISO에서 이미 판매된 박스를 나중에 적치 스캔하면 랙 합이 재고보다 커질 수 있습니다(실물상 드문 경우, 기존 「위치 미지정」에서도 같은 성격).
- 카톤 수가 0인 라인(수량만 있는 라인)은 적치 스캔이 없으므로 PISO에서 랙으로 옮길 때 위치수정을 사용합니다.

## ⑧ 다음액션
1. 배포(② 순서) → ③ 현장 테스트를 진행합니다.
2. (선택) 창고 도면에 PISO 구역을 표시합니다.
3. (선택) 배포 전 마감분을 위치 미지정 → PISO로 일괄 이동하는 도구가 필요하면 요청해 주세요.
