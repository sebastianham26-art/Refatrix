# REFATRIX 인수인계 — 2026-12-19d · Meta 광고 문의 대화: Ctrl+V 사진 붙여 보내기 + 대화 안 사진 보기

## ① 설명
- **Ctrl+V 붙여넣기**
  - 답장 칸(Facebook · ERP WhatsApp)에서 화면 캡처나 복사한 이미지를 Ctrl+V로 붙이면, 답장 칸 아래에 **미리보기**가 뜹니다(그림 · 파일명 · 크기, 「📤 보내기」 · 「취소」).
  - 보내기를 누르면 기존 📎와 같은 길로 나갑니다. 답장 칸에 쓴 글이 있으면 함께 나갑니다.
  - 캡처 파일 이름은 `captura-YYYYMMDD-HHMMSS.png`으로 붙습니다.
  - JPG · PNG가 아닌 이미지(webp 등)나 크기 제한을 넘는 이미지(Facebook 8MB, WhatsApp 5MB)는 화면에서 JPG로 줄여서 보냅니다.
  - 글만 붙여넣으면 지금처럼 글로 들어갑니다.
  - 파일을 답장 칸에 끌어다 놓아도 같은 미리보기가 뜹니다.
- **대화 안 사진 보기 (Facebook · Instagram)**
  - 지금까지 「(첨부/스티커)」나 「📷 파일명」 글자로만 보이던 메시지가 **실제 사진**으로 보입니다. 스티커, PDF 링크, 동영상 · 음성도 같은 방식으로 보입니다.
  - 사진을 누르면 새 창에서 크게 열립니다.
  - 손님이 보낸 사진과 우리가 보낸 사진 모두 보입니다. 내가 방금 보낸 사진은 내 화면의 사진으로 바로 표시됩니다.
- **동작 방식**
  - ERP는 사진을 저장하지 않습니다. 화면이 열릴 때 서버가 Graph API `GET /{message-id}?fields=sticker,attachments{…}`로 첨부를 물어보고(10분 기억), Meta CDN에서 받아 넘깁니다. 브라우저 캐시는 1일입니다.
  - CDN 주소는 화면에 넘기지 않습니다.
  - 그 대화의 메시지일 때만 열립니다. 대화의 Graph 메시지이거나, 그 손님 PSID의 웹훅 · ERP 발송 기록이어야 합니다.
  - 권한은 Meta 광고 문의 보기 권한(R)입니다.
- **같은 메시지 하나로 합치기**: 대화 합치기(mergeConversation)가 같은 Meta 메시지 id를 하나로 묶습니다. 그래서 웹훅과 Graph에서 같은 사진이 두 번 나오지 않습니다.

## ② 배포단계
1. GitHub main에 zip 안의 파일을 같은 경로로 덮어씁니다. 삭제할 파일은 없습니다.
2. Railway 재배포만 하면 됩니다. **마이그레이션은 없습니다.**
3. GitHub Pages가 반영되면 Meta 광고 문의 화면 제목이 **build mtl-1219d**로 바뀝니다.
4. Netlify(플랫폼)는 배포할 것이 없습니다. 플랫폼 응답(convOut)에는 새 필드가 나가지 않습니다.

## ③ 테스트방법
- Facebook 대화를 열고 윈도우 캡처(Win+Shift+S)를 한 뒤, 답장 칸에서 Ctrl+V → 미리보기 → 보내기를 누릅니다. 보낸 사진이 대화에 바로 그림으로 보이는지 확인합니다.
- 오늘 09:55에 보낸 「nissan versa 2018.png」 대화를 다시 열어 사진으로 보이는지 확인합니다.
- 손님이 사진을 보낸 대화를 열어 사진이 보이는지 확인합니다.

## ④ 변경파일
- 새 파일
  - `refatrix-api/src/metaMsgrMedia.js`
  - `refatrix-api/test/meta_msgr_view.test.mjs`
- 수정 (백엔드)
  - `refatrix-api/src/routes/metaLeadsRoutes.js`: `GET /api/meta-leads/:id/fb-media/:mid`, `GET …/fb-media/:mid/:i`, 보낸 사진에 fmid
  - `refatrix-api/src/leadPortal.js`: liveMessages에 mid 추가, mergeConversation에서 id로 합치기 · fmid
  - `refatrix-api/src/metaLeads.js`: shapeThread에서 글 없는 메시지에 fmid, metaGraphGet export
- 수정 (화면)
  - `refatrix-metaleads.html`: 사진 표시, 붙여넣기 · 끌어 놓기 미리보기, build mtl-1219d
- 수정 (테스트 빌드명 mtl-1219d)
  - `refatrix-api/test/meta_ads.test.mjs`
  - `refatrix-api/test/meta_ask_info.test.mjs`
  - `refatrix-api/test/meta_assign_front.test.mjs`
  - `refatrix-api/test/meta_autozone.test.mjs`
  - `refatrix-api/test/meta_leads.test.mjs`
  - `refatrix-api/test/meta_msgr_media.test.mjs`
  - `refatrix-api/test/meta_offer.test.mjs`
  - `refatrix-api/test/wa_erp_media_front.test.mjs`

## ⑤ 검증결과 (로컬 PostgreSQL 16 + jsdom, Graph · CDN은 시험용 가짜)
- `node --check`: 바뀐 서버 파일 모두 통과했습니다.
- 새 테스트 meta_msgr_view: 3/3 통과(두 번 연속 실행)
- 회귀 테스트
  - 통과: meta_msgr_media 2/2, lead_portal 9/9, meta_assign 12/12, meta_assign_front 10/10, meta_offer 3/3, meta_ask_info 3/3, meta_ads 9/9, meta_autozone 2/2, wa_erp_media_front 6/6, meta_reply 6/6, meta_reply_front 2/2
  - meta_leads: 18 통과 · 2 실패. 실패한 C4(메뉴 등록 문자열)와 그 상위 C는 이번 작업 전부터 실패하던 것입니다.
- origin/main(4e0e6697) 위에서 작업했고, 그 뒤 새 커밋은 없습니다.

## ⑥ 결정사항
- 붙여넣기 후 바로 보내지 않고 **미리보기에서 한 번 확인한 뒤** 보냅니다(잘못 붙인 캡처가 나가는 것을 막기 위함).
- 사진은 ERP에 저장하지 않습니다. 볼 때마다 Meta에서 받아 옵니다.

## ⑦ 오픈이슈
- 실제 Meta에서 `GET /{message-id}` 첨부 조회가 되는지는 배포 후 확인해야 합니다(페이지 토큰 · pages_messaging). 로컬은 가짜로만 시험했습니다.
- 실패하면 해당 칸에 「(사진을 불러오지 못함 — Meta 에서 지워졌거나 권한 없음)」이 나옵니다.
- 예전에 가져온 Facebook 대화(Graph 동기화분)는 다음 동기화 때 해당 대화가 다시 들어와야 사진 id가 붙습니다. 웹훅으로 받은 메시지와 ERP에서 보낸 사진은 바로 보입니다.
- Instagram도 같은 길로 시도합니다. Instagram 메시지 권한이 없으면 「불러오지 못함」으로 나옵니다.

## ⑧ 다음액션
- 배포한 뒤 위 ③을 확인해 주세요. 사진이 안 보이면 Railway 로그에서 `graph_failed`의 detail을 알려 주세요.
