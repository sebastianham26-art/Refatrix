# REFATRIX 핫픽스 · 2026-12-08f · CFDI — Clave SAT 붙여넣기 업로드 + 금액 S/IVA · IVA · C/IVA

**12-08d(발행자 목록) · 12-08e(PRO 제외·앞자리 채우기) 포함** — 이것만 올리면 됩니다.

## ① 설명
1. **CFDI › 「Clave SAT」 탭(신규)** — 엑셀에서 복사해 붙여넣기
   - 열: ① 제품코드 또는 앞자리 ② Clave SAT 8자리 ③ ClaveUnidad(선택, H87 등) · 제목 줄·빈 줄 자동 건너뜀 · 탭(엑셀)·쉼표·공백 구분
   - 앞자리(CB·CR·CQ·GV·CL·CA…)는 그 글자로 시작하는 모든 제품에 · 제품코드는 그 제품만 · 우선순위 **제품코드 > 더 긴 앞자리 > 짧은 앞자리**
   - 「미리보기」: 줄별 일치 수(정확히/앞자리) · 바뀜 · 이미 같음 · 기존 값 유지 · 오류 줄 · 맞는 제품 없는 코드 · 바뀔 제품 목록
   - 기본은 **빈 제품만** 채움 · 「덮어쓰기」를 켜면 다른 값이 있던 제품도 바꿈
   - 「적용」은 **디렉터만** · 확인 창 · 감사로그 · PRO 판촉물 제외
   - 같은 탭 아래 「남은 빈 제품 — 같은 앞자리로 채우기」(12-08e 기능, 설정 탭에서 옮김)
2. **금액 3칸** — 발행 내역 · 미발행 매출 · NC → Egreso 목록의 「총액」을 **S/IVA · IVA · C/IVA** 로 나눔(REP 는 IVA 구분 없음 → S/IVA·IVA 「—」) · 엑셀(CSV)도 3칸

## ② 배포 — migration 없음
1. 백엔드 `BACKEND/` 4개 + 테스트 3개 → 커밋 → Push → Railway Success
2. 프론트 `refatrix-cfdi.html` → 커밋 → Push → Ctrl+Shift+R → 탭 제목 `build cfdi1208f`

## ③ 테스트
Clave SAT 탭 → 엑셀에서 「앞자리 | Clave SAT」 두 열 복사 → 붙여넣기 → 미리보기 숫자 확인 → 적용 → 아래 「남은 빈 제품」 수가 줄었는지

## ④ 변경 파일
| 레포 경로 | 내용 |
|---|---|
| `refatrix-api/src/cfdi.js` | planSatPaste · isSatUnit (+12-08e) |
| `refatrix-api/src/cfdiService.js` | 목록 S/IVA·IVA 함께 반환 (+12-08e) |
| `refatrix-api/src/routes/cfdiRoutes.js` | `POST /api/cfdi/products/satcode-paste`(미리보기·적용) (+12-08d·e) |
| `refatrix-api/src/fiscalapi.js` | (12-08d) |
| `refatrix-api/test/cfdi_e2e.test.mjs` · `cfdi_routes.test.mjs` · `cfdi_front.test.mjs` | 테스트 |
| `refatrix-cfdi.html` | Clave SAT 탭 · 금액 3칸 · build cfdi1208f |

## ⑤ 검증
node --check · 실제 PostgreSQL cfdi_e2e **22/22** · cfdi_routes **11/11**(붙여넣기: 미리보기·디렉터 적용·우선순위·덮어쓰기·단위·PRO 제외·오류/미일치) · jsdom cfdi_front **7/7**(붙여넣기 파싱·금액 3칸) · 화면 캡처

## ⑥ 결정사항 — Clave SAT 는 가지고 있는 자료를 붙여넣기로 올림 · 목록 금액은 S/IVA·IVA·C/IVA

## ⑦ 오픈 이슈 — 키트(K0001…) 매출 라인의 Clave SAT(키트 코드 그대로 나가는지 확인 필요)

## ⑧ 다음 액션 — 배포 → Clave SAT 붙여넣기 → 고객 세무정보 → 첫 테스트 발행
