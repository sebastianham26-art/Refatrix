# REFATRIX 핫픽스 · 2026-12-14 · 창고 샘플 사진이 플랫폼에 0장으로 가던 문제 (0384)

**마이그레이션 0384** (`npm run migrate` 필요) · 창고 화면 build `1214sph`
**산출물**: `refatrix_wh_sample_photo_v2.zip` (GitHub repo — 마이그레이션 1 · 백엔드 3 · 화면 1 · 시험 3)
**베이스**: 라이브 main `0b4aacb` (창고 샘플 기록 2026-12-11) — 라이브 `sampleTrack.js` 등 = v1과 같음 확인

## ① 설명
**원인:** v1은 설정값이 `obj`일 때 사진을 `{ "mime", "b64" }` 모양으로 실었다. 플랫폼은 `{ "name", "mime", "data" }`의 `data`를 읽는다. 그래서 사진 칸은 있었지만 `data`가 없어서 0장(「안 보냄」)으로 처리됐다. 요청서 원문 없이 칸 이름을 추정한 부분이 틀렸다.

**고친 것**
- 사진 칸을 `photos: [{ name, mime, data }]` 모양으로 바꿨다. `data`는 접두어 없는 base64 본문이다. 사진은 각 줄(`p_items[i]`) 안에 넣는다. 사진은 ERP DB(`wh_sample_photos`)에서 서버가 직접 읽는다. `name`은 `코드_순번.jpg` 형식이다(예: `54500BCAA0_1.jpg`). 기본값이 `obj`이고, 지금 저장된 설정값(`obj`)을 그대로 두면 된다.
- 3장씩 나눠 보낸다. 사진이 4장 이상이면 같은 ref · 같은 코드로 3장 · 3장 · …씩 여러 번 부른다. 중간 묶음이 실패하면 기록 전체를 다음 재시도에서 처음부터 다시 보낸다. 같은 사진은 플랫폼이 걸러 준다.
  - 창고 화면은 지금처럼 한 기록에 3장까지 받는다. 서버는 장수와 상관없이 나눠 보낸다.
- 응답을 기록한다. 묶음마다 받은 `photos_in · photos_added · photos_skipped`를 합쳐 새 칸 `photos_sent · photos_in · photos_added`(누계) · `photos_skipped`에 저장한다.
- 창고 화면에 결과를 보여 준다.
  - 보낸 직후: 「✅ 플랫폼에 반영됐습니다 · 📷 사진 n/m장 전송」. 플랫폼이 받은 장수가 적거나 skipped가 있으면 ⚠ 문구와 이유가 함께 나온다.
  - 보낸 기록 탭의 상태 칸: 「📷 사진 2/2장 전송 · 새로 2」. 다 받지 못했으면 빨간색 · [📷 사진 다시 보내기] 버튼이 나온다.
- 기록을 다시 보낸다(0384). 2026-12-11 이후 「반영」된 기록 중 사진이 있고 사진 결과가 없는 것은 대기로 되돌린다. 재시도 큐(3분)가 같은 ref로 한 번 다시 보낸다. 플랫폼은 사진만 더한다. 이 처리는 한 번만 일어나고, 0384를 다시 돌려도 반복되지 않는다.
- 사진 크기
  - 창고 화면이 긴 변 1600px · JPEG 품질 85%로 줄인다(v1은 72%). 실제 Chromium에서 4000×3000 원본(2.8MB)이 1600×1200 · base64 625KB가 됐다.
  - 서버는 1장 base64가 6MB를 넘으면 싣지 않고 `photos_skipped: [{reason:"erp_too_big_6mb"}]`로 남긴다. 화면에서 줄여 저장하므로 보통은 생기지 않는다.
- 로그에는 묶음 번호 · 장수 · KB · photos_in · photos_added만 남긴다. base64 본문과 연동 키는 남기지 않는다(시험으로 확인).
- 한 번이라도 보낸 기록(`pushed_at` 있음)은 대기로 되돌아가도 🗑 삭제할 수 없다.

## ② 배포단계
1. zip을 repo 루트에 풀어 덮어쓰기 → GitHub Desktop **Fetch/Pull → Commit → Push**
2. Railway **Success** 확인
3. Railway 콘솔 `npm run migrate` → `apply 0384_wh_sample_photo_resend.sql`
   - migrate 전에는 기록이 저장되지만 전송 결과 저장이 실패해 ⏳대기로 남는다. 보낸 기록 화면은 503 「0384 마이그레이션 필요」로 표시된다. migrate가 끝나면 큐가 보낸다(유실 없음).
4. 창고 화면 **Ctrl+Shift+R** → 탭 제목 `build 1214sph`
5. 3분 안에 기존 기록이 다시 전송된다. 플랫폼 📥 최근 ERP 수신의 사진 칸이 「+n장」인지 확인한다.

