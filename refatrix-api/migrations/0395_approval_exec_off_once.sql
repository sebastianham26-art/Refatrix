-- 0395 · 2026-12-16 Sebastian: 비용 문서에서 집행(재무) 단계를 뺀다
--   일시불(once) 문서: 집행 단계 없음 — 승인되면 예정 금액으로 집행완료 처리되고 대표이사 사후승인으로 넘어감(실제 지급은 재무 › 거래등록)
--   분할·정기 지급 문서는 회차별 지급일이 자금계획에 남아야 하므로 집행 유지
--   자동 생성 문서(커미션 지급승인 — 수령증으로 집행, 급여 지급승인)는 건드리지 않음
--   이미 승인되어 「집행 대기」인 일시불 문서는 서버 시작 때 집행 생략 처리(approvalRoutes repairNoAmountExec)
UPDATE approval_documents d SET exec_required = false
 WHERE d.deleted_at IS NULL AND d.exec_required = true AND COALESCE(d.payment_type,'once') = 'once'
   AND d.status IN ('draft','progress','approved') AND d.exec_status IN ('none','pending')
   AND NOT EXISTS (SELECT 1 FROM approval_payments p WHERE p.document_id = d.id AND p.status <> 'planned')
   AND NOT EXISTS (SELECT 1 FROM commission_approval_docs cp WHERE cp.document_id = d.id OR cp.settled_document_id = d.id)
   AND NOT EXISTS (SELECT 1 FROM hr_payroll_runs r WHERE r.document_id = d.id);
