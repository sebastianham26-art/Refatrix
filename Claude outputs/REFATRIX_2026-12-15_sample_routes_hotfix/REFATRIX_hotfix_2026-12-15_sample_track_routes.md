# REFATRIX 핫픽스 · 2026-12-15 · 창고 샘플 API가 404 — server.js 등록 4줄 복구

**마이그레이션 없음** · 화면 무변경 · 산출물 `refatrix_hotfix_20261215_sample_routes.zip` (server.js 1 + 재발 방지 시험 1)
**베이스**: 라이브 main `49966d1` (「고」 2026-12-15 14:31) — 오늘 들어간 급여 CFDI(nómina) 워커 · 거래 구분 등은 그대로 둔다

## ① 원인
- 12-15 11:21 커밋 `137a6dc 「재무보고」`의 `refatrix-api/src/server.js`는 창고 샘플 작업(12-11) 이전의 옛 사본이었다.
- 그 사본으로 덮이면서 아래 4줄이 빠졌다.
  - `import sampleTrackRoutes …`
  - `import { startSampleTrackWorker } …`
  - `app.register(sampleTrackRoutes)`
  - `startSampleTrackWorker(app)`
- 그 결과 11:21 이후 `/api/warehouse/samples/*`가 전부 **404**였다.
  - 창고 「📦 샘플 진행」 목록이 비어 보인다.
  - [플랫폼에 기록 보내기]도 404라서 **ERP에 저장조차 되지 않았다.** 그래서 플랫폼으로도 가지 않았다.
  - 재시도 큐(3분)도 멈춰 있었다.
- 같은 커밋에서 다른 라우트는 빠지지 않았다(diff 확인). `sampleTrack.js` · `sampleTrackRoutes.js` · 창고 화면(build 1214sph) · 0383/0384 마이그레이션은 라이브에 그대로 있다.

## ② 배포단계
1. zip을 repo 루트에 풀어 덮어쓰기(`refatrix-api/src/server.js`, `refatrix-api/test/server_sample_track_guard.test.mjs`)
2. GitHub Desktop **Fetch/Pull → Commit → Push** (`Claude outputs` 폴더는 체크 해제)
3. Railway **Success** 확인 — migrate 필요 없음
4. 창고 화면 **Ctrl+Shift+R** → 「📦 샘플 진행」 목록이 다시 나오는지 확인

## ③ 테스트방법
1. 창고 → 「📦 샘플 진행」에 플랫폼 ②~④ 샘플 카드가 보인다. 「연동 키가 아직 없습니다」가 보이면 관리 › 외부 서비스 키에서 키가 지워졌는지 확인한다.
2. **오늘 11:21 이후 입력한 기록은 저장되지 않았으니 다시 입력한다.** 11:21 이전 기록 중 ⏳대기였던 것은 배포 뒤 3분 안에 큐가 자동으로 보낸다.
3. 샘플 1건 → 입고 · 사진 1장 → 「✅ 플랫폼에 반영됐습니다 · 📷 사진 1/1장 전송」
4. 플랫폼 📥 최근 ERP 수신에서 그 기록 · 사진 「+1장」을 확인한다.

## ④ 변경파일
| 파일 | repo 경로 | 구분 |
|---|---|---|
| server.js | `refatrix-api/src/server.js` | 라이브 `49966d1` 사본 + 샘플 4줄만 추가 |
| server_sample_track_guard.test.mjs | `refatrix-api/test/server_sample_track_guard.test.mjs` | **신규**: 재발 방지(옛 server.js로 덮이면 실패) |

## ⑤ 검증결과
- `node --check` · 라이브 `49966d1` 전체 코드 + 실 PostgreSQL 16(0001~0388 적용)
- 재발 방지 시험: **라이브 그대로는 0/2 실패**(`GET /api/warehouse/samples → 404` 재현) → 고친 server.js로 **2/2**(네 경로 모두 401 = 경로 있음 · 로그인 필요)
- `sample_track` 2/2(키 · 재시도 · 사진 `{name,mime,data}` 3장 분할 · 같은 ref 재전송 · 0384 재대기 · 권한) · `warehouse_sample_front` 6/6
- 라이브 server.js와의 차이는 추가 4줄뿐이다(삭제 0)

## ⑥ 결정사항
- 오늘 들어간 다른 작업(급여 CFDI 워커 · 거래 구분)은 건드리지 않고 샘플 4줄만 되살린다.

## ⑦ 오픈이슈 — ⚠ 12-14 「샘플 판정 결과」 zip(`refatrix_sample_results_v2.zip`)은 지금 그대로 올리면 안 된다
- 그 zip은 아직 배포되지 않았다(라이브에 `sampleResultRoutes.js` · `0385_pf_sample_results.sql` 없음).
- 그 zip의 `server.js`는 12-14 오전(`f9c2277`) 기준이다. 지금 올리면 오늘 들어간 급여 CFDI 워커 · 거래 구분 라우트를 지우는 **같은 사고**가 난다.
- `pfCatalogCreate.js` · `refatrix-products.html` · nav 등도 그 사이 다른 작업(BAW 코드 등)이 바뀌었을 수 있다 → **라이브 기준으로 다시 만들어야 한다.**
- 마이그레이션 번호도 겹친다. 라이브에 `0385_products_baw.sql`이 있다. 실행기는 파일 이름으로 구분하므로 동작에는 문제가 없지만, 다시 만들 때 `0389`로 바꾼다.

## ⑧ 다음액션
- 이 핫픽스 배포 → 오늘 입력분 다시 입력
- 「샘플 판정 결과」 패키지를 라이브 기준으로 다시 만들기(요청 시)
