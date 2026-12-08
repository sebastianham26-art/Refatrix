# REFATRIX 핫픽스 · 2026-12-08d · CFDI 발행자 목록 「Sorry, it's not me, it's you.」

## ① 설명
- 원인: FiscalAPI 사람 목록 조회는 PageSize 1~50 만 받는데 100 으로 보냄 → 400.
  FiscalAPI 는 모든 4xx 에 공통 문구 「Sorry, it's not me, it's you.」를 넣고 진짜 이유는 details 에 둔다 — ERP 가 공통 문구만 보여 줘서 원인이 가려짐.
- 수정
  1. 목록 PageSize 50
  2. 「발행자 목록 불러오기」가 API 키의 사람(/me = Refatrix)을 항상 맨 위에 넣음 — 목록 권한이 없어도 고를 수 있음
  3. 모든 FiscalAPI 오류에서 details 의 실제 이유(검증 실패 항목·문장)를 꺼내 화면에 표시 + HTTP 코드 (발행·취소·REP 오류도 해당)

## ② 배포
백엔드만 · migration 없음 · 프론트 없음
GitHub Desktop Fetch/Pull → 아래 2개 덮어쓰기 → 커밋 → Push → Railway Success → CFDI 발행 › 설정 › 「FiscalAPI 에서 발행자 목록 불러오기」 다시

## ③ 테스트
목록에 「REFATRIX · RFC · API 키의 사람」이 보이면 선택 → 발행지 CP → 저장. 다른 오류가 나오면 이제 이유가 같이 보입니다 — 그 문구를 알려 주세요.

## ④ 변경 파일
| 레포 경로 | 내용 |
|---|---|
| `refatrix-api/src/fiscalapi.js` | PageSize ≤50 · explainDetails() — details 에서 이유 추출 |
| `refatrix-api/src/routes/cfdiRoutes.js` | /api/cfdi/fiscalapi/people — /me 사람 포함 · 실패 이유 전달 |

## ⑤ 검증
node --check 2개 · cfdi_e2e 21/21 · cfdi_routes 9/9 (실제 PostgreSQL) · 오류 해석 단위 확인(검증 실패 목록 · 문장 · 객체형)

## ⑥ 결정사항 — 없음
## ⑦ 오픈 이슈 — 혼합 방식(발행자 ID + 고객 값) 샌드박스 확인은 그대로
## ⑧ 다음 액션 — 발행자 선택·CP 저장 후 첫 테스트 발행
