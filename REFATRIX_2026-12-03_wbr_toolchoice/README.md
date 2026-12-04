# REFATRIX 2026-12-03 · WBR 「나의 기록 → 초안」 AI 호출 실패 수정 (wtc-1203)

## ① 설명
- 증상: 일정 › WBR › 팀별 주요이슈 › 「📝 나의 기록으로 초안 만들기」 → `AI 호출 실패: tool_choice: type "tool" and "any" are not supported for this model`
- 원인: claude-sonnet-4-5 은퇴(11-30) 후 aiModelGuard(12-01)가 요청을 claude-sonnet-5-5 로 바꿔 보냄.
  WBR 초안은 `tool_choice: {type:'tool'}`(도구 강제)를 쓰는데 새 모델은 이 옵션을 거부 → 400.
- 수정
  1. wbrRoutes.js — 도구 강제 대신 `tool_choice:auto` + 시스템 지시(「반드시 submit_wbr_draft 도구로 제출」). 기본 모델을 은퇴 이름 대신 `SONNET_NOW()`(claude-sonnet-5-5)로. 응답의 model 값도 실제 사용 모델로.
  2. aiModelGuard.js — 안전망 ④: 어느 화면이든 도구 강제가 400 으로 거부되면 auto + 지시로 자동 재시도, 거부한 모델은 기억해 다음부터 처음부터 auto.
- 모델이 도구 대신 텍스트 JSON 으로 답해도 기존 parseDraft 가 받으므로 결과 형식은 동일.

## ② 배포단계
1. 백엔드 3개 파일 GitHub 푸시 → Railway "Success" 확인
2. 마이그레이션 없음 · 프런트 변경 없음 (Ctrl+Shift+R 불필요)

## ③ 테스트방법
- WBR › 팀별 주요이슈 › 「나의 기록으로 초안 만들기」 → 초안이 조직별(영업·지원·PM·창고·관리)로 채워지면 정상
- Railway 로그에 `[aiModelGuard] ... rejects forced tool_choice` 가 다른 화면에서 보이면 안전망이 작동한 것(정상)

## ④ 변경파일
| 레포 경로 | 비고 |
|---|---|
| `refatrix-api/src/routes/wbrRoutes.js` | 초안 호출: auto + 시스템 지시, 기본 모델 교체 |
| `refatrix-api/src/aiModelGuard.js` | ④ 도구 강제 거부 자동 재시도 |
| `refatrix-api/test/ai_model_guard.test.mjs` | ④ 테스트 2개 추가 |
| `refatrix-api/test/wbr_journal_draft_api.test.mjs` | ⑤-b 기대값 변경(강제 → auto+지시) |

## ⑤ 검증결과
- `node --check` 4개 파일 OK
- `node --test test/ai_model_guard.test.mjs` 5/5 통과(신규 ④ 포함)
- `node --test test/wbr_journal_draft.test.mjs` 통과
- `wbr_journal_draft_api.test.mjs`(실제 PostgreSQL 필요, TEST_PG_URL) — 이번 환경에서 미실행. 로컬/CI 에서 `TEST_PG_URL=... node --test test/wbr_journal_draft_api.test.mjs` 로 확인 권장

## ⑥ 결정사항
- 도구 강제를 없애도 스키마(tools)는 그대로 보내 JSON 깨짐 방지 효과 유지

## ⑦ 오픈이슈
- 다른 화면 기본 모델값에 은퇴 이름(sonnet-4-5, haiku-4-5)이 여전히 남아 있음(가드가 교체하므로 동작은 함). 정리는 별도 건으로.

## ⑧ 다음액션
- 배포 후 WBR 초안 1회 실행 확인
