# REFATRIX 인수인계 — 2026-12-19b · WhatsApp 발송 후속(1219b) + Meta 광고문의 Autozone(1219c)

## ① 설명
**1219b · WhatsApp 마케팅 › 받은 메시지 아래 「📤 발송 후 답장」 카드**
- 내가 보낸 WhatsApp 발송(캠페인)을 **그룹별**로 정리해 보여 줍니다. 그룹 머리글 아래에 발송 건이 있고, 두 그룹에 보낸 발송은 두 그룹 모두에 나옵니다. 그룹 없이 보낸 발송은 맨 아래에 모입니다.
- 각 발송 건에는 보낸 수, 답한 수, **답장 필요** 수가 나옵니다.
- 오른쪽 표에는 발송을 받고 답장한 손님이 나옵니다. 기본 필터는 **답장 필요**(손님이 마지막으로 말했고 우리 답이 없는 대화)이고, 오래 기다린 순서로 정렬됩니다.
  - 상태 필터: 답장 필요 / 처리 중 / 끝남 / 답한 사람 전체.
  - 그 밖의 필터: 「내가 보낸 발송만」, 「나에게 배정된 대화만」, 기간 7–180일(기본 30일).
  - 줄을 누르면 위쪽 받은 메시지에서 그 대화가 바로 열립니다. 발송 건을 누르면 그 발송의 답장만 보입니다.
- 답장 귀속: 발송 뒤 같은 번호에서 온 첫 수신 메시지를 그 발송에 붙입니다. 그 번호에 다음 발송이 성공하기 전까지만 붙입니다. 실패한 발송과 내부 직원 번호는 뺍니다.

**1219c · Meta 광고 문의 · Autozone 업종**
- 이름이 **숫자 4자리**(앞뒤 공백 허용)인 대화를 처음 잡을 때 다음과 같이 처리합니다.
  - 업종을 **Autozone**으로 둡니다. 직원이 이미 업종을 골랐다면 그대로 둡니다.
  - **플랫폼에서 숨김**을 켭니다.
  - 매장 번호로 지역(주·도시)을 넣습니다.
- 이 처리는 한 번만 합니다. 나중에 직원이 「플랫폼에 보이기」로 바꾸면 다시 숨기지 않습니다.
- 「717」, 「71790」, 「7179 Juan」처럼 4자리 숫자만으로 된 이름이 아니면 Autozone으로 잡지 않습니다.
- 목록의 업종·지역 칸에는 **🏪 Autozone #7179**가 나옵니다. 지역을 모르는 매장은 「지역 미확인」으로 나옵니다.
- 업종 필터에 「🏪 Autozone」이 생겨서 Autozone 대화만 따로 볼 수 있습니다. 요약 탭에서는 AZ로 표시됩니다.
- 새 버튼 **「🏪 AutoZone 매장」**을 누르면 매장 번호 목록이 열립니다.
  - 열: 대화 수, 주, 도시, 주소, 출처. 지역 미확인 매장이 먼저 나옵니다.
  - 🔍를 누르면 AutoZone 매장 페이지를 찾는 구글 검색이 열립니다.
  - 주·도시를 넣고 저장하면 그 번호의 **모든 대화**에 지역이 들어갑니다.
- 처리 시점: Meta 동기화가 끝날 때마다 하고, 2분마다 백그라운드로도 합니다. 끄려면 환경변수 `META_AZ_WORKER=0`을 씁니다.

## ② 배포단계
1. GitHub `sebastianham26-art/Refatrix` main에 zip 안의 파일을 같은 경로로 덮어씁니다. 삭제할 파일은 없습니다.
2. Railway 재배포 후 **`node scripts/migrate.js` 실행**을 확인합니다. 새 마이그레이션은 `0403_meta_autozone.sql`입니다.
3. GitHub Pages 반영 후 아래 화면 제목을 확인합니다.
   - WhatsApp 마케팅: **build wap-1219**
   - Meta 광고 문의: **build mtl-1219c**
4. Netlify(플랫폼)에는 배포할 것이 없습니다. 숨김은 서버에서 처리합니다.

## ③ 테스트방법
- WhatsApp 마케팅 › 받은 메시지 아래 「📤 발송 후 답장」에서 그룹을 고르고 「답장 필요」를 고릅니다. 줄을 눌러 대화가 열리는지 확인합니다.
- Meta 광고 문의
  - 업종을 「🏪 Autozone」으로 걸러서 숫자 4자리 이름의 대화만 나오는지 봅니다. 각 대화가 플랫폼에서 숨김 상태인지도 봅니다.
  - 「🏪 AutoZone 매장」에서 지역 미확인 번호에 주·도시를 넣고 저장한 뒤, 목록의 지역이 바뀌는지 봅니다.
