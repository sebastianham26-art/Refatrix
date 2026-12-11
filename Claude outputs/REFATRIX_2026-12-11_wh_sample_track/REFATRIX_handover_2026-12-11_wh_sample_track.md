# REFATRIX 인수인계 · 2026-12-11 · 창고 📦 샘플 진행 → REFATRIX Platform 전송 (0383)

**마이그레이션 0383** (`npm run migrate` 필요) · 새 비밀키 1개 · 창고 화면 build `1211smp`
**산출물**: `refatrix_wh_sample_track_v1.zip` (GitHub repo — 마이그레이션 1 · 백엔드 5 · 화면 1 · 시험 3)
**베이스**: 라이브 main `e217e35` (환율 2026-12-11 15:39) — 로컬 Refatrix 폴더 = 라이브 확인

## ① 설명
플랫폼 v27(`refatrix_sample_track_erp.sql`)에 맞춘 ERP 쪽 구현. 목업(2026-12-11) 승인안 그대로.

- **창고 첫 화면 「📦 샘플 진행 (플랫폼)」 칸** (출고 대기 아래)
  - [받을 샘플] 탭: 플랫폼 `app_ext_trk_list` 목록(②~④)을 카드로 표시. 오른쪽에 단계(②③④) 크게
  - 맨 위 입력란에 OE · SYD · CTR 스캔 → Enter → 목록에 있으면 그 카드, 없으면 새 샘플로 입력(코드 종류 자동 추정 — 숫자만 = SYD, C?0000 = CTR, 나머지 = OE)
  - [📤 보낸 기록] 탭: 최근 30일 · 상태 필터 · 코드/운송장 검색 · ⏳대기 · ❌오류 개수 배지
- **입력 패널**: 입고 · 포장 · 발송 선택(카드 단계 ②→입고, ③→포장, ④→발송이 기본) · 날짜(오늘, 미래 불가) · 1개당 무게 · 수량 · 합계 kg · 발송일 때만 운송사(DHL · FedEx · Estafeta · Paquetexpress · 기타 직접 입력) + 운송장(필수) · 사진 최대 3장(1600px JPEG로 줄임) · 메모. 보낸 사람 = 로그인 이름
- **전송 규칙** — 창고 작업은 절대 막지 않는다
  - 먼저 ERP 표(`wh_sample_records` · `wh_sample_photos`)에 저장 → 곧바로 `app_ext_trk_recv` 호출
  - `ref = ERP-WS-<기록번호>` → 플랫폼 멱등. 응답이 끊겨 다시 보내도 한 번만 반영(repeat)
  - 통신 실패 · 5xx · 키 거부(CLAVE_INVALIDA) · 함수 없음 → ⏳대기, 재시도 큐가 1→2→4→…→60분 간격으로 다시 보냄(3분마다 점검)
  - 플랫폼이 그 줄을 거부(줄 error) · 413 → ❌오류. 자동 재시도 안 함 → [다시 보내기]에서 코드를 고쳐 보냄
  - 반영된 기록은 다시 보내기 · 삭제 불가. 대기 · 오류 건만 삭제 가능
- **키**: `REFATRIX_SAMPLE_TRK_KEY` — 관리 › 외부 서비스 키 › 「REFATRIX Platform (창고 샘플 진행)」. 서버 환경변수로만 쓰고 화면에는 내려가지 않는다. [연결 테스트] = 목록 조회만(플랫폼 무변경). 키를 저장하면 대기 기록을 곧바로 보낸다
- 키가 없으면: 기록은 저장되고 화면에 「플랫폼 연동 키가 아직 없습니다」 안내. 키를 넣는 순간 자동 전송
- 권한: 창고 화면(warehouse) — 보기 = 목록 · 기록 조회, 편집 = 기록 · 다시 보내기 · 삭제. 디렉터 항상 통과
- 스페인어: 창고 역할 기본 스페인어 — 샘플 칸 · 패널 문구를 처음부터 스페인어로 그림(자동 번역 사전이 단어만 바꿔 섞이지 않게)

### API
| 메서드 | 경로 | 권한 | 내용 |
|---|---|---|---|
| GET | `/api/warehouse/samples` | 보기 | 플랫폼 목록 그대로(20초 캐시 · `?force=1`) |
| GET | `/api/warehouse/samples/records` | 보기 | `?days=30&status=pending\|sent\|error&code=` |
| GET | `/api/warehouse/samples/photo/:pid` | 보기 | 사진 1장(data URL) |
| POST | `/api/warehouse/samples/records` | 편집 | 저장 + 즉시 전송 → `{record, push:{status,error}}` |
| POST | `/api/warehouse/samples/records/:id/resend` | 편집 | `{code?, code_kind?}` — 반영된 건 409 |
| POST | `/api/warehouse/samples/records/:id/remove` | 편집 | 대기 · 오류만 |
| GET | `/api/warehouse/samples/state` | 보기 | 키 여부 · 대기/오류 수 · 최근 호출 30건 |

