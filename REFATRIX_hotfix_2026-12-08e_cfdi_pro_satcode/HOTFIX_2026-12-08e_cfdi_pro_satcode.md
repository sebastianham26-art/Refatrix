# REFATRIX 핫픽스 · 2026-12-08e · CFDI — PRO 판촉물 제외 + Clave SAT 앞자리 일괄 채우기

**12-08d(발행자 목록 오류) 내용도 포함** — 12-08d 를 아직 안 올렸으면 이것만 올리면 됩니다.

## ① 설명
1. **PRO… 판촉물은 판매가 아님**(Sebastian 2026-12-08)
   - 「Clave SAT 없는 판매 제품」 목록에서 제외
   - 매출에 PRO 줄(0원)이 섞여 있어도 **CFDI 품목에서 빼고** 발행(점검에 「판촉물 N줄 제외」 표시) · Clave SAT 필요 없음
   - PRO 줄에 금액이 있으면 발행 차단(합계가 맞지 않으므로)
   - PRO 만 있는 0원 매출은 「미발행 매출」 목록에서 제외
2. **Clave SAT 채우기**(CFDI › 설정, 적용은 디렉터)
   - 빈 제품을 **같은 앞자리 코드**(CBKH-28 → `CBKH`) 제품의 Clave SAT 로 채움. 그 앞자리에 하나도 없으면 **앞 2글자**(`CB`) 기준. 둘 다 없으면 「기준 없음 — 직접 입력」
   - 앞자리에 여러 Clave SAT 가 섞여 있으면 **가장 많이 쓰인 값**을 제안 + 「여러 개」 표시 → 칸에서 바꿀 수 있음
   - 그룹별 체크 → 「선택한 그룹 적용」 → 확인 창 → 일괄 저장 · 이미 Clave SAT 가 있는 제품·PRO·삭제 제품은 안 바뀜 · 감사로그 기록
   - 대상 = 판매 여부와 상관없이 **Clave SAT 가 빈 모든 제품**(앞으로 팔릴 제품까지)

## ② 배포 — migration 없음
1. 백엔드: `BACKEND/` 4개 + 테스트 3개 덮어쓰기 → 커밋 → Push → Railway Success
2. 프론트: `refatrix-cfdi.html` 덮어쓰기 → 커밋 → Push → Ctrl+Shift+R → 탭 제목 `build cfdi1208e`

## ③ 테스트
CFDI › 설정 → 「Clave SAT 채우기」 표 → 그룹별 제안값 확인(특히 「여러 개」·「앞 2글자」 그룹) → 적용 → 다시 열면 빈 제품 수가 줄어야 함

## ④ 변경 파일
| 레포 경로 | 내용 |
|---|---|
| `refatrix-api/src/cfdi.js` | isPromoCode · billableLines · codePrefix · planSatCodes · 점검/본문에서 PRO 제외 |
| `refatrix-api/src/cfdiService.js` | 미발행 매출에서 0원 매출 제외 |
| `refatrix-api/src/routes/cfdiRoutes.js` | 180일 목록 PRO 제외 · `GET /api/cfdi/products/satcode-plan` · `POST /api/cfdi/products/satcode-apply`(디렉터) · (12-08d 발행자 목록) |
| `refatrix-api/src/fiscalapi.js` | (12-08d) PageSize ≤50 · 오류 이유 표시 |
| `refatrix-api/test/cfdi_e2e.test.mjs` · `cfdi_routes.test.mjs` · `cfdi_front.test.mjs` | 테스트 추가 |
| `refatrix-cfdi.html` | 설정 탭 「Clave SAT 채우기」 표 · build cfdi1208e |

## ⑤ 검증
node --check · 인라인 스크립트 · 실제 PostgreSQL: cfdi_e2e **22/22**(PRO 제외·차단·0원 매출) · cfdi_routes **10/10**(일괄 채우기: 같은 앞자리·PRO 제외·디렉터만·8자리) · jsdom cfdi_front **6/6** · 화면 캡처 확인

## ⑥ 결정사항
- PRO 는 판매가 아니므로 Clave SAT·CFDI 대상 아님
- 빈 Clave SAT 는 같은 앞자리 코드 제품의 Clave SAT 로

## ⑦ 오픈 이슈
- 앞자리 규칙(글자 앞자리 → 앞 2글자)이 의도와 다르면 알려 주세요(예: 하이픈 앞 전체 · 앞 3글자)
- 키트(K0001…) 매출 라인이 CFDI 에 어떻게 나갈지 — 키트가 매출 라인에 그대로 들어가면 K 코드에도 Clave SAT 가 필요(지금은 일반 제품처럼 처리)

## ⑧ 다음 액션
배포 → Clave SAT 적용 → 발행자 선택·CP 저장 → 첫 테스트 발행
