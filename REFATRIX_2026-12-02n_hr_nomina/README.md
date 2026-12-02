# 2026-12-02n · 인사 › 급여 — CONTPAQi 「Lista de raya」 자동 계산 (일급만 넣으면 끝)

## 1. 무엇이 바뀌나
- 직원 **일급(SD)** 만 있으면 주급 nómina 전 항목을 ERP 가 계산합니다. ISR·IMSS 를 회계사무소에서 받아 입력할 필요가 없습니다.
  - **지급**: Sueldo(6일) · Séptimo día · 연장 · Prima vacacional · 기타 지급 → TOTAL PERCEPCIONES
  - **공제**: IMSS 근로자 3항목(Inv. y Vida 0.625% · Cesantía 1.125% · Enf. y Mat.) · ISR(2026 세율표, 고용보조금 차감) · Infonavit 주택보험·대출 · 기타 · Ajuste al neto(반올림) → NETO
  - **회사 부담**: Invalidez y Vida · Cesantía y Vejez(SBC 구간표) · Enf. y Mat. Patrón · 2% SAR · 3% 주세 · Riesgo de trabajo · Infonavit 5% · Guardería 1% → TOTAL OBLIGACIONES
- SBC = 일급 × 통합계수(1 + (아기날도 15 + 근속별 휴가일 × 25%) ÷ 365) · 상한 25 UMA · 하한 최저임금. 직원별 **SBC 고정값**을 넣으면 그 값을 씁니다.

## 2. 화면
- **설정 › 「급여 자동 계산 · Nómina (CONTPAQi 방식)」** 카드: 자동 계산 ON/OFF(기본 ON) + 세법 값(UMA 117.31 · 2/1 시작 · 최저임금 315.04 · 산재율 1.13065% · 주세 3% · 보조금 535.64 / 한도 11,492.66 · 반올림 0.20 등). 비우면 2026 기본값, 바꾼 칸은 파란색.
- **직원 정보 수정**: 「Nómina · IMSS · Infonavit」 — SBC 고정값(비우면 자동) · Infonavit 주택보험(주당, 예 15) · Infonavit 대출 CF(주당). 금액은 가림 입력.
- **급여 주 화면**: 일급 아래 SBC · ISR/IMSS 는 「자동」 표시(고용보조금 차감액 표시) · **Infonavit 열** · 실수령 아래 반올림 · KPI 「회사 부담」.
  - ISR·IMSS 칸에 다른 숫자를 넣으면 그 직원만 **「수동」 고정**, 「↺ 자동」으로 되돌림. 엑셀(ISR·IMSS) 업로드 값도 수동 고정.
  - **📋 Lista de raya**: CONTPAQi 와 같은 열·부서별 묶음·부서 소계·TOTAL GENERAL(금액은 가림, 눌러서 보기).
  - **📥 Lista de raya 엑셀**: `LISTA_DE_RAYA_<주시작>_REFATRIX.xlsx` — 같은 열 순서.
- 지급승인 문서 금액 = 실수령 합계(Infonavit·반올림 반영). 본문에 회사 부담 합계를 참고로 적음. 직원 본인 화면에는 회사 부담이 보이지 않음.

