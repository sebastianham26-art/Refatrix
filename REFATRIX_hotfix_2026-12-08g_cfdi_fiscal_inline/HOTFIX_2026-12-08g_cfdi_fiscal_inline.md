# REFATRIX 핫픽스 · 2026-12-08g · CFDI 점검 창에서 고객 세무정보 바로 입력

**12-08d · e · f 포함** — 이것만 올리면 됩니다.

## ① 설명
점검 창의 「Razón social · Régimen fiscal 이 비어 있습니다」 · 「CP fiscal(5자리)…」를 그 자리에서 해결.
- 판매 발행 · Egreso · REP 점검 창에서 고객 세무정보가 비었거나 틀리면 노란 상자 **「여기서 바로 입력」**
- Razón social · Régimen(SAT 카탈로그 전체 19개) · CP fiscal · Uso CFDI · 받는 메일
- Constancia 가 첨부된 고객은 **「Constancia(CSF)에서 AI로 읽기」** → 칸 자동 채움 → 확인(RFC 다르면 빨간 경고)
- **「저장하고 다시 점검」** → 저장 즉시 점검을 다시 돌려 통과하면 발행 버튼이 켜짐
- 저장 권한 = 발행 담당(디렉터·영업지원·재무). RFC 자체가 틀린 경우는 고객 화면에서 수정
- (같은 내용은 CFDI › 고객 세무정보 탭에서도 여러 고객을 한 번에 정리 가능)

## ② 배포 — migration 없음
1. 백엔드 `BACKEND/` 4개 + 테스트 3개 → Push → Railway Success
2. 프론트 `refatrix-cfdi.html` · `refatrix-cfdi-ui.js` · `refatrix-sales.html` → Push → Ctrl+Shift+R
3. 확인: 탭 제목 `build cfdi1208g`(CFDI) · `sl1208g`(매출)

## ③ 테스트
미발행 매출 → C-0072 MBS ARRENDADORA 「점검·발행」 → 「여기서 바로 입력」 → Constancia 보고 입력 → 저장하고 다시 점검 → ✓ → 발행

## ④ 변경 파일
| 레포 경로 | 내용 |
|---|---|
| `refatrix-api/src/cfdiService.js` | 점검 응답에 고객 세무정보·Constancia 유무(customer) 포함 |
| `refatrix-api/src/cfdi.js` | Régimen 카탈로그 19개 전체 |
| `refatrix-api/src/routes/cfdiRoutes.js` · `fiscalapi.js` | (12-08d·f 와 동일) |
| `refatrix-api/test/cfdi_*.test.mjs` | 테스트 |
| `refatrix-cfdi-ui.js` | 점검 창 세무정보 바로 입력 · CSF 읽기 · build cfdi1208g |
| `refatrix-cfdi.html` | ui.js 버전 · build cfdi1208g |
| `refatrix-sales.html` | ui.js 버전 · build sl1208g |

## ⑤ 검증
node --check · 실제 PostgreSQL cfdi_e2e **22/22** · cfdi_routes **11/11** · jsdom cfdi_front **8/8**(바로 입력: CP 5자리 검사 → 저장 → 재점검 → 발행 버튼 켜짐)

## ⑥ 결정사항 — 없음 · ⑦ 오픈 이슈 — 키트(K…) Clave SAT · ⑧ 다음 액션 — 배포 후 MBS ARRENDADORA 로 첫 테스트 발행