재전송 대상 건수 확인(migrate 전에 실행하면 대상 수, 뒤에 실행하면 남은 대기 수):
```sql
SELECT COUNT(*) AS 대상 FROM wh_sample_records r
 WHERE r.deleted_at IS NULL AND r.created_at >= '2026-12-11'
   AND r.id IN (SELECT record_id FROM wh_sample_photos)
   AND (r.photos_in IS NULL);          -- 0384 전에는 이 줄을 빼고 push_status='sent' 로
```

## ③ 테스트방법
1. 창고 → 샘플 1건 → 사진 1장 → [플랫폼에 기록 보내기] → 「📷 사진 1/1장 전송」
2. 보낸 기록 → 그 줄에 「사진 1/1장 전송 · 새로 1」이 나온다.
3. 디렉터: 플랫폼 🔑 ERP 창고 연동 → 📥 최근 ERP 수신 → 사진 「+1장」
4. 12/11~12/13에 보낸 사진 기록 → 3분 뒤 같은 칸이 「사진 n/n장 전송」으로 바뀐다.

## ④ 변경파일
| 파일 | repo 경로 | 구분 |
|---|---|---|
| 0384_wh_sample_photo_resend.sql | `refatrix-api/migrations/0384_wh_sample_photo_resend.sql` | **신규**: 사진 결과 칸 5개 · 기존 기록 재대기 |
| sampleTrack.js | `refatrix-api/src/sampleTrack.js` | 사진 `{name,mime,data}` · 3장 분할 · 결과 합산 · 6MB 가드 · 로그 |
| sampleTrackRoutes.js | `refatrix-api/src/routes/sampleTrackRoutes.js` | 사진 결과 칸 응답 · `resend {photos_only:true}` · 보낸 적 있는 기록 삭제 막기 · 0384 전 503 |
| secrets.js | `refatrix-api/src/secrets.js` | 「사진 형식」 안내 문구만 |
| refatrix-warehouse.html | `refatrix-warehouse.html` (repo 루트) | 사진 n장 전송 표시 · [📷 사진 다시 보내기] · JPEG 85% · build `1214sph` |
| sample_track.test.mjs | `refatrix-api/test/sample_track.test.mjs` | 가짜 플랫폼을 요청서 계약으로 바꾸고 5번 시험 추가 |
| warehouse_sample_front.test.mjs | `refatrix-api/test/warehouse_sample_front.test.mjs` | 사진 표시 · 다시 보내기 |
| warehouse_pickmap_front.test.mjs | `refatrix-api/test/warehouse_pickmap_front.test.mjs` | build 토큰만 |

## ⑤ 검증결과
- `node --check` 3개 · 창고 화면 스크립트 문법 · pglast 15문 + 0384 파싱 · 0384 두 번 실행(멱등)
- **실 PostgreSQL 16 + Fastify + 가짜 플랫폼**(요청서 계약: 줄 안 `photos[{name,mime,data}]`만 읽고 data가 없으면 0장 · 호출당 3장 · sha 중복 제거 · 같은 ref는 사진만 추가) — `sample_track` 2/2:
  - 보낸 사진 모양은 `data,mime,name`이고 바깥(`p_key` 옆)에는 사진이 없다.
  - 5-1 `{"ref":"ERP-WS-37","in":1,"added":1,"skipped":[]}`
  - 5-2 같은 기록을 다시 보냄(사진만): `{"ref":"ERP-WS-37","in":1,"added":0,"skipped":[]}`. 단계는 그대로다.
  - 5-3 사진 5장: `{"ref":"ERP-WS-38","parts":2,"photos_in":5,"photos_added":5,"photos_skipped":[]}`. 호출은 3장 + 2장 · 같은 ref · 같은 코드로 갔다.
  - 5-4 4000px 원본을 Chromium 화면에서 줄인 결과: `{"ref":"ERP-WS-39","kb":625,"in":1,"added":1,"skipped":[]}`
  - ERP 6MB 초과 사진은 싣지 않고 `erp_too_big_6mb`로 남는다. 로그(state)에 사진 본문 · 키 없음.
  - 0384: v1식 「반영」 기록(사진 있음)은 대기로 바뀌고 큐가 보내 `photos_in 1`이 됐다. 사진 없는 기록은 그대로다. 0384를 다시 돌려도 재대기하지 않는다. 대기로 돌아간 기록은 삭제 409.
  - v1 시험(키 · 재시도 · 오류 · 권한 등)도 전부 통과했다.
- **jsdom** — `warehouse_sample_front` 6/6 · `warehouse_pickmap_front` 3/3: 「사진 1/2장 전송」+ ⚠ 이유 · 「사진 2/2장 전송 · 새로 2」 · 결과 없음 → [📷 사진 다시 보내기] → `{photos_only:true}` · 스페인어 한글 0
- 회귀: 창고 화면을 읽는 다른 시험의 실패 7건은 v1 인수인계와 같다(이번 변경 전부터 있던 실패).