### 플랫폼에 보내는 줄 (`app_ext_trk_recv` · `p_items` 1칸)
```
{ "ref":"ERP-WS-12", "oe":"54500-BCAA0" | "syd":"1505033" | "code":"CB0811",
  "event":"received|packed|shipped", "date":"2026-12-10", "at":"2026-12-10",
  "weight_kg":1.35, "qty":2, "carrier":"DHL", "tracking":"1234567890", "note":"…", "by":"Luis",
  "photos":["<base64>", …] }
```
응답은 `results`/`items`/`lines` 배열 또는 배열 자체에서 `ref`가 같은 줄을 찾아 읽는다(`ok · created · repeat · stage · photos_added · error`).

## ② 배포단계 (GitHub repo만 · Netlify 없음)
1. zip을 repo 루트에 풀어 덮어쓰기 → GitHub Desktop **Fetch/Pull → Commit → Push**
2. Railway **Success** 확인
3. Railway 콘솔 `npm run migrate` → `apply 0383_wh_sample_track.sql`
   (migrate 전에 창고에서 저장하면 503 「0383 마이그레이션이 필요합니다」 — 아무것도 저장되지 않음)
4. 창고 화면 **Ctrl+Shift+R** → 탭 제목 `build 1211smp`
5. 플랫폼 sample_track.html → 「🔑 ERP 창고 연동」 → 키 발급 → 한 번만 보이는 값 복사
6. ERP 관리 › 외부 서비스 키 › 「REFATRIX Platform (창고 샘플 진행)」 → 키 붙여넣기 → 저장 → [연결 테스트] → 「키가 유효합니다 — 받을 샘플 N건」

```
curl -s ".../main/refatrix-warehouse.html?nc=$(date +%s)" | grep -c "1211smp"                 # 2
curl -s ".../main/refatrix-api/src/server.js?nc=$(date +%s)" | grep -c "sampleTrack"           # 3
curl -s ".../main/refatrix-api/migrations/0383_wh_sample_track.sql?nc=$(date +%s)" | grep -c wh_sample_records   # 5+
```
(`...` = `https://raw.githubusercontent.com/sebastianham26-art/Refatrix`)

## ③ 테스트방법
1. 창고 화면 → 「📦 샘플 진행」에 플랫폼 ②~④ 샘플이 보이는지
2. OE 54500-BCAA0 카드 → 📥 입고 · 무게 1.35 · 수량 2 · 사진 1장 → [플랫폼에 기록 보내기] → 「✅ 플랫폼에 반영됐습니다 · 📷 +1」 → 플랫폼에서 ③ · 사진에 🏭 표시 · 이력 「ERP 창고 · 이름」
3. SYD 1505033 → 🚚 발송 · DHL · 운송장 → ⑤
4. [보낸 기록] → 같은 건 ✅. 계획표에 없는 OE를 입력란에 넣고 Enter → 입고 보내기 → 「🏭 새 샘플 생성」
5. 키를 일부러 틀리게 저장 → 기록 → ⏳대기 · 「연동 키 거부」 → 키를 고치면 몇 초 안에 ✅로 바뀜
6. 휴대폰(스페인어)에서 같은 화면에 한글이 섞이지 않는지

## ④ 변경파일
| 파일 | repo 경로 | 구분 |
|---|---|---|
| 0383_wh_sample_track.sql | `refatrix-api/migrations/0383_wh_sample_track.sql` | **신규** — `wh_sample_records` · `wh_sample_photos` |
| sampleTrack.js | `refatrix-api/src/sampleTrack.js` | **신규** — 입력 검사 · 줄 만들기 · RPC 호출 · 응답 해석 · 재시도 큐 · 목록 정규화 |
| sampleTrackRoutes.js | `refatrix-api/src/routes/sampleTrackRoutes.js` | **신규** — API 7개 |
| server.js | `refatrix-api/src/server.js` | import 2 · register 1 · 워커 1 (4줄만 추가) |
| secrets.js | `refatrix-api/src/secrets.js` | 외부 서비스 키에 「창고 샘플 진행」 + 연결 테스트 |
| secretRoutes.js | `refatrix-api/src/routes/secretRoutes.js` | 키 저장 시 대기 기록 즉시 전송 |
| refatrix-warehouse.html | `refatrix-warehouse.html` (repo 루트) | 샘플 칸 · 패널 · 사진 보기 · build `1211smp` |
| sample_track.test.mjs | `refatrix-api/test/sample_track.test.mjs` | **신규** 시험(순수 + 실 PG + 가짜 플랫폼) |
| warehouse_sample_front.test.mjs | `refatrix-api/test/warehouse_sample_front.test.mjs` | **신규** jsdom 시험 |
| warehouse_pickmap_front.test.mjs | `refatrix-api/test/warehouse_pickmap_front.test.mjs` | build 토큰만 `1211smp`로 |

nav.js 무변경(창고 화면 안 칸이라 메뉴 추가 없음) → nav 캐시 버전 올릴 필요 없음.

