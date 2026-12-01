# REFATRIX 인수인계 — 2026-11-25 · 영업 › 고객개발 (0334)

DENUE 후보를 ERP에 넣고, 지역별 담당 배정 → 오늘 루트 → 체크인·녹음 → AI가 Alta de clientes 양식 초안 작성 → 담당자 확인·저장 → 기존 고객 연결 → 현황판까지 이어지는 모듈입니다.
녹음·전사·요약은 **기존 「영업 › 고객상담」 원클릭 녹음을 그대로** 씁니다(같은 OpenAI·Anthropic 키, 같은 큐). 이 모듈은 거기에 후보 연결과 양식 초안만 붙였습니다.

## 2차 보완 (2026-11-25 오후) — 디렉터 요청
1. **지도 색**: 미배정 = 파랑(#1F6FEB, 진한 테두리), 배정 = 주황(#F5A300). 진행 단계는 CTR 레드 계열, 신규고객 초록 그대로.
2. **고객 규모**: Alta 양식에 「Tamaño del cliente」 섹션 — 매장·지점 수, 창고 수, 직원 수, 영업사원 수, 배송 방법(복수 선택), 배송 차량 수, 배달 여부, 영업 지역. 후보 상세 「고객 규모·잠재성」에 요약.
3·4. **잠재성**: 「Potencial」 섹션 — 월 매출 총액·월 서스펜션 매출·월 구매 총액·월 서스펜션 구매(MXN, IVA 제외). 서버가 서스펜션 비중과 등급을 계산해 후보 행에 저장(0335) → 목록 「잠재성」 열·필터·「큰 순」 정렬, 현황판 「잠재 서스펜션 구매(월)」 합계와 A/B/C 수. 등급 기준은 월 서스펜션 구매 **A 5만+ · B 1.5만+ · C 그 미만**(`POTENTIAL_TIERS`, 바꾸려면 알려주세요). AI도 녹음에서 이 값을 뽑습니다(주 단위는 ×4.3, 연 단위는 ÷12).
5. **담당자 명단**: 지역·담당 탭 아래 「담당자 명단」 — 체크를 뺀 사용자는 고객개발의 모든 담당 선택지(배정·지역·목표·루트·필터)에서 빠집니다. 이미 맡은 후보와 다른 화면 권한은 그대로.
- 추가 파일: `migrations/0335_prospect_potential_staff.sql` (prospects.pot_* 열 + prospect_excluded_users). 양식은 v2(59칸)로 올라갔습니다.

## 3차 보완 (2026-11-25) — 근거 기반 단계 · 개발 점수 · 진척 보드
**단계(기록이 근거)** — 「기록으로 자동」은 서버가 올리고, 「AI 제안→확인」은 담당이 적용/무시, 되돌리기는 디렉터만.
| # | 단계 | 근거(자동 판정) | 다음 목표 |
|---|---|---|---|
| 0 | 미배정 | 담당 없음 | 지역 배정 |
| 1 | 배정 | 담당 지정 · 방문 기록 없음 | 루트에 넣어 첫 방문 |
| 2 | 첫 방문 | 체크인(방문 녹음) 1회 이상 | 담당자·규모·잠재성 정보 확보 |
| 3 | 정보 확보 | 저장된 고객정보 충족도 50% 이상 | 관심 확인·카탈로그/가격 제시 |
| 4 | 관심 확인 | AI가 녹음에서 관심을 찾으면 **제안** → 담당 적용(또는 담당 직접) | 고객 등록 |
| 5 | 고객 등록 | ERP 고객과 연결(신규 등록·기존 연결 승인) | 견적 제출 |
| 6 | 견적 제출 | **ERP에 견적서가 저장됨** — 연결 고객의 견적(자동) 또는 이 후보에 연결된 게스트 견적(담당·상호 일치 시 자동, 아니면 후보 상세에서 직접 연결). 취소된 견적은 제외. 등록 전 게스트 견적이면 5단계를 건너뛰고 6단계(등록 이력은 남기지 않음) | 첫 주문 |
| 7 | 첫 매출 | 연결 고객의 첫 게시 인보이스 = 신규개발 완료 | 재구매 |
| – | 중단 | 담당이 사유와 함께(AI가 「관심 없음」을 들으면 제안) | – |

**개발 점수(0~100)** = 정보 충족도 × 60(최대 60) + 관심 확인 5 + 견적 제출 15 + 고객 등록 10 → 최대 90 · 첫 매출 = 100.
정보 충족도 섹션 가중치: 기본정보 20 · 고객 규모 20 · 잠재성 25 · 영업 정보 10 · 업종·서비스 10 · 경쟁사 15(청구 제외). 상수 `SCORE_RULES`, `SECTION_WEIGHTS`.
점수·단계가 바뀔 때마다 `prospect_score_log`에 한 줄(그 시점 담당에게 획득 점수 귀속).

**진척 보드(전 직원)** — 메뉴는 모든 로그인 사용자에게 보이고, 영업활동 권한이 없는 사람은 진척 보드 탭만 봅니다(금액 제외).
요약 카드 · 누적 방문(목표선) · 점수 구간별 업체 · 영업사원별 누적 획득 점수 · 영업사원 비교(순위) · 이번 달 점수가 오른 업체 · 단계·점수 기준.
후보 상세: 점수·구성·섹션별 충족도·점수 추이 그래프·단계 제안(적용/무시)·견적 제출 기록. 목록: 점수 막대·「점수 높은 순」.
목표 지표 추가: 정보 확보 업체(perfilados) · 획득 점수(puntos).
- 추가 파일: `migrations/0336_prospect_score_stages.sql` (단계 perfilado 추가, score·info_pct·제안 열, prospect_score_log, **quotes.prospect_id**, 목표 지표).
- 견적 단계는 담당이 직접 올릴 수 없습니다(ERP 견적서로만). 게스트 견적 자동 연결은 현황판·진척 보드를 열 때 돌아갑니다(`syncGuestQuotes`, 최근 120일, 상호 유사도 60% 이상).
- **디렉터 결정(11-25)**: 고객 등록은 관심 확인(4) 다음 → 5단계 고객 등록, 6단계 견적 제출로 순서 변경. 점수(+10/+15)는 그대로. 「고객 등록」 KPI는 실제 등록 이력만 셈.
- 「단계와 점수 기준」 카드 9개(중단 포함)를 2줄(5+4)로 배치.

## 4차 보완 (2026-11-25 오전)
1. **지역 수정·삭제**: 지역 표에 「수정」「삭제」. 삭제 시 후보는 남고 지역 표시만 풀림 — 선택하면 방문 전(「배정」) 후보의 담당도 해제. API `DELETE /api/prospect-territories/:id?release=1`.
2. **구역으로 루트 만들기(지도 탭)**: 담당자·날짜·최대 방문 수·출발지를 고르고 지도에 구역을 마우스/손가락으로 둘러 그리면, 구역 안 후보를 우선순위 A→C · 잠재성 · 점수 순으로 골라 **최근접+2-opt**로 이동 거리가 짧은 순서를 제안(거리·예상 시간 표시, 시내 22km/h + 방문당 25분). 빼고 싶은 곳은 ✕, 「이 루트로 저장」 → 그 날짜의 루트. 미배정 후보 포함·최근 7일 방문 제외 선택 가능. API `POST /api/prospect-routes/suggest`.
3. **현황판·진척 보드 카드 한 줄**.
4. **상단 제목 제거** — 탭 줄 오른쪽에 주·기간(·단위) 선택.
5. **업체별 진척 그래프(진척 보드)**: 업체별 막대 — 검정 빗금 = 기간 시작 전 확보 점수, 빨강 빗금 = 이번 주/이번 달 올린 점수, 점수 높은 순, 영업사원 필터. 단위 「월 / 이번 주」.
- 버그 수정: 후보 목록 「배정 해제」(담당 없음으로 배정)가 서버 오류 나던 문제(SQL 형 지정).

## 5차 보완 (2026-11-25) — 루트 삭제·정리
- 증상: 지역을 삭제해도 「오늘 루트」에 그 지역 후보가 계속 나옴(루트는 지역과 별개로 저장돼 있었고, 루트 삭제 기능이 없었음).
- 담당이 바뀌거나 해제되면(지역 삭제 + 담당 해제, 목록에서 재배정·배정 해제 모두) 이전 담당의 **오늘·이후** 루트에서 방문 전 stop 을 자동으로 뺌. 지난 날짜와 체크인한 stop 은 기록이라 유지.
- `DELETE /api/prospect-routes?date=&user=` — 방문 전 stop 전부 삭제, 체크인 기록만 남김. 비면 루트 행도 삭제.
- 「오늘 루트」 화면: 「이 루트 삭제」 버튼, 방문 전 stop 마다 ✕(루트에서 빼기). 남은 순서는 1번부터 다시 매김.
- 삭제된 후보·「제외(descartado)」 후보는 방문 전이면 루트에 표시하지 않음.
- 마이그레이션 추가 없음(코드만). 바뀐 파일: `refatrix-api/src/routes/prospectRoutes.js`, `refatrix-prospects.html`.

## 6차 보완 (2026-11-25) — 목표 배분 · 담당자 스스로 지역 정하기
- **마이그레이션 0337** (`0337_prospect_target_plan_terr_polygon.sql`) 추가 — `npm run migrate`.
- **목표**: 디렉터가 지표별 「총 합의 목표」 + 담당자별 「할당률(%)」 입력 → 담당자 목표 = 총 목표 × 할당률(건수는 큰 나머지 방식으로 정수, 금액은 페소). 할당률 없는 담당자 = 목표 없음, 총 목표 비운 지표 = 목표 없음. 할당률 합계 100% 초과는 저장 불가, 100% 미만이면 확인 후 저장.
  - 저장 위치: `prospect_target_totals`, `prospect_target_shares` → 계산 결과를 기존 `prospect_targets`에 다시 씀(현황판·진척 보드는 그대로).
  - **개발 점수 목표는 입력하지 않고 자동 계산**: 첫 방문×12 + 정보 확보×18 + 견적 제출×30 + 첫 매출×40 (한 업체 완주 = 100점, `POINT_WEIGHTS`). 방문(체크인)·첫 매출 금액은 계산에 넣지 않음. 서버가 계산하므로 요청의 puntos 값은 무시.
  - 지표 이름을 단계 이름과 맞춤: 방문(체크인) · 첫 방문 · 정보 확보 · 견적 제출 · 첫 매출 · 첫 매출 금액(IVA 제외) · 개발 점수. 관심 확인·고객 등록은 목표 없음.
- **지역**: 「지역·담당」 탭을 영업 담당자도 사용. 담당자는 지도에서 구역을 둘러 그려 **자기 지역**을 만들고 고치고 지움(남의 지역은 보기만). 디렉터는 지도 구역 또는 municipio·CP 둘 다 가능.
  - 구역 안 후보 중 **다른 담당이 이미 맡은 곳은 선택되지 않음**(회색 표시, 가져가지 않음). 미리보기: `POST /api/prospect-territories/preview`.
  - 지역 판정 순서: 지도 구역 > 우편번호 > municipio. 담당이 있는 후보는 같은 담당의 지역(또는 담당 없는 지역)에만 들어감.
  - 지도 탭의 「구역 그리기 → 루트 제안」도 원래대로 본인·미배정 후보만 고름(다른 담당 후보 제외).

## 7차 보완 (2026-11-25) — 구역 루트 여러 날 자동 배분 · 네모 구역 · 다녀간 곳/지역 표시
- **여러 날 자동 배분**: 구역 안 방문 대상이 하루 최대를 넘으면 다음 근무일로 자동으로 나눔(`planDays`, `nextWorkDates`).
  - 우선순위 순으로 (최대 일수 × 하루 최대)까지 고름 → 가까운 순서로 이어서 하루씩 자름 → 날마다 2-opt.
  - 날짜: 시작 날짜부터, 일요일 제외(옵션), 이 담당에게 이미 루트가 있는 날은 건너뜀. 시작 날짜에 루트가 있으면 덮어쓴다고 경고.
  - 이미 다른 날 루트에 들어간 곳은 다시 고르지 않음. 「N일 루트 모두 저장」 = 날마다 `PUT /api/prospect-routes`.
  - `POST /api/prospect-routes/suggest` 응답: `days[]`, `counts`(구역 안·다른 담당·최근 방문·다른 날 예정·완료/중단·대상·배정·남음), `skipped_dates`, `first_date_existing_stops`. 예전 필드(stops 등) = 1일차.
- **네모 구역**(기본, 자유형도 선택 가능): 끌어서 그리고 모서리 ■로 크기, 가운데 ✥로 위치 조절 → 놓을 때마다 다시 제안. 지역·담당 탭의 구역 그리기도 같음(저장된 네모는 다시 조절 가능).
- **지도 표시**: 다녀간 곳 = 검은 테두리(툴팁에 마지막 방문일), 루트 예정 = 검은 점선 테두리, 담당자 화면에서 다른 담당 후보 = 회색 점(이름 없음), 지역 윤곽 = 「지역 표시」(내 지역 빨강, 다른 담당 회색 빗금). municipio·CP 지역은 후보 위치의 볼록 껍질로 윤곽 표시(`convexHull`).
- 마이그레이션 없음.

## 8차 보완 (2026-11-26) — DENUE 데이터 삭제 · 고객개발 관리자(Gabriel) · 오늘 루트 담당자별 보기
- **마이그레이션 0338** (`0338_prospect_managers_purge.sql`) — `prospect_managers` 테이블. Gabriel 계정(이름 또는 login_id 가 gabriel 로 시작하는 활성 사용자가 1명일 때)을 처음 관리자로 넣음.
- **고객개발 관리자**: 디렉터와 같은 권한으로 고객개발 전체(모든 담당 후보·루트·지역·목표·DENUE 가져오기/삭제)를 보고 고침. ERP 화면 권한(pipeline)이 없어도 고객개발 API는 통과. ERP 역할은 바뀌지 않음.
  - 지정·해제: 지역·담당 > 담당자 명단의 「관리자」 체크 → 명단 저장. **디렉터만** 바꿀 수 있음(`PUT /api/prospect-managers`).
  - 참고: 관리자가 직접 방문 녹음(고객상담)까지 하려면 ERP 권한에서 고객상담 화면 권한이 따로 필요.
- **DENUE 데이터 삭제**(DENUE 가져오기 탭 아래): 「주」 기준. ① 작업 기록 없는 후보만(권장 — 방문·고객정보·고객 연결·견적 있는 후보는 남고, 다시 올리면 같은 DENUE id 로 덮어씀) ② 그 주의 DENUE 후보 전부. 「삭제」 입력 + 확인 후 실행, 되돌릴 수 없음. 비게 된 루트도 정리.
  - `GET /api/prospects/purge-preview?cve_ent=`, `POST /api/prospects/purge {cve_ent, scope, confirm:'삭제'}`.
  - 검증: 9,492곳 중 작업 기록 없는 9,489곳 삭제 → CSV 다시 올림 → 9,489곳 새로, 3곳 갱신, 지역 자동 배정 142곳 복원.
- **오늘 루트**: 위에 「예정 루트(30일)」 칩 — 디렉터·관리자는 담당자별로, 날짜별 곳 수·방문 완료 수. 누르면 그 담당자·날짜 루트가 열림(`GET /api/prospect-routes/upcoming`). 지도에서 여러 날 루트를 저장하면 오늘 루트의 담당자·날짜가 그 루트로 맞춰짐.

## 41차 (2026-12-01) — 가공 엑셀의 업체 이름 인식 · 이름 없는 업체 합치기 · 후보 목록 provincia
**원인**: 가공 엑셀(denue_NL_autopartes_talleres_depurado.csv)은 이름 열 머리글이 `Nombre Comercial` — 가져오기가 `nom_estab`/`nombre` 만 읽어서
5,450곳이 모두 「(Sin nombre) 업종 · colonia」로 들어감 → 후보 목록·찾기(luemi)·방문 목록에 이름이 안 보임. 현장에서 못 찾은 담당은 「(Sin nombre — completar)」로 새로 등록하고 체크인.
또 기존 행이 있는 파일을 다시 올리면 UPDATE 에 colonia·address 를 두 번 SET 해서 **재업로드가 500 으로 실패**하던 버그(11-26 부터).

**고친 점**
- `normalizeImportRow`: 머리글을 대소문자·강세·띄어쓰기 무시로 읽음(`normHeader`) + 이름 열 후보 `NAME_KEYS`(nom_estab · Nombre Comercial · Nombre · Nombre del establecimiento …). `named` 표시.
- 재업로드: 「(Sin nombre」로 들어가 있던 후보는 파일의 이름으로 채움 + 그 후보에 연결된 방문(고객상담) 상호도 같이. UPDATE 중복 SET 제거(colonia·address 한 식).
- 엑셀이 CSV(비 UTF-8)로 저장하며 ñ·á 를 「?」로 바꾼 값: municipio·colonia·localidad 는 같은 주·municipio 의 정상 이름(DB+파일)에서 「?」=1~2글자로 하나만 맞으면 되살림(`qmarkFix`, 예 Garc?→García, PARA?O→PARAÍSO). 상호의 「?」는 그대로. 미리보기에 이름 있음/없음 · 채워질 곳 · 「?」 행 수 표시.
- 🔗 합치기: 이름 없는 후보(「(Sin nombre」) 상세 위에 「같은 자리 업체로 합치기」 — 150m 안 이름 있는 후보 + 이름 찾기. `GET /api/prospects/:id/merge-cands?q=` · `POST /api/prospects/:id/merge {into}`:
  방문·루트 정류장·Alta 값(빈 칸만)·견적·담당·연락처·ERP 고객을 대상으로 옮기고 이름 없는 쪽은 `deleted_at`. 오늘 방문 표의 이름 없는 줄에 「🔗 이름 없음 — 눌러서 합치기」.
- 후보 목록: 「provincia (주)」 먼저 고르면 그 주의 municipio 만(가나다순). municipio 를 안 고르면 주 전체로 검색.
- 할 일(운영): DENUE 가져오기에서 같은 depurado 파일을 **다시 업로드** → 이름이 채워짐. 그다음 「(Sin nombre — completar)」 로 체크인한 곳은 합치기.

## 40차 (2026-12-01) — 루트 추정은 사무실 → 1번 방문지부터
- 0360 `prospect_offices`(이름·주소·위도·경도). 목표 탭 「⏱ 추정 기준」 카드 아래 「🏢 출발 사무실」에서 디렉터·관리자가 입력(주소로 찾기 또는 좌표 붙여넣기) → 「기준 저장」(`PUT /api/prospect-settings {route, offices:[…]}` — 보내면 목록 통째로 교체).
- `routeSettings()` 가 `offices` 를 함께 돌려줌. `roadRoute.estimateRoad`: 출발점을 따로 주지 않으면 1번 방문지에서 가장 가까운 사무실을 출발점으로 넣어 도로 거리·시간·연료·유류비 계산(`e.origin`). 여러 날 루트는 날마다 사무실 출발. 지도에서 「시작 위치」를 직접 찍은 경우는 그 위치 그대로. 돌아오는 길은 넣지 않음.
- 표시: 예상 문구에 「🏢 사무실 이름 출발」, 오늘 루트 지도에 🏢 표시. ⛽ 유류비 표도 같은 기준(경로 캐시 키가 바뀌므로 처음 한 번은 근사치 → 다시 열면 도로 거리).
- 사무실을 하나도 안 넣으면 예전처럼 1번 방문지부터.

## 39차 (2026-11-30) — 같은 지역을 여러 담당이(공동 지역) · 「내 고객」 목록
**문제**: 같은 구역(같은 municipio·같은 구역 그림)으로 지역을 두 사람에게 만들면, 후보는 지역 하나(id 가 빠른 쪽)·담당 한 명에게만 붙어서
두 번째 사람의 지역은 후보 0곳 · 지도에서도 「다른 담당」으로 빠졌다.

**바뀐 점**
- 0349: `prospect_territories.member_ids`(대표 담당 외 함께 맡는 담당) · `prospects.territory_ids`(후보를 덮는 모든 지역) · `prospects.team_ids`(그 지역들 담당 합집합).
- `applyTerritories`(지역 저장·삭제·DENUE 가져오기·새 가게 등록 · 서버 시작 15초 뒤 1회): 후보마다 지역·팀을 다시 판정.
  - 팀 1명: 예전처럼 담당 없는 후보를 그 사람에게.
  - 팀 2명 이상(같은 지역을 여럿이 · 또는 겹치는 지역): **공동** — 담당을 미리 정하지 않음. 팀 누구나 지역으로 루트를 짤 수 있고,
    먼저 루트에 넣은 사람의 계획이 되어 다른 팀원 후보에서 빠짐(`others_planned`), 먼저 방문(체크인)한 사람이 담당이 됨(기존 규칙).
  - 새로 공동이 되면: 한 사람이 「배정」만 받아 두고 방문·남은 루트 계획이 없는 후보는 공동으로 풀어 줌(단계는 「배정」 그대로). 진행 중·계획된 건 그대로.
  - 팀이 다시 1명이 되면(지역 삭제·팀원 빼기) 공동 후보는 남은 사람에게.
- 지역·담당 탭: 「함께 맡는 담당」 체크(디렉터·관리자) · 지역 표에 「👥 + 이름」 · 「공동 방문 대상 N곳」. 구역 미리보기에 주황 = 공동(겹침).
- 지도 › 루트 만들기 지역 목록: 팀원이 지역을 함께 보고(`member_ids` 포함), 「👥 함께 맡음」 표시. 오늘 루트 자동 만들기도 공동 후보 포함.
- 마이그레이션 전에도 서버는 예전 방식으로 동작(`hasTeamCols`, 1분마다 다시 확인 → 칸이 생기면 한 번 재판정).

**「내 고객」 탭(오늘 루트 다음)** — `GET /api/prospect-routes/my-list?user=`
- 대상: 내 루트 계획(방문 전, 오늘 이후·날짜 미정 목록) ∪ 내 담당 ∪ 내 지역(공동 포함) 후보.
- 칩: 전체 · 방문 계획됨 · 날짜 정한 계획 · 아직 계획 안 함 · 공동 지역 · 방문함 · 종료. 지역 선택 · 찾기 · 디렉터는 담당자 선택.
- 열: 업체(ERP·우선순위·전화) · 지역 · 주소 · 단계 · 점수 · 방문 계획(날짜/목록, 다른 팀원 계획이면 「OO 계획」) · 최근 방문 · 담당(나/👥 공동/다른 담당) · 「＋루트」(고른 날짜 루트에 추가).
- 파일: migrations/0349_prospect_shared_territory.sql · src/prospectCore.js(teamOf · territoriesFor · teamFor · territoryFor 팀 기준) · src/routes/prospectRoutes.js · refatrix-prospects.html · test/prospects.test.mjs
- 참고: 진척 보드·현황판의 「담당 업체」 수는 여전히 담당(owner) 기준 — 공동 후보는 방문해서 담당이 정해지면 들어감.

## 38차 (2026-11-27) — 방문 결과 단계: 관련 없음(no_relacionado) · 업체 없음(no_existe)
- 방문해 보니 관계없는 제품을 취급하거나 업체가 없을 때 담당이 표시. 메모(선택) + 표시할 때 휴대폰 위치 → `prospect_stage_history.lat/lng/dist_m`(0347).
- 어디서 누르나: 오늘 루트 「다음 방문」 카드의 🚫 업체 없음 · ↪ 관련 없음 / 업체 상세 「단계」 둘째 줄 / 검토 대기 「다음 단계」(이 둘을 고르면 필수 항목 없이 확정 가능).
- 규칙(`prospectCore.js`): 종료 단계 `CLOSED_STAGES = 중단·관련 없음·업체 없음` — 자동 단계 전환·단계 순위(KPI)에서 빠짐. 종료된 업체를 다른 단계로 바꾸는 건 디렉터·관리자만. AI 초안도 `no_relacionado` 를 제안할 수 있음.
- 루트·지도·계획: 중단과 같이 빠진다. 단, 루트 날짜 당일(이후) 표시한 업체는 그 루트에 「표시함」 줄로 남고 계획 대비 방문에 「방문 결과」로 센다(`STOP_KEEP`).
- 오늘 방문: 「관련 없음 · 업체 없음 표시」 표(시각·담당·업체·표시 위치·업체와 거리·메모) · KPI `marked`. 진척 보드 영업사원 표에 「관련 없음·업체 없음」 열. 현황판 단계 합계에도 표시.
- 파일: migrations/0347_prospect_mark_stages.sql · src/prospectCore.js · src/prospectAlta.js · src/routes/prospectRoutes.js · refatrix-prospects.html · test/prospects.test.mjs
- 참고: 마이그레이션 번호 0346 은 pf_vehicles 패치(별도 세션)가 쓰므로 0347.

## 37차 (2026-11-27) — 지도에서 새 가게 등록(ERP·고객개발 목록에 없는 곳)
- 지도 › 루트 만들기 패널 「📍 새 가게 등록」(고객 찾기 아래):
  1. **지도에 찍기**: 「지도에서 위치 찍기」 뒤 클릭, 또는 지도를 **길게 누르기(휴대폰)·오른쪽 클릭(PC)** → 빨간 ＋ 핀(끌어서 입구에 맞춤).
  2. **주소로 찾기**: 주소 입력 → 후보 목록(멕시코 안, 지금 보는 지도 근처 우선) → 고르면 그 자리에 핀.
  - 핀 자리 주소를 자동으로 채움(거리·번호·콜로니아·CP·시, 고칠 수 있음). 상호(필수)·업종·전화.
  3. **루트에 넣기**: 오늘 루트(기본) / 내 방문 목록 중 하나 / 넣지 않음 → 등록 뒤 맨 뒤에 추가(`add-stop`). 디렉터·관리자는 「담당자」로 고른 사람 앞으로 등록·루트.
  4. **중복 막기**: 핀 근처 50m 안 업체 전부, 150m 안 이름 비슷(60점+) 업체를 바로 보여 줌 → 「이 업체 쓰기」(그 업체를 루트에 넣음) 또는 「다른 가게입니다 — 새로 등록」. 서버도 `check_dup` 이면 409 `possible_duplicate`.
  - 등록된 업체 = source 'manual'(직접 등록), 단계 배정, 등록한 담당자(또는 고른 담당자) 배정, 지역(구역) 자동 판정.
- 주소 서비스: 새 `src/geocode.js` — OpenStreetMap Nominatim(키 불필요, `GEOCODE_URL` 로 바꿈, 공개 서버 규칙대로 1.1초 간격 + 캐시). 응답 없으면 「지도에서 직접 찍으세요」 안내.
- API: `GET /api/prospects/geocode?q=&lat=&lng=` · `GET /api/prospects/geocode/reverse?lat=&lng=` · `GET /api/prospects/near-check?lat=&lng=&name=` · `POST /api/prospects` 에 colonia·cp·`check_dup`·`force`(기존 호출 — 하단 📍 고객개발 버튼·현장 새 가게 — 는 그대로).
- 바뀐 파일: 새 `src/geocode.js`·`test/geocode.test.mjs`, `routes/prospectRoutes.js`, `refatrix-prospects.html`. 마이그레이션 없음.
- 검증(PostgreSQL + 주소 서버 흉내): 주소 찾기·찍은 곳 주소·같은 자리 중복 409·force 등록(주소·CP·주·담당·단계)·오늘 루트 추가·하단 📍 버튼 방식 그대로. 테스트 geocode 2/2 · prospects 33/33 · integration_nav 4/4. 화면 확인.

## 36차 (2026-11-27) — 녹음 음성 재생(디렉터 본인만) · 상담 감추기 중단
- **음성 보관**: 지금까지는 받아쓰기 뒤 음성을 지웠음(`CONSULT_KEEP_AUDIO` 기본 꺼짐) → 현장 방문 녹음(빠른 녹음 또는 고객개발 업체 연결 상담)은 음성을 남김(`consultRoutes.keepVisitAudio`). `CONSULT_KEEP_VISIT_AUDIO=0` 이면 예전처럼 폐기. 보관 기간 `PROSPECT_AUDIO_DAYS`(기본 60일) 지나면 음성만 지움(받아쓰기·요약은 남김, 6시간마다 — prospectRoutes 시작 시 sweep). **이 배포 전 녹음은 음성이 이미 없음.**
- **재생: role=director 계정만**(고객개발 관리자 Gabriel·소시오·영업 모두 불가). 「오늘 방문 › 보기」에 「▶ 음성 듣기」(구간이 여러 개면 이어서 재생), 목록 녹음 칸에 🔊.
  - 다른 사람에게는 흔적 없음: 목록·상세 응답에 `audio`/`audio_parts` 칸 자체가 없고, 음성 주소 `GET /api/prospects/activity/:id/audio/:rid/:part` 는 404(없는 주소처럼).
- **상담 감추기 중단**(고객상담 화면): 🔒 감추기 버튼·「숨긴 상담만 보기」 필터 제거. 서버 `POST /api/consults/:id/private` 는 value=true 면 403 `hide_disabled`, 다시 공개(false)는 가능(전부터 있던 500 오류 — `$2` 타입 — 같이 고침). **마이그레이션 0345** 로 남아 있던 숨김 모두 해제.
- 바뀐 파일: `refatrix-api/src/routes/consultRoutes.js`(음성 보관·감추기 막기), `refatrix-consult.html`(버튼·필터), 새 `refatrix-api/migrations/0345_consult_no_private.sql`, `routes/prospectRoutes.js`, `refatrix-prospects.html`, `test/consult_front.test.mjs`(감추기 버튼 테스트 → 「버튼 없음」으로).
- 검증(PostgreSQL): 음성 2구간 녹음 — 디렉터 목록 🔊·상세 audio_parts·재생 200 audio/wav, 작성 영업·Gabriel 은 칸 없음·404. 감추기 true 403 / false 200. 테스트 consult 65/65 · prospects 33/33 · integration_nav 4/4 · roadRoute 3/3. 화면 확인.
- 주의: 음성을 DB 에 남기므로 용량이 늘어남(변환된 ogg 기준 대략 녹음 1시간 ≈ 10MB 안팎). 기간은 `PROSPECT_AUDIO_DAYS` 로 조절.

## 35차 (2026-11-27) — 「오늘 방문」 탭: 그날 체크인·녹음 목록 + 계획 루트 대비 실제(실시간)
- 탭 위치: 오늘 루트 바로 다음(담당자도 보임 — 자기 것만, 디렉터·관리자는 전체/담당자 선택). 날짜 고르기, 오늘이면 **1분마다 자동 새로고침**(화면을 다시 보면 바로 갱신).
- 위 숫자: 체크인 · 녹음 있음/없음 · 계획 대비 방문 · 루트 밖 방문 · 업체 미연결.
- **계획 루트 대비 실제 방문**: 담당자 카드(방문/계획, 진행 막대, 체크인·녹음 수, 루트 밖, 시작·마지막 체크인 시각, 다음 방문) — 카드를 누르면 그 사람만. 지도: 점선·번호 = 계획 루트(초록 = 방문함, 흰 = 아직), 실선·시각 = 실제 체크인 순서(회색 점 = 녹음 없음). 움직인 사람 먼저.
- **체크인·녹음 목록**(최근 것 위): 체크인 시각(몬테레이) · 담당 · 업체(계획 루트/루트 밖/업체 미연결, ERP) · 위치(지도 링크, 업체와 거리, GPS 오차) · 녹음(있음 길이/없음/받아쓰는 중/실패) · 요약 · 검토 상태 · 「보기」.
- 「보기」: 체크인·담당·업체·응대자·위치 + 녹음별 요약·다음 할 일·**받아쓴 전문**(펼치기) + 「검토 · 고객정보 확인」·「업체 상세」. 업체 미연결이면 진척 보드에서 연결하라고 안내.
- 대상: 그날(consult_date) 상담 중 빠른 녹음이거나 업체 연결이거나 위치가 있는 것. 숨긴 상담(private_by)은 그 사람에게만(상담 화면 규칙 그대로).
- API: `GET /api/prospects/activity?date=&user=` · `GET /api/prospects/activity/:consultId`(받아쓰기 전문 — 본인·디렉터·관리자만).
- 바뀐 파일: `routes/prospectRoutes.js`, `refatrix-prospects.html`. 마이그레이션 없음.
- 검증(PostgreSQL): 계획 4곳 중 2곳 방문 + 루트 밖 1 + 미연결 1 → 체크인 4 · 녹음 3 · 계획 2/4 · 루트 밖 2 · 미연결 1, 다른 담당자는 전문 403. 화면 확인.

## 34차 (2026-11-27) — 시각을 몬테레이 기준으로 표시
- 문제: 검토 대기의 방문 시각이 미래로 보임(14:59 인데 18:43). 서버가 주는 UTC 시각(ISO, Z)을 화면에서 문자열로 잘라 써서 6시간 앞섬.
- `mxTime(ts, len)`: `toLocaleString('sv-SE', {timeZone:'America/Mexico_City'})` 로 'YYYY-MM-DD HH:MM'. 적용: 검토 대기 방문 시각 · 업체 상세 이력 · 점수 추이 날짜 · 후보 목록 마지막 활동 · 연결 승인 날짜 · 진척 보드 「연결 안 된 방문」 시각 · DENUE 업로드 시각(서버 at 없을 때).
- 날짜만 쓰는 consult_date(상담 날짜)는 서버가 멕시코 날짜로 저장하므로 그대로.
- 바뀐 파일: `refatrix-prospects.html`.

## 33차 (2026-11-27) — 탭을 사용 순서대로 · (32차 ERP 교차와 한 묶음)
- 탭 순서 = 사용 흐름: **진척 보드 → 목표 → 지역·담당 → 지도 → 오늘 루트** → 검토 대기 → 연결 승인 → 현황판 → 후보 목록 → DENUE 가져오기.
  - 나머지 순서도 흐름(방문 녹음 → AI 초안 검토 → ERP 고객 연결 승인 → 실적·목록 → 데이터 올리기).
  - 담당자에게는 디렉터 전용 탭(목표·연결 승인·DENUE)이 안 보여서: 진척 보드 → 지역·담당 → 지도 → 오늘 루트 → 검토 대기 → 현황판 → 후보 목록.
- 처음 열리는 탭: 디렉터·관리자(PC) = **진척 보드**(전에는 현황판) · 담당자·휴대폰 = 오늘 루트(그대로).
- 바뀐 파일: `refatrix-prospects.html`(탭 순서·첫 탭) — 32차(ERP ↔ 고객개발 정보 교차) 파일과 함께 배포.

## 32차 (2026-11-27) — ERP 고객 ↔ 고객개발 정보 교차
- 문제: ERP 고객을 루트에 넣거나 후보와 연결해도 고객개발 쪽 정보(주소 등)가 비어 있었음. 반대로 고객개발에서 모은 정보는 ERP 로 「복사」 버튼뿐.
- **ERP → 고객개발**(자동, 빈 칸만): 연결된 ERP 고객(customers)의 배송지 한 줄(`ship_address`)을 `parseMxAddress` 로 거리·번호·콜로니아·CP·시·주로 나눔(쉼표 없는 주소, C.P. 앞 끊기, 끝의 주 이름 「… Monterrey NL」, CP 로 주 추정). 전화·구매결정권자(+전화)·이메일(`contact`)·RFC·지점 수, 웹 문의(crm_web_leads)의 도시·주.
  - 후보 기본 정보(address·colonia·cp·municipio·entidad·cve_ent·phone·email) 빈 칸 채움(`syncProspectFromCustomer`): ERP 고객 루트 추가(후보 생성) · 연결 승인 · 후보 상세를 열 때 · 루트 정류장에 주소 없는 ERP 고객이 있을 때.
  - Alta de clientes 양식: 새 출처 **「ERP 고객」**(파란 배지) — 우선순위 AI 초안 > 저장값 > ERP > DENUE (`mergeForReview({erp})`, `prefillFromCustomer`). 질문 항목에서 「확보」로 보이지만 **점수는 검토에서 저장해야** 반영(기존 규칙 그대로).
  - 후보 상세 「기존 고객 연결」 카드에 ERP 고객 정보(배송지·전화·구매결정권자·이메일·RFC·지점 수·고객 유형·ERP 담당).
- **고객개발 → ERP**(디렉터·관리자, 미리보기 후 확인): 「고객개발 정보로 ERP 빈 칸 채우기」 — 저장값(없으면 DENUE·기본 정보)으로 ERP 의 **비어 있는** 배송지·전화·구매결정권자·구매결정권자 전화·이메일·지점 수만 채움(`customerFillFromValues`). **RFC 는 선점 키라 안 건드림**, 이미 값 있는 칸 안 바꿈. 감사 로그 남김. `POST /api/prospects/:id/erp-fill {apply}`.
- 응답: `GET /api/prospects/:id` 에 `erp{…}`.
- 바뀐 파일: `prospectCore.js`, `routes/prospectRoutes.js`, `refatrix-prospects.html`, `test/prospects.test.mjs`. 마이그레이션 없음. ERP 고객 화면(customers)은 손대지 않음.
- 검증(origin/main 7f3f70e 위, PostgreSQL): ERP 고객(주소 한 줄) 루트 추가 → 후보 주소·콜로니아·CP·시·주·전화·메일 채움, 양식 13칸 「ERP 고객」 · 연결 후 ERP 빈 칸 3칸(배송지·전화·구매결정권자) 채움, RFC 그대로 · 담당자는 403. 테스트 prospects 32/32 · integration_nav 4/4 · roadRoute 3/3 · prospects_fuel 3/3. 화면 확인.

## 31차 (2026-11-27) — 오늘 루트: 루트에 없는 고객 찾기 · 첫 방문지 고르기 · 업체마다 녹음
- 「리스트에 없는 가게 방문」 → **「🔎 루트에 없는 고객 찾기」**(빨간 버튼). 이름·ERP 고객번호·RFC 로 찾기:
  - **ERP 고객**(customers) + **전체 고객개발 후보**(DENUE·수동, 전국)에서 같거나 비슷한 이름(`nameScore`). ERP 고객이 이미 후보와 이어져 있으면 한 줄로(ERP 배지). 같음 → ERP → 비슷함 순.
  - 「＋ 넣기」 → 보고 있는 루트(날짜 루트 또는 방문 목록) **맨 뒤**에 추가. 서랍을 닫지 않고 여러 곳 연속 추가.
  - 아무 데도 없으면 아래 「📍 지금 위치로 새 가게 등록 · 녹음」(예전 기능).
- ERP 고객인데 후보가 없으면 후보를 만든다(`prospectForCustomer`): 상호·전화, 담당 = ERP 담당(없으면 방문자), 위치 = 그 고객의 지난 방문(sales_visits·상담) 위치(없으면 위치 없음 → 루트 맨 뒤). **이미 있는 고객이라 고객개발 실적에 넣지 않음**: ERP 상태대로 단계(등록·견적·첫 매출)·점수를 계산하되 그 단계 이력·점수 로그는 지움(기준선) → 첫 방문·첫 매출·점수에 안 잡히고, 이후 체크인은 「방문」으로만 셈.
- 루트 목록 줄마다(방문 전): **🎙 녹음**(그 업체로 바로 체크인·녹음 — 순서와 상관없이) · **여기부터**(그 업체를 첫 방문지로, 나머지는 거기서 가까운 순 2-opt, 이미 방문한 곳은 앞에 그대로, 위치 없는 곳은 맨 뒤) · ✕. 상호를 누르면 상세. ERP 배지 · 「📍 위치 없음」 표시. 위치 없는 업체 길찾기는 이름으로 검색.
- API: `GET /api/prospect-routes/find-customer?q=` · `POST /api/prospect-routes/add-stop {prospect_id | customer_id, date | route_id, user_id}` · `POST /api/prospect-routes/reorder {route_id | date+user_id, first_id}`. `/api/prospects/search` 는 `prospectSearch()` 로 공통화. 루트 정류장 응답에 `customer_id`.
- `nameScore`: 단어 가운데 포함(motoros ⊃ toro)은 85(같음) → 70(비슷).
- 바뀐 파일: `prospectCore.js`, `routes/prospectRoutes.js`, `refatrix-prospects.html`, `test/prospects.test.mjs`. 마이그레이션 없음.
- 검증(origin/main 7ddb9e7 위, PostgreSQL): 「toro」 → ERP 2곳(위치 있음/없음) + 후보 · ERP 고객(매출 있음) 추가 → 후보 생성 단계 첫 매출·점수 100·이력 0·점수 로그 0 · 위치 없는 ERP 고객 맨 뒤 · 여기부터 재정렬. 테스트 prospects 31/31 · integration_nav 4/4 · roadRoute 3/3 · prospects_fuel 3/3. 화면 확인.

## 30차 (2026-11-27) — 진척 보드 「🔗 고객개발에 연결 안 된 방문」
- 문제: Palomino 첫 방문 1건이 진척 보드에 없음. 「첫 방문」은 상담(빠른 녹음)이 후보에 연결되고 단계가 컨택 이상이 돼야 그 후보 담당에게 셈. 그런데 ① 일반 🎙 녹음(📍 고객개발 버튼이 아닌)으로 방문하면 후보에 안 붙고 ② 다른 담당 후보면 연결이 거절(`not_owner`)되는데 둘 다 화면에 알림 없이 상담만 저장됨.
- 진척 보드 맨 위(요약 카드 아래) 노란 카드: 기간(월·주) 안의 빠른 녹음 중 후보 연결 없음 · ERP 고객 아님 · 「고객개발 아님」 표시 안 한 것.
  - 녹음 위치 400m 안 후보 3곳(가까운 순, 거리·담당) 칩 → 누르면 연결.
  - 상호로 찾기(`/api/prospects/search`) → 결과 칩 → 연결.
  - 「고객개발 아님」(기존 고객 방문 등) → 목록에서 숨김(`reviewed_at` 기록, 상담은 그대로).
- 연결은 **녹음한 사람 기준**: 미배정 후보 → 그 사람에게 배정 → 단계 컨택 → 첫 방문·방문 집계(오늘/날짜 미정 루트 정류장 방문 표시 포함). 다른 담당 후보 → 담당자는 거절, 디렉터·관리자는 확인 후 `force` 로 담당을 방문자에게 옮기고 연결(배정 이력 남김).
- API: `GET /api/prospects/unlinked-visits?period=|range=week&user=` · `POST /api/prospects/unlinked-visits/:id/link {prospect_id, force}` · `POST /api/prospects/unlinked-visits/:id/dismiss`. 담당자는 자기 녹음만.
- 바뀐 파일: `routes/prospectRoutes.js`, `refatrix-prospects.html`. 마이그레이션 없음.
- 검증(origin/main 95ee47a 위, PostgreSQL): 미연결 3건 → 근처 후보 연결(22m) · 다른 담당 후보 담당자 거절/디렉터 force · 고객개발 아님 → 담당자 첫 방문 0→2, 남은 미연결 0. 화면 확인.
- 남은 제안: 빠른 녹음 화면에서 연결이 거절될 때(다른 담당 후보) 바로 알림 — `refatrix-consult.html` 은 여러 작업이 함께 고치는 파일이라 이번엔 손대지 않음.

## 29차 (2026-11-27) — 유류비 표 기간을 자유롭게(미래 포함)
- 문제: 표가 「이번 달까지 지난 6개월」만 보여 12월 루트가 안 보임.
- `GET /api/prospect-fuel?unit=&n=&from=` — `from`(월 YYYY-MM · 주 YYYY-MM-DD → 그 주 월요일)부터 n 개. 없으면 기본 = 지난 2개월(주는 3주) + 이번 + 앞으로(월별 6칸 = 9·10·11·12·1·2월 식). 응답 `current`(이번 기간), `from`, `span{first,last,before,after}`(보이는 기간 밖 날짜 있는 루트 수).
  - `fuelPeriodsFrom(from, unit, n)` export.
- 화면: 단위 옆 ◀ ▶(한 칸씩) · 시작 월(주별이면 날짜) 직접 선택 · 「이번 달/주」(기본으로). 이번 기간 빨강 「(이번)」, 미래 기간 파랑 「(예정)」. 보이는 기간 밖에 루트가 있으면 표 아래에 「▶ 뒤쪽(미래) 기간에 날짜 있는 루트 n개」 안내.
- 바뀐 파일: `routes/prospectRoutes.js`, `refatrix-prospects.html`, `test/prospects_fuel.test.mjs`. 마이그레이션 없음.
- 검증(origin/main 2350dd3 위): prospects_fuel 3/3(PostgreSQL · 다음 달 루트가 그 달 칸에) · integration_nav 4/4 · prospects 30/30 · roadRoute 3/3, 화면(2026-12 예정 칸).

## 28차 (2026-11-27) — 유류비 표에 「📋 날짜 미정 목록」 칸
- 문제: Oscar 가 지도에서 루트 5개 이상을 만들었는데 ⛽ 담당별 유류비 예산 합계에 안 보임 → 지도에서 짠 루트는 날짜 미정 방문 목록으로 저장되고, 표는 날짜 있는 루트만 셌음.
- `GET /api/prospect-fuel`: 날짜 미정 목록(route_date NULL, 정류장 있는 것)도 셈 — 담당별 `undated`·`dated`·`total`(= dated + undated), 전체 `undated`·`dated`·`total`.
- 화면: 월·주 칸 뒤에 「📋 날짜 미정 목록」 칸(연노랑), 합계 = 날짜 있는 루트 + 날짜 미정, 평균/월·주 = 날짜 있는 루트 기준. 날짜를 고르면 그 달·주 칸으로 옮겨 감. 엑셀에도 날짜 미정 열.
- 바뀐 파일: `routes/prospectRoutes.js`, `refatrix-prospects.html`, `test/prospects_fuel.test.mjs`. 마이그레이션 없음.
- 검증(origin/main f864f7f 위): prospects_fuel 2/2(PostgreSQL) · integration_nav 4/4 · prospects 30/30 · roadRoute 3/3, 화면 확인.

## 27차 (2026-11-27) — 덮어쓰기로 사라진 기능 복구: 연료비·유류비 예산·leadassign 메뉴
- 원인: 다른 작업(HANDOVER_2026-11-26b_prospect_fuel_budget · HANDOVER_2026-11-26_leadassign_grant_daycheck)이 origin 에 올린 변경을, 이 작업의 zip(예전 기준 파일로 만든 전체 파일)이 덮어씀.
  - 사라졌던 것: ① 목표 › 루트 추정 기준의 **연료비(페소/L)** 입력, 루트 예상의 **유류비 예산** 표시(고객개발_24) ② **⛽ 담당별 유류비 예산 합계** 표 · `GET /api/prospect-fuel` · `fuelPeriods`(고객개발_27 21:57) ③ `refatrix-nav.js` 의 `leadassign:'__socio_or__leadassign'`·metaleads 의 `leadassign`(Emmanuel·marketing 「영업 할당·실적」 메뉴), nav 캐시 마커 20261126fu.
- 복구: 원래 코드 그대로 되살리고, 그 뒤 바뀐 것에 맞춤 — 유류비 = 필요 연료 × 연료비, 거리는 **실제 도로 주행 거리**(캐시 없으면 근사치 · 유류비 표 주석에 근사 루트 수 표시). 기준 저장 직후 유류비 표 다시 계산.
- nav.js · consult.html 은 고객개발_24 판과 똑같음(diff 0).
- 재발 방지: 이제 이 작업은 **origin/main 최신 위에서** 만들고, zip 에는 **origin 과 다른 파일만** 넣음. 덮어쓰기 전 `git diff --stat` 로 바뀌는 파일만 확인.
- 검증(origin/main e047466 + 이 변경): integration_nav 4/4 · prospects 30/30 · roadRoute 3/3 · prospects_fuel 2/2(PostgreSQL), 화면(연료비 24.89 저장 → 표 즉시 반영).
- 마이그레이션 없음(연료비는 prospect_settings 에 저장할 때 들어감 — 이전에 저장한 값이 DB 에 남아 있으면 그대로 나옴).

## 26차 보완 (2026-11-27) — 지도 › 루트 만들기 › 🔎 고객 찾기
- 루트 만들기 패널 맨 위 검색창. 업체 이름을 넣으면(입력 멈춘 뒤 0.35초 또는 Enter) 전국에서 같거나 비슷한 이름을 찾아 목록 + 지도에 주황 번호 핀으로 표시, 결과 전체가 보이게 지도 맞춤.
  - 목록 줄: 「같음」(같은 이름이거나 그대로 포함) 또는 「비슷 n%」, colonia·municipio·주, 단계, 담당, ERP 고객 여부. 줄/핀을 누르면 그 위치로 확대(줌 17)하고 검은 핀으로 강조. › 는 후보 상세.
  - 「📋 내 지역에서」 모드에서 그 업체가 고른 지역의 방문 대상이면 「여기서 시작」 버튼 → 그 업체를 시작점으로 루트 제안.
- `GET /api/prospects/search?q=&limit=20` — 상호(nom_estab)·법인명(raz_social) 대상, 악센트·대소문자 무시. SQL 로 단어(및 4글자 이상 단어의 앞 세 글자) 포함 후보를 최대 3000개 거른 뒤 `nameScore` 로 점수: 완전 일치 100 · 앞부분 92 · 포함 85 · 단어 모두 포함 78 · 그 밖은 단어별/전체 글자쌍 유사도(오타 허용). 45점 이상만.
  - 담당자: 다른 담당 후보도 위치·이름은 보이지만 상세는 못 엶(`others:true`, 법인명 숨김).
- 마이그레이션 없음. 바뀐 파일: `prospectCore.js`(nameScore·nameTokens), `routes/prospectRoutes.js`, `refatrix-prospects.html`, 테스트 1개 추가.

## 25차 보완 (2026-11-27) — 주(州) 선택 없애고 전국 지도
- 상단 「주」 선택 삭제. 진척 보드·현황판·후보 목록·지도 모두 기본이 전국(`ent()` 는 항상 빈 값).
- 지도: 줌 9 이하(여러 주가 보일 만큼 멀리)에서는 `GET /api/prospects/map?z=` 가 핀 대신 격자 묶음 `clusters [{lat,lng,n,free,ent}]` 를 돌려줌(셀 = 90/2^z 도, 최대 4°). 화면에서 60px 안에 겹치는 묶음은 합쳐서 숫자 원으로 표시, 누르면 그 자리로 +3 확대. 줌 10 이상은 기존처럼 핀(단계·업종·우선순위 필터는 묶음에도 적용).
- 후보 목록 municipio 필터: 전국 목록, 「Mérida · Yucatán (80)」처럼 주 이름 함께. 값은 `cve_ent|municipio`(같은 이름 municipio 구분) — 서버가 둘 다 받음.
- `GET /api/prospects/municipios`: cve_ent 없으면 전국(`cve_ent, entidad` 포함).
- 주 자동 판정(화면에서 안 고름)
  - 지역 저장: 구역 → 구역 안 후보가 가장 많은 주, municipio → 고른 municipio의 주(한 지역에 여러 주 섞으면 화면에서 막음), 우편번호 → 앞 두 자리.
  - 현장 신규 업체 등록: 가장 가까운 기존 후보의 주(±0.5°).
- 마이그레이션 없음. 바뀐 파일: `routes/prospectRoutes.js`, `refatrix-prospects.html`.

## 24차 보완 (2026-11-27) — DENUE 업로드 주(州) 코드 누락 수정 (Mérida/유카탄 목록 안 보임)
- 원인(운영 데이터 확인): 2026-11-26 17:07 업로드 `Refaccionarias_DENUE_Yucatan_formato_NL_DEPURADO.csv`(batch 7) 507행이 `cve_ent`·`entidad` 비어 저장됨. 파일을 NL 양식으로 다듬으면서 cve_ent/clee 열이 없었고, 가져오기는 그 두 열로만 주를 판정했음 → 화면 「주」 선택에 유카탄이 없고, 목록·지도·현황판이 주 코드로 걸러져 안 보임.
  - 같은 날 NL 파일에서 1행(Salinas Victoria, CP 65510)이 주 13(Hidalgo)으로 들어가 있었음(파일 오류).
- 가져오기(`normalizeImportRow` → `stateOf`): 주 코드 판정 순서 = cve_ent(cve_entidad) → clee 앞 두 자리 → 주 이름(entidad/estado/nom_ent, 악센트·대소문자 무시) → **우편번호 앞 두 자리(SEPOMEX)**. 주 이름은 표준 표기로 통일(예: YUCATAN → Yucatán). 한 자리 코드(9)는 09로.
  - 이미 있는 행을 다시 올리면 비어 있던 cve_ent 도 채움.
  - 미리보기·결과에 `no_state`(주를 끝내 못 정한 행 수) 경고.
- **마이그레이션 0343** (`0343_prospect_state_fill.sql`): cve_ent 빈 행을 주 이름 → 우편번호로 채움 · 주 이름 없이 코드가 우편번호와 안 맞는 행 바로잡음 · 주 이름 표준화 · 업로드 기록(`cve_ents`) 재계산. 재실행 안전.
  - 운영 예상 결과: 유카탄 507곳 → 31 Yucatán, Salinas Victoria 1곳 → 19 Nuevo León.
- 바뀐 파일: `prospectCore.js`, `routes/prospectRoutes.js`, `refatrix-prospects.html`, 새 마이그레이션 0343.

## 23차 보완 (2026-11-27) — 담당자 루트 짜기: 내 지역 목록 → 지도 → 시작 업체 → 최적 순서
- 지도 화면 오른쪽 패널을 「루트 만들기」로 바꾸고 모드 두 개: **📋 내 지역에서**(기본) · ▭ 구역 그리기(기존).
- 내 지역에서 절차
  1. 담당자 본인에게 정해진 지역이 목록으로 나옴(디렉터·관리자는 담당자 선택). 줄마다 남은 방문 · 내 목록 · 최근 방문 · 전체 수, 🔍 로 지도 이동.
  2. 지역에 체크하면 지도에 지역 윤곽과 방문 대상(빨간 점)만 표시. 일반 핀은 그동안 숨김. 회색 = 다른 담당·최근 방문·중단 등, 파랑 = 이미 내 목록.
  3. 지도에서 **처음 방문할 업체(빨간 점)** 를 누르면(또는 「📍 내 현재 위치에서 시작」) 그곳이 코스 1의 1번. 그 위치에서 가까운 곳부터 이어 코스를 채우고(코스당 최대 방문 × 최대 코스 수), 코스마다 2-opt 로 최단 순서. 다른 점을 누르면 시작점이 바뀌어 바로 다시 짬.
  4. 「방문 목록에 저장」 → 기존과 같이 날짜 미정 방문 목록, 날짜는 「오늘 루트」에서 본인이 고름.
- API
  - `GET /api/prospect-routes/my-territories?user=` — 지역 목록 + `total, todo, planned, visited, closed, others`, `outline`.
  - `GET /api/prospect-routes/territory-cands?ids=1,2&user=&skip=7|0&unas=1|0` — 후보 핀(`why=null` 이 방문 대상). 담당자는 자기 지역만(403 `not_your_territory`).
  - `POST /api/prospect-routes/suggest` 에 `territory_ids`(polygon 대신), `start_prospect_id` 추가. 응답에 `start_prospect_id`, `territory_ids`, `name_hint`(지역 이름).
  - 빼는 기준은 구역 그리기와 동일(`whyOut` 공통 함수로 정리).
- `planDays(..., { firstId })`: 시작 업체 고정 + 가까운 순 채우기(시작점 없으면 기존대로 우선순위 순).
- 마이그레이션 없음. 바뀐 파일: `prospectCore.js`, `routes/prospectRoutes.js`, `refatrix-prospects.html`, 테스트 1개 추가.

## 22차 보완 (2026-11-26) — 실제 도로 주행 거리로 추정
- 이동 거리를 **실제 도로를 따라 달리는 거리**로 바꿈. OSRM(OpenStreetMap 도로망) `route` API, 키 불필요.
  - 새 모듈 `src/roadRoute.js`: `roadDistance(points)` → `{km, osrm_min, path}` · `estimateRoad(stops, settings, start, opts)`.
  - 서버: 환경변수 `OSRM_URL`(기본 `https://router.project-osrm.org` 공개 서버). 자체·유료 OSRM으로 바꾸려면 이 값만 설정. 공개 서버일 때는 호출 간격 `OSRM_MIN_GAP_MS`(기본 300ms).
  - 좌표 80개씩 나눠 보내 합산. 결과는 메모리 + **마이그레이션 0342** `prospect_road_cache`(좌표열 해시 → km·경로선)에 저장 → 같은 순서는 다시 부르지 않음.
  - 서버 응답이 없으면(6초 제한) 그 요청만 기존 근사치(직선 × 도로 보정)로 계산하고 `source:'approx'`, 화면에 「≈」 표시. 실패 후 1분간은 바로 근사치(화면이 느려지지 않게).
- 이동 시간 = 도로 거리 ÷ 시내 평균 속도(신호·정체 포함). 「도로 보정」 값은 이제 계산 실패 때만 쓰임.
- 지도 구역 제안 코스선과 오늘 루트 지도선이 **실제 도로를 따라** 그려짐(`estimate.path`).
- 방문 목록 화면은 캐시된 값만 바로 보여 주고(목록이 길어도 느려지지 않게), 없는 것은 뒤에서 계산. 목록 저장·정류장 수정 직후에도 뒤에서 미리 계산.
- 응답 `estimate`에 `source`('road'|'approx'), `path`(목록 응답에서는 생략) 추가.
- 테스트 `test/roadRoute.test.mjs`(OSRM 응답 흉내: 합산·분할·캐시·실패 시 근사).
- 바뀐 파일: 새 `src/roadRoute.js`, `prospectCore.js`, `routes/prospectRoutes.js`, `refatrix-prospects.html`, 새 마이그레이션 0342.
- 운영 확인: 배포 후 서버에서 `curl "https://router.project-osrm.org/route/v1/driving/-100.31,25.67;-100.30,25.68?overview=false"` 가 `"code":"Ok"` 를 주면 정상.

## 21차 보완 (2026-11-26) — 루트 소요시간·필요 연료 추정
- **마이그레이션 0341** (`0341_prospect_settings.sql`) — `prospect_settings`: 업체당 상담 시간(기본 20분) · 연비 km/L(기본 10) · 시내 평균 속도(기본 22km/h) · 도로 보정(직선거리 × 1.3).
- 목표 화면 「⏱ 루트 소요시간·연료 추정 기준」에서 디렉터·관리자가 입력(`GET|PUT /api/prospect-settings`).
- 추정(`estimateRoute`): 거리 = 정류장 사이 직선거리 × 도로 보정 · 이동 = 거리 ÷ 속도 · 상담 = 곳 수 × 상담 시간 · **총 소요 = 이동 + 상담** · **연료 = 거리 ÷ 연비**.
  - 지도 구역 제안: 코스마다 「총 4시간 3분 = 이동 … + 상담 12곳 × 20분 · 연료 약 …L」, 코스 합계.
  - 오늘 루트·방문 목록 보기: 「⏱ 예상 …」. 방문 목록 줄: 「약 4시간 10분 · 3.8km · 연료 0.3L」.
  - 응답: 루트·목록 `estimate {km, drive_min, visit_min, total_min, fuel_l, settings}`, 제안 `days[].estimate`.
- 바뀐 파일: `prospectCore.js`, `routes/prospectRoutes.js`, `refatrix-prospects.html`, 새 마이그레이션 0341.

## 20차 보완 (2026-11-26) — 지역 이름 바꾸기
- 지역·담당 표의 지역 이름 옆 ✏ → 그 자리에서 입력 → Enter/저장(Esc/취소). 구역·담당·후보 배정은 그대로, 이름만 바뀜.
- 디렉터·관리자는 모든 지역, 담당자는 자기 지역만. `PATCH /api/prospect-territories/:id/name {name}`.
- 마이그레이션 없음. 바뀐 파일: `routes/prospectRoutes.js`, `refatrix-prospects.html`.

## 19차 보완 (2026-11-26) — 업로드 파일 이름·시각 표시
- 업로드 목록: 「업로드 파일 이름」 · 「올린 시각(멕시코 시간)」 — 서버가 America/Mexico_City 로 변환(`at`). 파일 이름 기록 전에 올린 후보는 「이전 업로드(파일 이름 기록 전)」 + 그 후보들이 들어온 첫 시각 ~ 마지막 시각 · 올린 사람.
- 가져오기 결과에 「📄 파일 이름 · 시각 업로드」.
- 후보 상세 「정보」에 「업로드: 파일 이름 · 시각 · 판」(`GET /api/prospects/:id` 의 `prospect.upload`).
- 마이그레이션 없음. 바뀐 파일: `routes/prospectRoutes.js`, `refatrix-prospects.html`.

## 18차 보완 (2026-11-26) — DENUE 업로드 파일별 삭제 · 스페인어 글자(municipio) 깨짐 해결
- **마이그레이션 0340** (`0340_prospect_import_batches.sql`) — `prospect_import_batches`(업로드 파일 기록), `prospects.import_batch_id`. 예전에 「GarcÃ­a」처럼 깨져 들어간 글자는 이 마이그레이션이 되살림.
- **업로드 파일별 삭제**: DENUE 가져오기 아래 「기존 DENUE 데이터 삭제」에 업로드 파일 목록(파일 이름 · 올린 때 · 판 · 주 · 넣음/갱신 · 남은 후보 · 작업 기록 없음). 파일을 골라 「작업 기록 없는 후보만」 또는 「이 파일의 후보 전부」 삭제. 파일 기록 기능 전에 올린 후보는 「이전 업로드(파일 기록 없음)」 한 줄로(주별). 후보가 다 지워지면 업로드 기록도 지움.
  - `GET /api/prospects/import/batches`, `GET /api/prospects/purge-preview?batch=<id>|legacy&cve_ent=`, `POST /api/prospects/purge {batch, cve_ent, scope, confirm}`. 가져오기는 첫 묶음에서 batch 를 만들고 나머지 묶음은 같은 `batch_id`.
  - 후보는 처음 넣은 파일에 속함(다른 파일로 갱신돼도 그대로).
- **municipio 스페인어 표기 오류**: 원인 = INEGI DENUE 원본 CSV 는 Latin-1(Windows-1252)인데 UTF-8 로 읽어 García → Garc�a 로 깨짐 → 지역·필터 이름이 맞지 않음.
  - 화면이 파일을 UTF-8 로 읽어 보고 안 되면 Windows-1252 로 다시 읽음(읽은 인코딩 표시).
  - 서버도 「Ã­」 형태 깨짐을 되살리고(`fixSpanish`), 깨진 행이 남으면 미리보기에 경고. 이미 깨져 들어간 값은 같은 DENUE id 로 다시 올리면 새 값으로 고쳐짐.
- 바뀐 파일: `prospectCore.js`, `routes/prospectRoutes.js`, `refatrix-prospects.html`, 새 마이그레이션 0340.

## 17차 보완 (2026-11-26) — 지도 상단 = 전체 합계 목표와 진척(담당자 선택 시 개인)
- 지도 상단 「🎯 목표와 진척」: 디렉터·관리자는 기본 **전체 직원 합계**, 선택 상자로 담당자 한 명을 고르면 그 사람(영업사원은 본인만).
- 카드 5개: ① 목표 수량(첫 방문) ② 계획한 수량(완료+예정, 지금 그린 구역 미리 더함, 목표 대비 부족분) ③ 방문한 수량(중단 제외) ④ 견적 발행 / 견적 목표 ⑤ 매출 실적 / 매출 목표(신규 고객, IVA 제외).
  - 첫 방문 진행 속도(오늘까지 해야 할 수 대비)·놓친 계획·지워진 목표는 제목 줄에.
  - 전체 = `plan-status` 전원 합 + 현황판 KPI 합 · 개인 = 그 사람 행.
- 현황판 표의 줄을 누르면 그 담당자가 선택된 지도 화면으로.
- 마이그레이션 없음. 바뀐 파일: `refatrix-prospects.html`.

## 16차 보완 (2026-11-26) — 🎯 목표 대비 방문 계획(지도 상단 개인 목표 카드 · 담당자별 점검표)
- **지도 상단 카드**(고른 담당자 기준, 영업사원은 본인): 「첫 방문 목표」 = **계획 N / 목표 T** + 막대(초록 완료 · 빨강 계획 · 빗금 지금 그린 구역).
  - 구역을 그리면 저장 전에 「지금 구역 +n」이 바로 더해져 보이고, 「n곳 더 계획 필요 / 목표만큼 계획됨」 표시.
  - 옆 카드: 오늘까지 했어야 할 첫 방문(근무일 월~금 비례, 속도 순조/조금 느림/부족) · 이번 주 날짜 정한 방문 · 놓친 계획(지난 날짜인데 안 간 곳) · 지워진 목표 · 그 외 개인 목표(정보 확보·견적·첫 매출·개발 점수 실적/목표).
- **계산**(`GET /api/prospect-routes/plan-status?period&user`, `planStatus()`):
  - 완료 = 그 달 그 사람이 처음 체크인한 업체 중 **중단이 아닌 곳**. 방문해 보니 문 닫음·업종 아님 등으로 **중단하면 완료에서 빠지고 「지워진 목표」로** — 그만큼 다시 계획해야 함.
  - 계획 = 오늘 이후 날짜 루트 + 날짜 미정 방문 목록의 아직 안 간 곳(중단·첫 매출·이미 방문한 곳 제외, 중복 제거).
  - 계획률 = (완료 + 계획) ÷ 목표 · 더 계획 필요 = 목표 − 완료 − 계획.
- **현황판 「🎯 목표 대비 방문 계획」 표**(디렉터·관리자: 영업 담당자 전원 / 담당자: 본인): 목표 · 완료 · 계획(날짜/미정) · 계획률 막대 · 더 계획 필요 · 진행 속도 · 이번 주 일정 · 놓친 계획 · 지워진 목표. 줄을 누르면 그 담당자의 지도 화면.
- 마이그레이션 없음. 바뀐 파일: `prospectCore.js`, `routes/prospectRoutes.js`, `refatrix-prospects.html`.

## 15차 보완 (2026-11-26) — 목표 지표 정리 · 매출 금액 동률 배분 · 질문별 정보 점수
- 목표 지표에서 「방문(체크인)」 삭제 → **「첫 방문」 하나로 통일**(같은 뜻). `METRICS` = 첫 방문·정보 확보·견적 제출·첫 매출·첫 매출 금액·개발 점수. 진척 보드의 목표 점선·담당자 표, 현황판 카드·담당자 표도 첫 방문 기준.
- **첫 매출 금액은 할당률을 쓰지 않고 동률 배분**: 할당률이 있는 담당자 수로 똑같이 나눔(예 15만 ÷ 2명 = 각 7.5만). 다른 지표는 할당률 그대로.
- **질문마다 정보 점수 표시**(`fieldPoints()` · `GET /api/prospects/:id/questions` 의 `points`): 정보 최대 60점 × 섹션 가중치 ÷ 섹션 안 질문 수. 예) 기본정보 12점 ÷ 12개 = 각 1점, 잠재성 15점 ÷ 4 = 약 3.8점, 경쟁사는 브랜드 1개분(항목당 1.8점).
  - 점수는 검토·저장된 답만 반영 — 저장된 답은 초록 「+n점」, DENUE·AI 초안은 「n점 · 저장 시」, 모르는 것은 「n점」. 섹션 제목에 「최대 n점」. 휴대폰 녹음 화면의 「물어볼 것」에도 표시.
- 마이그레이션 없음. 바뀐 파일: `prospectCore.js`, `routes/prospectRoutes.js`, `refatrix-prospects.html`, `refatrix-consult.html`.

## 14차 보완 (2026-11-26) — 검토 대기 삭제
- 「검토 대기」 표: 줄마다 ✕, 체크박스(전체 선택) + [검토 대기에서 빼기] / [🗑 방문 기록까지 삭제].
  - **검토 대기에서 빼기**: `review_status`만 비움 — 방문·녹음·AI 요약은 그대로(고객상담 표에 남음), 양식은 저장 안 됨.
  - **방문 기록까지 삭제**: 후보 연결·루트 방문 표시 해제 후 고객상담 기록 소프트 삭제(짝 방문 기록도 정리), 점수 다시 계산. 되돌릴 수 없음.
  - 담당자는 자기 방문만, 디렉터·관리자는 전부. `POST /api/prospects/reviews/delete {consult_ids, mode: dismiss|delete}`.
- 마이그레이션 없음. 바뀐 파일: `routes/prospectRoutes.js`, `refatrix-prospects.html`.

## 13차 보완 (2026-11-26) — 🗑 루트 일괄 정리(디렉터·관리자)
- 「오늘 루트」의 [🗑 루트 일괄 정리]: 담당자(전체/한 명) · 기간(시작일~종료일, 기본 오늘부터 끝까지) · 날짜 미정 방문 목록 포함 여부 선택 → 대상 수 미리보기 → 확인 단어 입력 후 실행.
  - **지우기**: 방문 전 업체를 모두 빼고 빈 루트 삭제. 체크인한 방문 기록이 있는 루트·정류장은 남김. (확인 단어 「삭제」)
  - **날짜만 빼기**: 루트를 방문 목록(날짜 미정)으로 돌림 — 담당자가 날짜를 다시 고름. 이미 방문한 곳이 있는 루트는 그대로. (확인 단어 「확인」)
  - `POST /api/prospect-routes/bulk-preview`, `POST /api/prospect-routes/bulk-delete {user_id, from, to, include_plans, mode, confirm}` — 디렉터·고객개발 관리자만.
- 마이그레이션 없음. 바뀐 파일: `routes/prospectRoutes.js`, `refatrix-prospects.html`.

## 12차 보완 (2026-11-26) — ❓ 고객별 질문 항목과 답 보기
- Alta 양식 59개 항목마다 **방문 때 물어볼 질문**(한국어·스페인어)을 붙임: `altaClientesForm.js` 의 `QUESTIONS`, `SECTION_KO` → `ALTA_FIELDS[].q_ko / q_es / section_ko`.
- `GET /api/prospects/:id/questions` — 항목 + 지금까지의 답(저장됨 > 검토 전 AI 초안 > DENUE) + 확보 수(세금계산서 정보 제외).
- 화면:
  - 후보 상세(드로어) 「❓ 질문 항목 · 확보 n / 48」 — [아직 모르는 것] / [전체 · 답 보기], 답마다 출처(저장됨 · AI 초안 · DENUE), [✏ 답 입력·수정] = 검토 양식(녹음 없이도 입력 가능).
  - 오늘 루트 「다음 방문」 카드에 [❓ 물어볼 것 (질문 항목)].
  - 📍 고객개발 방문 녹음 화면: [❓ 물어볼 것 · 미확보 n ▼] (기본 접힘 — 녹음 버튼이 밀리지 않게), 펼치면 아직 모르는 질문만, 사용자 언어로.
- 마이그레이션 없음. 바뀐 파일: `altaClientesForm.js`, `routes/prospectRoutes.js`, `refatrix-prospects.html`, `refatrix-consult.html`.

## 11차 보완 (2026-11-26) — 루트는 먼저 짜고 날짜는 본인이 고른다 · 다른 사람 지정 고객 제외
- **마이그레이션 0339** (`0339_prospect_route_plans.sql`) — `prospect_routes.route_date` NULL 허용(= 방문 목록·날짜 미정), `name` 추가.
- **지도 구역 → 방문 목록**: 날짜를 자동으로 정하지 않음. 하루치씩 「코스 1…N」으로 나눠 제안 → 저장하면 날짜 미정 **방문 목록** N개(이름 = 구역의 대표 colonia + 날짜, 바꿀 수 있음).
  - `POST /api/prospect-routes/plans {user_id, name, days:[{prospect_ids}]}`.
- **날짜 고르기(오늘 루트 화면)**: 방문 목록마다 [오늘] 또는 날짜 선택 → 그날의 루트가 됨. 그날 이미 루트가 있으면 뒤에 합침. **토·일요일은 고를 수 없음**, 지난 날짜도 안 됨. 날짜 루트는 「날짜 빼기 → 방문 목록으로」로 되돌림. 목록 보기·정류장 빼기(✕)·목록 지우기.
  - `GET /api/prospect-routes/plans`, `GET|PATCH|DELETE /api/prospect-routes/by-id/:id` ({date|null, name}), `PUT /api/prospect-routes/by-id/:id/stops`.
  - 방문 목록에 있는 업체를 체크인하면 그 목록의 정류장도 방문 처리.
- **다른 사람이 지정한 고객은 빼고 그림**: 다른 담당이 맡은 후보 · 다른 담당 지역 안 후보(미배정이라도) · 다른 사람의 루트/방문 목록에 들어간 후보 → 제외하고 지도에 회색 ×. 내 목록에 이미 있는 곳도 중복으로 넣지 않음.
- 오늘 루트를 열 때 자동으로 만드는 기능(10차)은 뺌 — 「내 지역에서 이 날 루트 만들기」 버튼은 남김(본인이 누를 때만, 토·일 불가).

## 10차 보완 (2026-11-26) — 지역 → 오늘 루트 자동 만들기
- 증상: 지역(구역)을 담당자에게 정해도 「오늘 루트」가 비어 있음 — 지역은 후보를 **배정**만 하고, 날짜별 루트는 따로 만들어야 했음.
- 이제 영업사원이 「오늘 루트」를 열었는데 비어 있으면 **맡은 후보로 오늘 루트를 자동으로 만듦**(하루 한 번 — 일부러 지운 뒤에는 다시 만들지 않음).
  - 지금 위치(허용 시) 또는 우선순위 가장 높은 후보를 기준으로 가까운 곳끼리 12곳(우선순위·잠재성 A/B 가산) → 이동 순서 최적화(`pickDayRoute`).
  - 제외: 첫 매출·중단, 최근 7일 방문, 다른 날 루트에 이미 들어간 곳.
  - 비어 있는 날짜·디렉터 화면에는 「📍 ○○ 지역에서 루트 자동으로 만들기」 버튼. 맡은 후보가 없거나 갈 곳이 없으면 이유를 표시.
  - `POST /api/prospect-routes/auto {date, user_id, start_lat, start_lng, max_stops, force}` — 이미 루트가 있으면 그대로 둠.
- 마이그레이션 없음. 바뀐 파일: `prospectCore.js`, `routes/prospectRoutes.js`, `refatrix-prospects.html`.

## 9차 보완 (2026-11-26, 디렉터 수정 지시 반영) — 📍 고객개발 버튼 · 빠른 녹음 화면 언어 고정
- **🎙 녹음은 예전 그대로**(고객개발 자동 연결 안 함). 대신 하단 탭바에 **📍 고객개발** 원형 버튼을 🎙 옆에 추가.
  - 누르면 시트: 지금 위치 250m 안 고객개발 후보(★ = 오늘 루트, 가까운 순) → 가게를 누르면 체크인 + 녹음 바로 시작(`#quick=1&prospect=…`).
  - 「＋ 리스트에 없는 가게」 → 업종 한 번 탭 = 지금 위치로 새 후보를 만들고 녹음. 「🗺 오늘 루트 · 지도」 = 고객개발 화면.
  - 영업활동 권한(고객상담 녹음 가능)이 있는 사람에게만 🎙·📍 표시. 둘이 들어가면 일반 탭은 3개.
  - 녹음 화면에는 「🧭 고객개발 방문 — 업체명」만 표시(📍·루트 체크인으로 들어온 경우).
  - 서버: `GET /api/prospects/nearby` (시트용), `PATCH /api/consults/:id {prospect_id}`(연결 변경·해제 — 지금 화면에서는 안 씀, 남겨 둠).
- **빠른 녹음 화면 언어 고정**: 녹음 중 1초마다 바뀌는 글자를 브라우저 자동번역이 계속 다시 번역해서 화면이 흔들리던 문제.
  - 빠른 녹음 화면은 자동번역을 끔(`<html translate="no">` + `meta google notranslate`, head 에서 바로).
  - 화면 글자는 사용자 언어로 고정: `users.lang`(사용자 관리의 언어 ko|es) → 없으면 역할(디렉터·재무·소시오 = 한국어, 그 외 = 스페인어). 상단 [ES · 한] 버튼으로 바꾸면 그 기기에 저장(`rfx_lang_quick`).
  - 스페인어 문구는 화면 안에서 직접 치환(새로 그려지는 글자도 즉시) — 번역기 깜빡임 없음. 메뉴·하단 탭도 스페인어.
  - 로그인·토큰 갱신 응답에 `user.lang` 추가, `GET /api/auth/me` 추가(예전 세션도 언어를 받아 맞춤).
- 바뀐 기존 파일: `refatrix-consult.html`, `refatrix-nav.js`(v=20261126dv), `refatrix-api/src/routes/consultRoutes.js`, `refatrix-api/src/routes/authRoutes.js`. 마이그레이션 없음.

## 8차 보완 (2026-11-26) — DENUE 데이터 삭제 · 고객개발 관리자(Gabriel) · 오늘 루트 담당자별 보기
- **마이그레이션 0338** (`0338_prospect_managers_purge.sql`) — `prospect_managers` 테이블. Gabriel 계정(이름 또는 login_id 가 gabriel 로 시작하는 활성 사용자가 1명일 때)을 처음 관리자로 넣음.
- **고객개발 관리자**: 디렉터와 같은 권한으로 고객개발 전체(모든 담당 후보·루트·지역·목표·DENUE 가져오기/삭제)를 보고 고침. ERP 화면 권한(pipeline)이 없어도 고객개발 API는 통과. ERP 역할은 바뀌지 않음.
  - 지정·해제: 지역·담당 > 담당자 명단의 「관리자」 체크 → 명단 저장. **디렉터만** 바꿀 수 있음(`PUT /api/prospect-managers`).
  - 참고: 관리자가 직접 방문 녹음(고객상담)까지 하려면 ERP 권한에서 고객상담 화면 권한이 따로 필요.
- **DENUE 데이터 삭제**(DENUE 가져오기 탭 아래): 「주」 기준. ① 작업 기록 없는 후보만(권장 — 방문·고객정보·고객 연결·견적 있는 후보는 남고, 다시 올리면 같은 DENUE id 로 덮어씀) ② 그 주의 DENUE 후보 전부. 「삭제」 입력 + 확인 후 실행, 되돌릴 수 없음. 비게 된 루트도 정리.
  - `GET /api/prospects/purge-preview?cve_ent=`, `POST /api/prospects/purge {cve_ent, scope, confirm:'삭제'}`.
  - 검증: 9,492곳 중 작업 기록 없는 9,489곳 삭제 → CSV 다시 올림 → 9,489곳 새로, 3곳 갱신, 지역 자동 배정 142곳 복원.
- **오늘 루트**: 위에 「예정 루트(30일)」 칩 — 디렉터·관리자는 담당자별로, 날짜별 곳 수·방문 완료 수. 누르면 그 담당자·날짜 루트가 열림(`GET /api/prospect-routes/upcoming`). 지도에서 여러 날 루트를 저장하면 오늘 루트의 담당자·날짜가 그 루트로 맞춰짐.

## 9차 보완 (2026-11-26) — 모바일 🎙 한 번으로 고객개발 방문 기록
- 하단 가운데 🎙(빠른 녹음)를 누르면 녹음은 바로 시작되고, 동시에 지금 위치 250m 안 고객개발 후보를 찾음(`GET /api/prospects/nearby`).
  - **자동 연결**: 오늘 내 루트의 후보가 80m 안이거나, 가장 가까운 후보가 40m 안이고 두 번째와 30m 이상 차이 날 때.
  - 아니면 녹음 화면의 「🧭 고객개발 연결」 칩에서 한 번 탭(★ = 오늘 루트). 「＋ 리스트에 없는 가게」 → 업종 탭 = 지금 위치로 새 후보 만들고 연결. 「연결 안 함」 = 해제.
  - 녹음 중 연결·변경·해제: `PATCH /api/consults/:id {prospect_id}` (null = 해제, 상담·루트 정류장 연결만 풀고 지나간 단계 이력은 그대로).
  - 연결되면 기존 흐름 그대로: 상호 채움 → 첫 방문 단계 → 오늘 루트 정류장 방문 처리 → 녹음 요약 후 Alta 초안 → 검토 대기.
  - 고객개발 권한이 없는 사람은 연결 칸이 조용히 숨음(예전 빠른 녹음 그대로).
- 영업(sales) 역할 모바일 하단 탭: 홈 · 📍고객개발 · 🎙 · 영업활동 · 고객(견적은 「전체」 메뉴에).
- 고객개발 관리자(0338)도 다른 담당 후보에 방문 연결 가능.
- 바뀐 기존 파일: `refatrix-consult.html`, `refatrix-nav.js`(v=20261126qd), `refatrix-api/src/routes/consultRoutes.js`. 마이그레이션 없음.

## 배포 순서
1. 백엔드 파일 올리기(refatrix-api) → Railway 재배포
2. `npm run migrate` — **0334**, **0335**, **0336**, **0337**, **0338**, **0339**, **0340**, **0341**, **0342**, **0343** 적용(컬럼 추가만, 기존 행·동작 그대로 · 재실행 안전)
3. 화면 파일 올리기: `refatrix-prospects.html`, `refatrix-nav.js`, `refatrix-consult.html`
4. 메뉴: 영업 › **고객개발**. 권한은 고객상담과 같은 `pipeline`(영업활동) 키. 가져오기·지역·목표·연결 승인은 디렉터만.
5. 고객개발 › **DENUE 가져오기**에서 `prospects_import_NL.csv` 업로드(9,492곳, 판 2026-11) → **지역·담당**에서 지역 만들기 → 저장하면 미배정 후보가 자동 배정됩니다.

마이그레이션 전에 화면을 열면 「0334 적용 필요」 안내가 뜨고, 고객상담은 예전처럼 동작합니다.

## 파일
| 구분 | 파일 | 내용 |
|---|---|---|
| DB | `refatrix-api/migrations/0334_prospects.sql` | prospects · prospect_territories · *_stage_history · *_assign_history · prospect_targets · prospect_routes/_stops · prospect_crm_values/_log · prospect_customer_links + sales_consults(prospect_id, checkin_dist_m, review_status…) · sales_consult_recordings(alta_draft, alta_status, alta_error) |
| 신규 | `src/altaClientesForm.js` | FORMATO_ALTA_CLIENTES_FINAL.xlsx Hoja1 → 6개 섹션 53칸(경쟁사 3세트 펼침). 항목마다 fill(denue/ia/manual), required, erp_field |
| 신규 | `src/prospectCore.js` | 순수 함수: 단계 규칙, DENUE 정규화·우선순위, 지역 판정, 거리·방문순서, 고객 매칭, AI 프롬프트/파서, 검토 병합, KPI |
| 신규 | `src/prospectAlta.js` | 체크인 상담 ↔ 후보 연결, 요약 후 Alta 초안 생성, 고객 승인+첫 인보이스 → 신규고객 |
| 신규 | `src/routes/prospectRoutes.js` | /api/prospects/*, /api/prospect-territories, /api/prospect-targets, /api/prospect-routes, /api/prospect-links |
| 수정 | `src/server.js` | prospectRoutes 등록 2줄 |
| 수정 | `src/routes/consultRoutes.js` | ① POST /api/consults 가 `prospect_id` 를 받으면 후보 연결 ② processOne 요약 끝에 Alta 초안 1회 추가 호출 — 실패해도 요약은 done |
| 신규 | `refatrix-prospects.html` | 고객개발 화면(IKEA 톤 + CTR 레드 #E2231A, 로고는 /api/company 등록 이미지) |
| 수정 | `refatrix-consult.html` | `#quick=1&prospect=ID&pname=상호` 로 들어오면 첫 녹음 1건을 그 후보에 연결(상호 미리 채움) |
| 수정 | `refatrix-nav.js` | 영업 그룹에 고객개발(prospects) · 스페인어 메뉴명 · 모바일 탭 아이콘 |
| DB | `refatrix-api/migrations/0335_prospect_potential_staff.sql` | 잠재성 열(pot_*) · 담당자 명단 제외 표 |
| DB | `refatrix-api/migrations/0336_prospect_score_stages.sql` | 단계 세분화 · 개발 점수 · 점수 이력 · 견적 기록 |
| DB | `refatrix-api/migrations/0337_prospect_target_plan_terr_polygon.sql` | 목표 총량·할당률 · 지도 구역 지역 |
| DB | `refatrix-api/migrations/0338_prospect_managers_purge.sql` | 고객개발 관리자(Gabriel) |
| DB | `refatrix-api/migrations/0339_prospect_route_plans.sql` | 방문 목록(날짜 미정 루트) |
| DB | `refatrix-api/migrations/0340_prospect_import_batches.sql` | DENUE 업로드 파일 기록 · 깨진 글자 복구 |
| DB | `refatrix-api/migrations/0341_prospect_settings.sql` | 루트 추정 기준(상담 시간·연비 등) |
| DB | `refatrix-api/migrations/0342_prospect_road_cache.sql` | 실제 도로 거리 캐시 |
| DB | `refatrix-api/migrations/0343_prospect_state_fill.sql` | 주 코드 빠진 후보 채우기(우편번호) |
| 신규 | `refatrix-api/src/roadRoute.js` | OSRM 도로 주행 거리·경로선 |
| 테스트 | `test/prospects.test.mjs` · `test/roadRoute.test.mjs` | 순수 함수 · 도로 거리(흉내) |

## 흐름 요약
- **체크인**: 오늘 루트/후보 상세의 「체크인 · 녹음」 → 고객상담 원클릭 녹음 화면이 열림(업체 정보 없어도 바로 시작). 서버가 상담을 후보에 연결하고, 체크인 위치와 후보 좌표의 거리(150m 넘으면 노란색)를 기록합니다. 단계는 → 컨택, 오늘 루트 정류장에 방문 표시.
- **AI 초안**: 기존 요약이 끝나면 같은 전사문으로 `buildAltaPrompt` 1회 호출(max_tokens 3000) → `alta_draft`. 말하지 않은 항목은 null, 근거 문장·확신도(alta/media/baja)를 함께 받음. CRM 값은 이 단계에서 바뀌지 않습니다.
- **검토**: 「검토 대기」 탭/루트에서 열면 AI → 저장값 → DENUE 순으로 병합. 칸마다 출처 배지(IA/DENUE/저장됨/없음). 「확정 후 저장」은 필수(청구 섹션 제외)가 비면 막힘. 저장 때 AI 값과 최종 값을 `prospect_crm_log` 에 함께 남김 → AI 정확도 추적 가능.
- **고객 연결**: 후보 상세에 RFC·전화·상호·위치 점수로 기존 고객 추천. 담당자는 「연결 요청」 → 디렉터 「연결 승인」 탭에서 승인(디렉터는 바로 연결). 승인되면 그 후보의 상담에 customer_id가 채워져 고객 이력에 보이고, 단계 → 고객등록 중. 고객이 승인 + 첫 게시 인보이스가 나가면 자동 → 신규고객.
- **신규고객 집계**: 이번 달 첫 인보이스가 나간 연결 고객만(원래 거래하던 고객은 연결돼도 신규로 안 셈). 신규매출 = 첫 인보이스 후 90일 이내 인보이스(IVA 제외).
- **지역 확대**: 다른 주 CSV를 같은 화면에서 올리면 cve_ent로 주를 인식. 지역은 주 + municipio(또는 CP 목록). 새 판을 다 올린 뒤 「이번 판에 없는 곳 표시」로 폐업 가능 표시(삭제 안 함).

## 검증(2026-11-25, 로컬 PostgreSQL 17)
- 전체 마이그레이션 0001~0334 새 DB에 적용 성공
- 통합 시나리오 34개 통과: 9,492행 가져오기(2초) · 재가져오기는 갱신만 · 지역 저장 시 Guadalupe 1,345곳 자동 배정 · 담당자는 본인 후보만 · 체크인 → 컨택·거리 33m·루트 연결 · AI 초안(모의 응답) → 검토 병합 → 필수 누락 시 확정 거부 → 확정 저장 · 고객 추천(90점) → 요청 → 승인 → 고객등록 중 → 첫 인보이스 → 신규고객 · 현황판 수치 일치 · 뒤로 되돌리기 거부
- 기존 테스트 회귀 없음: consult 31 · consult_upload_parts 15 · consult_quick 11 · consult_quick_visit 11 · consult_recovery 14 (실 DB)
- `node --test test/prospects.test.mjs` 13/13

## 남은 일 / 확인 필요
- **AI 초안 실제 품질**: 테스트는 모의 응답입니다. 첫 실제 방문 몇 건의 초안을 보고 `buildAltaPrompt` 문구를 다듬으세요.
- **고객 등록 화면 미리 채움**: 지금은 후보 상세의 「고객 등록용 값 복사」(erp_field 매핑) → 고객 등록 화면에 붙여넣기. refatrix-customers.html이 해시로 값을 받게 하면 버튼 한 번으로 열 수 있습니다(다음 단계).
- 30일 방치 기준·체크인 경고 거리(150m)는 코드 상수(`CHECKIN_WARN_M`, SQL `30 days`) — 바꾸려면 알려주세요.
- 녹음 고지(고객에게 녹음 안내)는 기존 고객상담 화면 정책을 따릅니다.
