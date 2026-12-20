# HANDOVER 2026-12-19 · 일정 › 사업계획 (목업)

## 무엇
- 새 화면 `refatrix-bizplan.html` — 2027 사업계획 목업 (스페인어 UI, IKEA 디자인)
  - 영업사원별 고객·품목(CTR/SYD/차종+연식 검색)·월 수량 → 할인·외상일 반영 매출
  - 디렉터 연간목표 + 월 할당률, 손익분기 시나리오, 구매 초안(19일 발주 → M+4 입고), 자금흐름(선적+150일 지급)
  - 프로모션 키트 KIT-01~10 (ERP 재고 2026-12-19 스냅샷)
- `refatrix-nav.js`: 일정 그룹에 「사업계획」 추가 (`bizplan`, 권한 `__director__`, ES "Plan de negocio")
- 캐시버스팅: 전 HTML의 `refatrix-nav.js?v=20261216a` → `v=20261219a` (70개 파일)

## 주의 (목업)
- 백엔드 변경 없음 · 마이그레이션 없음 · DB 저장 없음 (새로고침하면 입력 초기화)
- 고객·일부 품목·가격·재고는 예시 데이터 (키트 부품만 실제 ERP 값)
- 공통 theme.css 미적용 (`<template id="rfx-theme">`로 건너뜀) — 자체 디자인 유지
- 권한: 메뉴는 전 직원(`PAGEKEY.bizplan:null`). 화면 안에서 역할별로 다르게 보임
  - 디렉터: 전체(전 영업사원·디렉터 목표·영업사원별 할당률·손익분기·구매 초안·자금계획)
  - 영업사원(이름에 oscar/palomino/gabriel/emmanuel/maria 포함): 회사 전체 목표 · 본인 할당 목표 · 본인 계획 + 전 영업사원의 금액·고객·합계(읽기 전용), 입력은 본인 것만, 「Capturo como」 잠김
  - 그 외 직원: 회사 전체 목표 + 전 영업사원 계획(읽기 전용)
  - 직원에게 안 보이는 것: 디렉터 목표 상세·영업사원별 할당률, 손익분기 시나리오, 구매 초안, 자금계획
  - ※ 목업은 화면에서 숨기는 방식. 본 버전은 API가 역할별로 데이터를 걸러서 내려줘야 함

## 배포
1. GitHub Desktop에서 Fetch/Pull
2. zip 안의 파일을 저장소 루트에 덮어쓰기 (refatrix-bizplan.html 신규, refatrix-nav.js, *.html 70개)
3. Commit → Push (GitHub Pages 반영 1~2분)
4. 확인: erp.refatrix.com 로그인 → 일정 › 사업계획, 페이지 제목 `build bizplan-1219c`

## 본 버전으로 갈 때
- 저장: 공유 테이블(plan_2027_lines 등) + 확정 시 `targets` / 구매 초안 반영 API
- 제품 검색: `/api/products/applied-models`, `/api/products/by-model`
- 고객: 고객 마스터 discount / payment_days, 재고·운송중·ETA·원가·MOQ는 products API
