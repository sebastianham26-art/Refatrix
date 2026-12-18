# 재무 › 거래목록 — 계정과목 드롭다운 · SAT 번호 찾기 (build fin-1218catsat)

## ① 설명
- 거래목록 필터 줄에 **계정과목** 드롭다운 추가 — 그룹(수익·판관비·세금납부…)별로 묶어 표시, 맨 위 `(계정과목 없음)` 선택 가능. 바꾸면 바로 조회.
- **SAT 번호** 찾기 칸 추가 — 일부만 입력해도 찾음(대소문자 무시). 입력을 멈추면 0.4초 뒤 자동 조회, Enter는 즉시.
  - 검색 범위: 거래에 연결된 인보이스 SAT 번호·폴리오, 메모(비매출 행은 SAT 번호 열에 메모가 표시되므로), 그 입금 거래로 수금 배분된 인보이스, 운반비 배분 인보이스.
- 필터는 **서버에서** 적용 → 200건 페이징·[더 보기]와 무관하게 전체 기간에서 찾음. 엑셀 내보내기도 같은 필터, 엑셀 2행 필터 설명에 계정과목·SAT 검색어 표기.
- 요약줄에 선택한 계정과목·SAT 검색어 표시. 「← 계좌 목록」·계좌 행 클릭 시 두 필터 초기화.

## ② 배포단계 (마이그레이션 없음)
1. GitHub Desktop → Fetch/Pull
2. `refatrix-api/src/routes/financeRoutes.js` 교체 → push → Railway **Success** 확인
3. `refatrix-finance.html`(repo root) 교체 → push
4. 재무 화면 `Ctrl+Shift+R` → 탭 제목에 `fin-1218catsat` 확인

## ③ 테스트방법
- 거래목록 → 계정과목 `6010` 선택 → 6010 거래만 표시
- SAT 번호에 인보이스 번호 일부 입력 → 해당 매출 예정·수금 입금 거래 표시
- 두 필터 + 계좌 + 기간 동시 적용 → 엑셀 ⬇ → 같은 건수

## ④ 변경파일
| repo 경로 | 내용 |
|---|---|
| `refatrix-api/src/routes/financeRoutes.js` | `txnExtraFilters()` 추가 — `/api/transactions`, `/api/transactions/export` 에 `category_code`·`sat_q` |
| `refatrix-finance.html` (repo root) | `#f-cat`·`#f-sat`, `fillTxnCatFilter()`, 필터 QS·라벨·요약·초기화, build `fin-1218catsat` |

## ⑤ 검증결과
- `node --check` 백엔드 + 화면 스크립트 3블록 OK
- **실제 PostgreSQL 16**에 마이그레이션 0001~0401 전부 적용 후 실제 라우트 핸들러 E2E **17/17 PASS** (필터 없음=기존과 동일, 계정과목·none, SAT 부분일치·폴리오·수금배분·운반비배분·메모, `%`·`_` 이스케이프, 인젝션, 조합, 엑셀, 페이징)
- jsdom 실제 화면 **14/14 PASS** (optgroup, change 조회, 디바운스, Enter, 요약줄, HTML 이스케이프, 엑셀 QS, 초기화)
- 라이브 기준: main `ae65f3c` (2026-12-18 10:52) 위에 수정

## ⑥ 결정사항
- 필터 드롭다운엔 등록 화면에서 숨기는 과목(이체 9010·SAT 2050·선수금 2030)도 표시 — 조회는 모든 과목 가능해야 함.
- SAT 검색은 화면 「SAT 번호」 열에 보이는 값 기준 + 수금 배분 인보이스까지 확장.

## ⑦ 오픈이슈
- 없음. 인덱스 없이 ILIKE — 현재 거래 건수 규모에선 문제 없음.

## ⑧ 다음액션
- 배포 후 실데이터로 SAT 번호 1건 검색 확인.