## ⑥ 결정사항
- 사진 모양은 플랫폼 요청서 그대로 `{name, mime, data}`다. 설정 기본값은 `obj`다.
- 화면 입력은 한 기록에 3장까지(승인된 목업 그대로)다. 서버는 3장씩 나눠 보낸다.
- 재전송 대상은 2026-12-11 이후 반영 · 사진 있음 · 사진 결과 없음인 기록이다. 자동으로 한 번만 보낸다.

## ⑦ 오픈이슈
- 실제 플랫폼 응답 칸 이름(`photos_in · photos_added · photos_skipped`)은 요청서대로 읽는다. 줄이 `ref`로 매칭되지 않고 응답에 줄이 여러 개 오면 ⏳대기가 된다. v1과 같은 규칙이다.
- 재전송 대상 건수는 운영 DB에서 ②의 SQL로 확인한다. 이 세션에서는 운영 DB를 볼 수 없다.

## ⑧ 다음액션
- 배포 → migrate → 플랫폼 📥 최근 ERP 수신에서 「+n장」 확인 → 아래 회신 블록을 플랫폼 대화에 붙여넣기

---

```
[REFATRIX-WH-PHOTO-ANSWER]
cause: 전송 코드가 사진을 싣긴 했으나 모양이 { "mime", "b64" } 였다(ERP v1의 SAMPLE_TRK_PHOTO_FMT=obj 해석).
       플랫폼이 읽는 data 칸이 없어 0장(「안 보냄」)으로 보였다. 요청서 원문 없이 칸 이름을 추정한 ERP 쪽 잘못.
patch: refatrix-api/src/sampleTrack.js — buildItem(): photos = [{ name:"<코드>_<순번>.jpg", mime, data:<접두어 없는 base64> }],
         각 줄 p_items[i] 안에만 넣음 · 사진은 ERP DB(wh_sample_photos)에서 서버가 직접 읽음 · 설정 기본값 obj
       pushRecord(): 3장씩 나눠 호출 · 응답 photos_in/photos_added/photos_skipped 합산 저장 · 로그엔 장수·KB만
       refatrix-api/migrations/0384_wh_sample_photo_resend.sql — 결과 칸 photos_sent/in/added/skipped + 기존 기록 재대기
       refatrix-api/src/routes/sampleTrackRoutes.js — 결과 칸 응답 · resend {photos_only:true}
       refatrix-warehouse.html (build 1214sph) — 「📷 사진 n/m장 전송」 표시 · [📷 사진 다시 보내기] · JPEG 85%
resize: 창고 화면(브라우저 canvas)에서 저장 전에 긴 변 1600px · JPEG 품질 0.85. 4000×3000 원본 2.8MB → 1600×1200 · base64 625KB.
        서버는 다시 압축하지 않고, 1장 base64 6MB 초과는 싣지 않고 photos_skipped {reason:"erp_too_big_6mb"} 로 기록.
split: 사진을 순번대로 3장씩 묶어 같은 ref · 같은 코드 · 같은 event 로 차례로 호출(1번째 = 전체 칸 + 사진 1~3, 2번째부터 같은 줄 + 다음 사진).
       중간 묶음이 실패하면 기록 전체를 대기로 두고 재시도 큐가 처음부터 다시 보냄(같은 사진은 플랫폼이 거름).
resend: 0384 마이그레이션이 2026-12-11 이후 「반영」 기록 중 사진 있음 · 사진 결과 없음인 것을 대기로 되돌림 → 3분 재시도 큐가 같은 ref 로 1회 전송.
        한 번만(photo_resend_at 표시 · 다시 돌려도 재대기 안 함). 대상 건수 = 배포 시 운영 DB에서 확인(인수인계 ②의 SQL).
        이후 개별 건은 창고 「보낸 기록」 [📷 사진 다시 보내기](resend photos_only)로도 가능.
test: (요청서 계약을 흉내 낸 가짜 플랫폼 + 실 PostgreSQL 16 + ERP 서버)
  1) 사진 1장           → {"ref":"ERP-WS-37","photos_in":1,"photos_added":1,"photos_skipped":[]}
  2) 같은 기록 다시      → {"ref":"ERP-WS-37","photos_in":1,"photos_added":0,"photos_skipped":[]}  (단계 변화 없음)
  3) 사진 5장           → 호출 2번(3장+2장) · {"ref":"ERP-WS-38","parts":2,"photos_in":5,"photos_added":5,"photos_skipped":[]}
  4) 4000px 원본        → 화면에서 1600×1200 · 625KB로 줄여 전송 · {"ref":"ERP-WS-39","photos_in":1,"photos_added":1,"photos_skipped":[]}
  5) 📥 최근 ERP 수신 「+n장」 → 배포 후 디렉터 확인 예정
[/REFATRIX-WH-PHOTO-ANSWER]
```