- 플랫폼(/leads)에 해당 대화가 안 보이는지 확인합니다.

## ④ 변경파일 (repo 경로)
- 새 파일
  - `refatrix-api/migrations/0403_meta_autozone.sql`
  - `refatrix-api/src/metaAutozone.js`
  - `refatrix-api/test/meta_autozone.test.mjs`
  - `refatrix-api/test/wa_followups.test.mjs`
- 수정 (백엔드)
  - `refatrix-api/src/routes/waPromoRoutes.js`: `GET /api/wa-promo/followups`
  - `refatrix-api/src/routes/metaLeadsRoutes.js`: 목록에 az_store, `GET/PUT /api/meta-leads/autozone/stores`
  - `refatrix-api/src/metaLeads.js`: 동기화 끝에 kickAutozone
  - `refatrix-api/src/server.js`: startAutozoneWorker
  - `refatrix-api/src/leadPortal.js`: INFO_TIPOS에 Autozone
- 수정 (화면)
  - `refatrix-wapromo.html`
  - `refatrix-metaleads.html`
- 수정 (테스트 빌드명)
  - `refatrix-api/test/meta_ads.test.mjs`
  - `refatrix-api/test/meta_ask_info.test.mjs`
  - `refatrix-api/test/meta_assign_front.test.mjs`
  - `refatrix-api/test/meta_leads.test.mjs`
  - `refatrix-api/test/meta_msgr_media.test.mjs`
  - `refatrix-api/test/meta_offer.test.mjs`
  - `refatrix-api/test/wa_promo_front.test.mjs`
  - `refatrix-api/test/wa_erp_media_front.test.mjs`

## ⑤ 검증결과 (로컬 PostgreSQL 16 + jsdom)
- `node --check`: 바뀐 서버 파일 모두 통과했습니다.
- 마이그레이션 0403이 적용됐습니다.
- 새 테스트: meta_autozone 2/2, wa_followups 1/1.
- 회귀 테스트
  - 통과: wa_promo_front 16/16, wa_erp_media_front 6/6, lead_portal 9/9, meta_assign 12/12, meta_assign_front 10/10, meta_offer 3/3, meta_msgr_media 2/2, meta_ask_info 3/3, meta_ads 9/9.
  - meta_leads 18 통과 · 2 실패. 실패한 C4(메뉴 등록 문자열 검사)와 그 상위 C는 이번 작업 전부터 실패하던 것입니다.
  - wa_erp_media_front는 1208a 때부터 빌드명이 맞지 않아 실패하던 것을 이번에 고쳤습니다.
- origin/main을 다시 받아 확인했습니다. 작업 시작 이후 새 커밋은 없습니다.

## ⑥ 결정사항
- 4자리 이름 → Autozone 업종 · 플랫폼 숨김 기본(Sebastian 요청).
- 직원이 고른 업종과 「보이기」로 바꾼 설정은 덮어쓰지 않습니다.
- 지역은 직원이 직접 고칠 수 있습니다. 매장 표에서 채운 값은 매장 정보를 고치면 같이 바뀝니다.

## ⑦ 오픈이슈
- **매장 번호 → 지역 확인은 12곳뿐입니다.** autozone.com.mx 매장 페이지에서 확인한 곳입니다.
  - Monterrey: 7038, 7040, 7065, 7179, 7223, 7256, 7261, 7315, 7817
  - San Nicolás: 7036
  - Escobedo: 7046, 7865
- AutoZone은 번호→위치 전체 목록을 공개하지 않고, 주·도시 페이지에도 번호가 없어서 전국(약 1,000곳)을 한 번에 채울 수 없었습니다.
- 나머지 번호는 「지역 미확인」으로 나옵니다. 🔍로 찾아서 한 번만 넣으면 됩니다.
- 실제 대화에 나온 번호 목록(「🏪 AutoZone 매장」 창)을 보내 주시면 하나씩 찾아서 채워 드리겠습니다.

## ⑧ 다음액션
- 배포하고 migrate한 뒤 「🏪 AutoZone 매장」 창에서 지역 미확인 번호 목록을 확인합니다.
- 필요하면 그 번호 목록을 보내 주세요(지역 조회용).
