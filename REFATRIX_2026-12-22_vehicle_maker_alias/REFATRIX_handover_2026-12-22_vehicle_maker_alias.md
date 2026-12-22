# REFATRIX 인수인계 · 2026-12-22 · 차종으로 제품찾기 — 메이커 꼬리말 · 모델 반복 무시 (CTR 미연결 OE 부품 표시)

## ① 설명
- 증상: 제품검색에는 「🚗 견적 OE — 플랫폼 차종 견적서: MG Motor MG5 · CONTROL ARM Front Lower LH · 10816674 · 미연결」이 나오지만, 차종으로 제품찾기(MG → MG 5)에는 이 부품이 안 나옴.
- 원인(실서버 조회로 확인): 도면 API는 이미 CTR 미연결 OE 부품(oe_parts)을 돌려주고 화면도 그린다. 그런데 플랫폼이 보낸 브랜드는 **「MG Motor」**, ERP 적용차종 메이커는 **「MG」**라 서로 다른 메이커로 취급됐다.
  - 드롭다운에 「MG」(제품 62)와 「MG Motor」(제품 0)가 따로 나왔다.
  - 「MG → MG 5」로 찾으면 플랫폼 차종 기록을 못 찾아 OE 부품 0건(CTR 5건만).
  - 「MG Motor → MG5」로 찾아야만 미연결 OE 2건(10816674, 10509991)이 나왔다.
- 고친 것(백엔드만):
  1. **메이커 꼬리말 무시** — 끝에 붙은 MOTOR · MOTORS · AUTO · AUTOMOBILES · CARS · CORPORATION · GROUP · S.A. DE C.V. 등은 빼고 비교. 'MG' = 'MG Motor', 'Great Wall' = 'Great Wall Motors', 'BYD' = 'BYD Auto'. GENERAL MOTORS는 예외(그대로).
     - 드롭다운 메이커는 한 줄로 묶임(대표 표기는 제품이 많은 쪽 = 'MG').
     - 어느 표기를 골라도 ERP 적용차종 + 플랫폼 신규 차종(견적 OE)이 함께 나옴.
  2. **모델 앞 메이커 반복 무시** — 'MG MG 5' = 'MG 5' = 플랫폼 'MG5'. 모델 드롭다운도 한 줄(연식 범위 합침).
  3. 경쟁사(SYD · BAW) 행 찾기도 같은 규칙(메이커 반복 표기 모델로 골라도 찾음).
- 카탈로그 마스터 · 플랫폼 원문 · CRM 전송 데이터는 바꾸지 않음(조회 비교 규칙만). 프런트 변경 없음.

## ② 배포단계
1. GitHub Desktop → 백엔드 파일 4개 커밋 · 푸시(아래 ④) → Railway **Success** 확인.
2. 마이그레이션 없음 · 프런트 배포 없음.
3. 제품 조회 화면 Ctrl+Shift+R.

## ③ 테스트방법
1. 제품마케팅 › 제품 › 차종으로 제품찾기 → 메이커 목록에 **MG 한 줄만**(MG Motor 별도 줄 없음).
2. MG → **MG 5** (연식 범위 2015~2026 표시) → 연식 2022 → 찾기.
3. CTR 5건 + **회색 OE 카드 「CONTROL ARM Front Lower LH · 10816674」, 「INNER TIE ROD Front · 10509991」** 확인(도면 앞축 위치).
4. 견적 화면 → 고객 선택 → 차종으로 찾기에서 같은 결과 확인(같은 모듈).

## ④ 변경파일
| repo 경로 | 내용 |
|---|---|
| refatrix-api/src/vehicleMap.js | makerCoreKey · makerKeys · MAKER_COND_ANY_SQL · modelGroupKey · modelKeyVariants, makerWords 꼬리말 |
| refatrix-api/src/pfVehicles.js | makerKeySet(60초 캐시) · vehicleRef · extraModelRows · extraYears · findErpModel 키 배열 |
| refatrix-api/src/routes/productRoutes.js | app-makers(꼬리말 묶음) · app-models(반복 묶음) · app-years · by-vehicle 조건 |
| refatrix-api/src/routes/vehicleMapRoutes.js | 도면 제품 조건 · 경쟁사 행 모델 키 |
| refatrix-api/test/vehicle_map_e2e.test.mjs | ⑫ 테스트 추가 |

## ⑤ 검증결과
- node --check 4파일 OK · pglast SQL 16/16 파싱.
- 실 PostgreSQL 16(최신 마이그레이션까지 적용): vehicle_map_e2e **13/13**(⑫ 신규: 메이커 한 줄 · 모델 한 줄 · 'G'·'G Motor'·'g-motors' 세 표기 모두 미연결 OE 표시 · 반복 표기 모델 · 다른 메이커 안 섞임), pf_vehicles 3/3, pf_catalog* 15/15, xref_master_e2e 7/7, product_positions 3/3, productImport 10/10.
- jsdom: vehicle_map_front · quote_vehicle_pick_front 5/5 · pf_catalog_erp_front 7/7. (xref_master_front 2건 실패는 원래 코드에서도 같음.)
- 실서버(읽기 전용 조회)로 원인 확인: MG|MG 5 → oe_parts 0 · MG Motor|MG5 → oe_parts 2.
- live main 9b724f8(12-22 최신 패치) 기준으로 다시 만듦 — 5파일 모두 충돌 없이 적용 · 같은 검증 재실행(위 수치).

## ⑥ 결정사항
- 꼬리말은 **끝 낱말만** 뺀다(가운데 낱말은 그대로) · 다 빠지면 원문 유지.
- 모델은 **메이커 낱말이 두 번 반복된 경우만** 하나로('MG MG 5'). 'MG 5' ↔ '5' 같은 경우는 다른 세대일 수 있어 합치지 않음.

## ⑦ 오픈이슈
- MG 차종의 경쟁사(SYD · BAW) 행은 크로스레퍼런스 마스터 APLICACIÓN에 MG 표기가 없어 0건 — 마스터에 차종이 적혀 있어야 나옴(크로스레퍼런스엔 OE 칸이 없어 OE로는 못 잇는다).
- 플랫폼 차종 목록(pf-catalog vehicles)의 「연결 제품 수」 칸은 아직 꼬리말 다른 메이커를 세지 않음(표시용).

## ⑧ 다음액션
- 배포 후 MG 5 로 확인. 다른 브랜드(Great Wall Motors · BYD Auto 등)도 메이커 목록에서 한 줄로 묶였는지 눈으로 확인.
