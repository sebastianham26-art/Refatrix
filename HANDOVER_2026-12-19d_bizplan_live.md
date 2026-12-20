# HANDOVER 2026-12-19d · 일정 › 사업계획 — 실사용 버전 (저장됨)

목업 데이터 전부 제거. 빈 상태에서 시작하고, 입력하면 DB에 자동 저장됩니다.

## 백엔드 (먼저 배포)
- `refatrix-api/migrations/0404_bizplan.sql` — bizplan_plans · bizplan_reps · bizplan_customers (+ 임시고객 번호 시퀀스, 같은 해 같은 ERP 고객 1명 유니크)
- `refatrix-api/src/routes/bizplanRoutes.js` — `/api/bizplan/*`
- `refatrix-api/src/server.js` — import + register 2줄
- `refatrix-api/test/bizplan_e2e.test.mjs` — 규칙·배선·실제 PostgreSQL E2E (5/5 통과)
- `refatrix-api/test/pricecompare_ui.test.mjs` — nav 캐시 토큰 20261219a 로 갱신

API
| 메서드 | 경로 | 누가 |
|---|---|---|
| GET | /api/bizplan/2027 | 전 직원 (직원에겐 가정값·시나리오·남의 할당률 제외) |
| GET | /api/bizplan/2027/version | 전 직원 (15초마다 변경 확인) |
| GET | /api/bizplan/meta/customers | 전 직원 (약정 할인율·외상일) |
| GET | /api/bizplan/meta/users | 디렉터 |
| GET | /api/bizplan/products/search?q= | 전 직원 (차종+연식·코드·SYD) |
| POST | /api/bizplan/products/resolve | 전 직원 (CTR/SYD → 리스트가·재고·운송중·원가) |
| PUT | /api/bizplan/2027/plan | 디렉터 (목표·월%·영업사원%·가정값·시나리오) |
| PUT | /api/bizplan/2027/reps | 디렉터 (참여 영업사원) |
| POST | /api/bizplan/2027/confirm | 디렉터 (확정/다시 열기) |
| POST | /api/bizplan/2027/customers | 영업사원 본인(디렉터는 rep_id 지정) |
| PUT/DELETE | /api/bizplan/customers/:id | 본인 행 · 디렉터 |

## 프론트 (백엔드 Success + migrate 후)
- `refatrix-bizplan.html` (build `bizplan-1219live3`), `refatrix-nav.js` (v20261219a, 일정 › 사업계획, 전 직원 메뉴)
- HTML 70개 nav 캐시 토큰 20261219a

## 배포 순서
1. GitHub Desktop Fetch/Pull
2. 백엔드 zip 덮어쓰기 → Commit → Push → Railway **Success** 확인
3. Railway 콘솔 `npm run migrate` → `apply 0404_bizplan.sql`
4. 프론트 zip 덮어쓰기 → Commit → Push
5. 디렉터 로그인 → 일정 › 사업계획 → 「Vendedores del plan」에 7명이 이미 들어 있는지 확인 → 연간 목표·월%·영업사원% 입력
   - 0404 가 2027 참여자를 자동 등록: oscar · palomino · gabriel · emmanuel · maria · dante · veronica (login_id 기준, 계정 있는 사람만)
   - 더 넣거나 빼려면 같은 화면에서

## 동작 규칙
- 디렉터: 전부 보기·쓰기, 영업사원 대신 입력 가능(「Ver como …」)
- 영업사원(참여자): 본인 고객만 입력, 전 영업사원 계획·합계 열람, 회사 목표·본인 할당 목표
- 그 외 직원: 회사 목표 + 전체 계획 읽기만
- 자동 저장(0.7초 뒤) · 실패 시 5초마다 재시도 · 저장 안 된 채 나가면 경고
- 다른 사람 입력은 15초마다 반영(입력 중이면 끝난 뒤)
- 같은 ERP 고객은 한 영업사원만(서버가 막고 「asignado a …」 안내)
- 할인율·외상일 = ERP 약정값(discount_agreed·credit_days_agreed)으로 시작, 계획에서 바꿔도 마스터는 그대로
- 확정하면 모든 입력 잠김(서버에서도 409)
- 키트 KIT-01~10 구성은 2026-12-19 기준 고정, 재고·가격은 실시간

## 아직 안 하는 것 (다음 단계)
- 확정 시 ERP 매출목표(targets)·구매 초안으로 자동 반영 — 영업사원 ↔ 팀 매핑 결정 필요
- MOQ·박스 단위 반올림, 공장 미지급 잔액