## 3. 검증 (보내 주신 SEM 47/2026 파일과 대조)
| 직원 | 총지급 | ISR | IMSS | 회사 부담 | 실수령 |
|---|---|---|---|---|---|
| 002 | 5,756.52 ✓ | 794.78 ✓ | 157.76 ✓ | 1,596.33 ✓ | 4,804.00 ✓ |
| 005 | 4,144.70 ✓ | 450.49 ✓ | 110.83 ✓ | 1,188.66 ✓ | 2,903.20 ✓ |
| 006 | 5,526.29 ✓ | 745.60 ✓ | 151.07 ✓ | 1,538.10 ✓ | 4,629.60 ✓ |
| 007 | 7,020.23 ✓ | 1,064.70 ✓ | 194.56 ✓ | 1,915.93 ✓ | 4,162.40 ✓ |
| 004 | 5,058.72 ✓ | 645.73 ✓ | 137.65 ✓ | 1,421.40 ✓ | 2,043.80 (파일 2,044.00) |
- 회사 부담 11개 항목 · IMSS 3항목 모두 1센트 단위 일치. 004 는 CONTPAQi SBC 가 759.37 로 고정돼 있어 **SBC 고정값 입력** 시 일치.
- 실수령 차이 1건(004, 0.20) = CONTPAQi 「Ajuste al neto」가 전 주 반올림을 이월하기 때문(이월 규칙 미확인). ERP 는 매주 0.20 단위 반올림(설정에서 0 = 안 함).
- `node test/nomina.test.mjs` 단위 · 실제 PostgreSQL 16 새 DB 0001~0363 + 서버 E2E(직원 등록 → 주 계산 → 기타 지급 시 ISR 재계산 → 수동 고정/자동 복귀 → 설정 변경·재계산 → 자동 OFF 시 예전 방식 → 확정 → 결재 문서 금액 = 실수령 합계 · 권한 403) · jsdom 화면 2종(설정 저장·검증, 직원 Infonavit 저장, Lista de raya 표·엑셀 값, 수동/↺ 자동) 통과. 시험 운영(0362) 테스트도 그대로 통과.
- 라이브 2038f08(12/02 13:07) 위에서 작업.

## 4. 배포
1. Fetch/Pull → `..._BACKEND.zip` 풀기(refatrix-api/…) → Push → Railway Success
2. `npm run migrate` → **0363** 적용 확인
3. `..._FRONTEND.zip` 풀기(refatrix-hr.html) → Push → Ctrl+Shift+R · 탭 제목 `build hr20261202n`
4. **직원 정보에 Infonavit(주당)·필요하면 SBC 고정값 입력** → 계산 중인 주에서 「⟳ 근태 다시 반영」

| 레포 경로 | 내용 |
|---|---|
| `refatrix-api/migrations/0363_hr_nomina.sql` | 설정(자동 ON·세법 값 JSON) · 직원 SBC/Infonavit · 급여 줄 Infonavit·반올림·SBC·회사 부담·내역 |
| `refatrix-api/src/nomina.js` (새 파일) | 계산 엔진(2026 ISR 월표·Cesantía 구간표 내장) |
| `refatrix-api/src/routes/hrRoutes.js` | 주 계산·줄 수정·엑셀 공제에 자동 nómina 연결 · PUT /api/hr/settings/nomina · 직원 필드 |
| `refatrix-api/test/nomina.test.mjs` (새 파일) | SEM 47 재현 단위 테스트 |
| `refatrix-hr.html` (루트) | 설정 카드 · 직원 폼 · 급여 화면 · Lista de raya 표/엑셀 |

## 5. 확인이 필요한 값
- **Riesgo de trabajo 1.13065%**: 파일에서 역산한 값. IMSS 연간 신고(매년 2월)로 바뀌면 설정에서 수정.
- **2027년**: ISR 표·Cesantía 구간표는 코드 내장(2026). 1월에 UMA·최저임금·세율표 갱신 필요 — 화면이 해가 바뀌면 경고.
- Prima vacacional 비과세(15 UMA)는 연 한도를 주 단위로 단순 적용. 연말 ISR 정산(ajuste anual)은 하지 않음.

## 6. 주의
- 0363 적용 전 서버는 자동 계산이 꺼진 상태로 예전처럼 동작합니다(오류 없음).
- 이미 **확정된 주는 바뀌지 않습니다.** 계산 중(draft) 주만 「근태 다시 반영」 때 새 방식.
- 시험 운영(0362) 중이면 결근 공제가 0 이므로 IMSS 일수도 7일 그대로입니다.

## 7. 다른 세션 작업과 충돌
- hrRoutes.js·refatrix-hr.html 은 라이브 최신(0362 포함) 위에서 고침. 그 사이 다른 세션이 같은 파일을 바꿨다면 `_existing-files.diff` 로 합치세요.

## 8. 다음
- CONTPAQi 와 1~2주 병행 비교 후 전환 권장. Ajuste al neto 이월 규칙을 알려 주시면 맞춰 드립니다.
