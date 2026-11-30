# 2026-11-30d · 인사 › 직원번호(No. de empleado) 추가 — 백엔드 + 프론트
- 직원 등록·수정 창 맨 앞에 「직원번호」 칸 (선택 입력, 중복이면 「이 직원번호는 다른 직원이 쓰고 있습니다」).
- 지문기 번호와 별도 칸 — 같은 번호를 쓰면 두 칸에 같은 값.
- 표시: 직원 목록 첫 열(번호 순 정렬) · 직원 상세 제목 #번호 · 급여 표 이름 앞 #번호 · 휴가 신청 직원 선택 · 내 인사 · 엑셀(직원·급여) 첫 열.
- ISR·IMSS 엑셀 업로드도 직원번호로 맞춰 넣을 수 있음(RFC·직원번호·지문기 번호·이름 중 하나).

## 배포
- 11-30 인사 패키지를 아직 안 올렸다면: `REFATRIX_2026-11-30_hr_module` 폴더 zip 에 이미 포함(마이그레이션 0344·0348·0349) → 그 순서대로.
- 이미 올렸다면: Fetch/Pull → `..._BACKEND.zip`(hrRoutes.js · 0349) 풀기 → Push → Railway Success → `npm run migrate`(0349) → `..._FRONTEND.zip`(refatrix-hr.html) 풀기 → Push → Ctrl+Shift+R. 탭 제목 `build hr20261130d`.

| 레포 경로 | 내용 |
|---|---|
| `refatrix-api/migrations/0349_hr_staff_no.sql` | hr_employees.staff_no 추가(멱등) |
| `refatrix-api/src/routes/hrRoutes.js` | 직원번호 저장·중복 검사·목록 정렬·급여/공제 매칭 |
| `refatrix-hr.html` (루트) | 직원번호 입력·표시·엑셀 |

## 검증
- node --check · 실제 PostgreSQL 16 새 DB 0001~0349 적용 · E2E 12+1단계(직원번호 저장·중복 409·번호순 정렬·공제 엑셀 직원번호 매칭) · jsdom(실제 서버): 새 직원 번호 입력 → 목록 첫 열 표시, 중복 번호 안내, 6개 탭 회귀 통과.
