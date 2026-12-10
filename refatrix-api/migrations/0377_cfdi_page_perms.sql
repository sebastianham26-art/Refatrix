-- =====================================================================
-- 0377 · CFDI 화면 사용자별 권한 (2026-12-10, Sebastian)
--   · 'cfdi'          = CFDI 발행 (SAT)      — 열람: 조회·PDF · 수정: 발행·취소·REP·메일
--   · 'cfdi_received' = 인보이스 내역 (SAT) — 열람: 목록·PDF · 수정: 발행분 연결·연결 취소·무시   (0373 부터 있던 키)
--   지금까지 CFDI 발행 화면은 수금/정산·매출·재무 권한으로 열렸고 발행은 역할(디렉터·영업지원·재무·인사총무재무)로 정해졌다.
--   → 지금 열리는 사람은 그대로 열리게 'cfdi' 를 채워 둔다: 발행 역할이면서 그 권한 중 하나가 '수정'이면 수정, 아니면 열람.
--   이후 사용자·권한 화면에서 사람마다 조정. 여러 번 돌려도 안전(이미 있는 'cfdi' 행은 건드리지 않음).
-- =====================================================================
INSERT INTO user_page_access (user_id, page_key, device_req, access)
SELECT u.id, 'cfdi',
       CASE WHEN bool_or(p.device_req = 'anywhere') THEN 'anywhere' ELSE 'registered_only' END,
       CASE WHEN u.role IN ('sales_support','treasury','hr_admin') AND bool_or(COALESCE(p.access,'edit') = 'edit') THEN 'edit' ELSE 'view' END
  FROM users u
  JOIN user_page_access p ON p.user_id = u.id AND p.page_key IN ('settlement','sales','transactions') AND p.device_req <> 'blocked'
 WHERE u.role <> 'director'
 GROUP BY u.id, u.role
ON CONFLICT (user_id, page_key) DO NOTHING;