## ⑤ 검증결과
- `node --check` 6개 · 창고 화면 스크립트 문법 통과
- pglast: 쿼리 13문(SELECT 조합 포함) + 0383 파싱 통과 · 0383 두 번 실행 오류 없음(멱등)
- **실 PostgreSQL 16 (0001~0383 전부 적용) + Fastify + 가짜 플랫폼** — `sample_track` 2/2:
  키 없음 → 저장만(호출 0) · 키 넣고 큐 → ③ · 사진 1 · 보낸 줄(ref · oe · 무게 · by · apikey) ·
  목록 프록시(②~④ · 단계순 · 제목 정규화) · SYD 운송장 즉시 ⑤ · **같은 ref 재전송 → repeat · 사진 안 늘어남** · 반영 건 재전송 409 ·
  계획표 밖 OE → created(같은 사진은 한 번만) · 틀린 키 → ⏳ + 목록 key_invalid → 키 고치면 큐가 보냄 ·
  줄 오류 → ❌ · 큐가 재시도 안 함 · 코드 고쳐 다시 보내기 → ✅ · 통신 끊김 → ⏳ · 시도 1 · 다음 시각 미래 · 백오프 전엔 큐가 건드리지 않음 ·
  삭제(반영 건 409 · 대기 건 OK) · 400(note 포함) · 사진 조회 · 영업 403 · 읽기전용 403 · 토큰 없음 401
- **jsdom** — `warehouse_sample_front` 6/6: 카드 4 · 단계 기본값 3종 · 합계 kg · 발송 운송장 필수 · 기타 운송사 · 보내기 본문 · 결과 문구(반영 · 대기 · 오류) · 번호 Enter(목록 · 새 샘플 · 종류 추정) · 사진 3장 상한 · 보낸 기록 탭(배지 · 다시 보내기 코드 고치기 · 대기 건 바로 · 삭제 · 사진 보기 · 필터 · 검색) · 키 없음 · 키 거부 안내 · **스페인어 한글 0** · 스크립트 오류 0
- Playwright(Chromium 420px): 목록 · 입력 패널 · 스페인어 보낸 기록 화면 pageerror 0
- 회귀: `warehouse_pickmap_front` 3/3(빌드 토큰 갱신) · `service_secrets` 10/11
  - **기존 실패(이번 작업과 무관)**:
    - 창고 화면을 읽는 다른 시험(`kit_packing_front` · `quote_customer_po_front` · `rack_edit_pick_front` · `rack_lookup`) 7건 — 원본 `e217e35` 화면으로 돌려도 같은 7건이 실패한다
    - `service_secrets` C3(nav 관리 그룹 문자열) — 이 시험은 `refatrix-nav.js`만 읽는데, 이번 작업은 nav.js를 건드리지 않았다

## ⑥ 결정사항
- 위치: 창고 첫 화면 한 칸(별도 탭 아님) — 목업 승인안
- 운송사: DHL · FedEx · Estafeta · Paquetexpress + 기타(직접 입력)
- 사용자: 창고 화면 권한자 + 디렉터
- 기록 1건 = 플랫폼 줄 1개 · ref `ERP-WS-<id>`
- 발송은 운송장 필수 · 날짜는 오늘 이전만 · 무게는 1개당(kg) · 사진 한 번에 3장
- 반영된 기록은 ERP에서 고치거나 지울 수 없다(플랫폼이 기준)

## ⑦ 오픈이슈 — ⚠ 요청서 원문 대조 필요
`ERP개발요청_창고샘플입고_플랫폼전송_붙여넣기용_20261211.md` 원문을 받지 못해, 붙여 주신 요약 기준으로 만들었다. 아래 세 가지는 원문과 맞춰야 한다.
1. **사진 형식** — 기본 `photos: ["<base64>", …]`(접두어 없는 base64 문자열). 원문이 다르면 코드 수정 없이 외부 서비스 키 화면의 「사진 형식」 칸에 `dataurl`(data:image/jpeg;base64,…) 또는 `obj`({mime, b64})로 바꾼다. 그 밖의 모양이면 `sampleTrack.js` `buildItem()` 한 곳만 고치면 된다
2. **날짜 칸 이름** — `date`와 `at` 둘 다 보낸다(같은 값, YYYY-MM-DD). 원문이 다른 이름이면 `buildItem()`에서 한 줄
3. **목록 칸 이름** — `app_ext_trk_list` 응답은 여러 이름을 받아들이게 해 두었다(oe/oe_code · syd/syd_code · stage/step/status(②도 가능) · name/title/part …). 원문 칸이 전혀 다르면 `normalizeListItem()`
- 키 발급 · 사용 중지는 플랫폼 디렉터 화면에서만. ERP는 받은 키를 저장할 뿐이다
- 사진 1600px · JPEG 0.72 → 보통 장당 0.3~0.8MB. 요청서의 6MB 상한 안

## ⑧ 다음액션
- 배포 → migrate → 플랫폼 키 발급 → ERP 키 저장 → [연결 테스트]
- 요청서 원문을 붙여 주면 ⑦의 1~3을 대조해 필요하면 hotfix
- 시험 기록(ERP-WS-*)은 플랫폼에서 지우거나 「시험」 메모로 구분
