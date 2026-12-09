# REFATRIX 핫픽스 — 2026-12-09c · 「인보이스 출력」 = CFDI 양식

> build: `20261209fi` (매출 확정 목록 · refatrix-funnel.html) · 마이그레이션 없음 · 전제: 09b 배포됨(live 15b8a1a 기준으로 작업)

## ① 설명
영업지원 › 매출 확정 목록 › 인보이스 펼침 › **「🧾 인보이스 출력」**을 누르면 CFDI 양식(Factura 58 + 추가 항목) PDF가 창 안에 바로 열립니다. 「PDF 다운로드」로 같은 파일을 저장합니다.

| 매출 상태 | 나오는 것 |
|---|---|
| ERP 에서 SAT 발행됨 | 발행본 PDF (UUID · Sellos · SAT QR) |
| 아직 미발행 | **Prefactura** (같은 양식 · PREFACTURA 워터마크 · provisional 번호) |
| Prefactura 불가(RFC·Clave SAT·금액 등) | 사유 표시 + 「기존 내역서로 보기」 |
| Contpaqi 등 다른 프로그램 발행분(SAT 번호 수기) | 기존 내역서 그대로 |
| CFDI API 를 못 쓰는 권한 | 기존 내역서 그대로 |

권한: 이 화면은 견적(quote) 권한 영업도 엽니다. 그래서 인쇄용 API 3개(`GET /api/cfdi/invoice/:id`, `POST /api/cfdi/invoice/:id/draft-pdf`, `GET /api/cfdi/docs/:id/file/:kind`)는 **견적 권한만 있어도** 쓸 수 있게 했습니다. 단, 그 경우 **자기 가시 팀 고객의 인보이스만**(매출 확정 목록과 같은 기준). CFDI 화면·발행 API 는 그대로 막힘.

## ② 배포 단계
1. 백엔드 push: `refatrix-api/src/routes/cfdiRoutes.js` (+ 테스트 파일) → Railway Success
2. 마이그레이션 없음
3. 프론트 push: `refatrix-funnel.html` → `Ctrl+Shift+R` → 탭 제목 `20261209fi`

## ③ 테스트 방법
1. 매출 확정 목록에서 ERP 발행된 매출 → 인보이스 출력 → 창 안에 CFDI PDF · 「PDF 다운로드」
2. 미발행 매출 → Prefactura (워터마크·provisional)
3. Clave SAT 없는 품목이 있는 미발행 매출 → 사유 + 「기존 내역서로 보기」
4. Contpaqi SAT 번호 매출 → 기존 내역서
5. 견적 권한만 있는 영업 계정으로 자기 팀 고객 → 출력됨

## ④ 변경 파일
| 레포 경로 | 내용 |
|---|---|
| `refatrix-funnel.html` | 인보이스 출력 → CFDI PDF / Prefactura / 기존 내역서 분기 · 창 안 PDF 보기 · 다운로드 (20261209fi) |
| `refatrix-api/src/routes/cfdiRoutes.js` | 인쇄용 3개 API 에 PRINT 권한(견적 권한 + 팀 가시성) |
| `refatrix-api/test/cfdi_routes.test.mjs` | 13개(견적 권한 영업 케이스 추가) |

## ⑤ 검증 결과
- node --check(백엔드·funnel 인라인 스크립트) 통과
- 실제 PostgreSQL: 라우트 13/13 · E2E 28/28 · 화면(jsdom) 13/13
- Playwright(Chrome): 발행본 PDF 표시·다운로드(R-58.pdf) · Prefactura 표시·다운로드 · 불가 사유 + 기존 내역서 · 수기 SAT → 기존 내역서 — 페이지 오류 0

## ⑥ 결정사항
- 2026-12-09 Sebastian: 「인보이스 출력」 버튼도 CFDI 양식으로

## ⑦ 오픈 이슈
- 브라우저 설정에 따라 창 안 PDF 미리보기가 안 보이면 「PDF 다운로드」로 받으면 됩니다.

## ⑧ 다음 액션
- 배포 후 ③ 확인
