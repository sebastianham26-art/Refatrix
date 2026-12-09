# REFATRIX 핫픽스 — 2026-12-09d · 예전 발행분 PDF 가 FiscalAPI(보라색) 양식으로 나오는 문제

> 백엔드만 · 마이그레이션 없음 · 프론트 없음 · 기준: live c2e1f63

## ① 설명
09b 배포 전에 발행한 CFDI 는 FiscalAPI 보라색 PDF 가 저장돼 있었고, 「인보이스 출력」·「⬇ PDF」가 그 저장본을 그대로 돌려줬습니다.
이제 PDF 를 받을 때 **ERP 양식으로 만든 적이 없는 문서(pdf_built_at 없음)** 면 저장된 XML 로 ERP 양식을 그 자리에서 만들어 저장하고 돌려줍니다(XML 이 없으면 FiscalAPI 에서 받아 옴). 한 번 만들면 다음부터는 저장본. UUID·XML 은 그대로.

## ② 배포 단계
1. 백엔드 push: `refatrix-api/src/cfdiService.js` (+ 테스트) → Railway Success
2. 마이그레이션·프론트 없음

## ③ 테스트 방법
매출 확정 목록 → 예전 발행 인보이스(Q-2026-0448 등) → 「인보이스 출력」 → Factura 58 양식(첫 회는 1~2초 더 걸림)

## ④ 변경 파일
| 레포 경로 | 내용 |
|---|---|
| `refatrix-api/src/cfdiService.js` | getFile: ERP 인쇄본 없는 문서는 받을 때 자동 생성 |
| `refatrix-api/test/cfdi_e2e.test.mjs` | 29개(예전 발행분 자동 교체 케이스) |

## ⑤ 검증 결과
- node --check 통과 · 실제 PostgreSQL E2E 29/29 · 라우트 13/13

## ⑥ 결정사항
- 모든 출력은 ERP 양식(2026-12-09)

## ⑦ 오픈 이슈
- 없음

## ⑧ 다음 액션
- 배포 후 예전 발행분 출력 확인
