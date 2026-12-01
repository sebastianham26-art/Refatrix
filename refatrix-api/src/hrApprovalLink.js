// 전자결재 문서 ↔ 인사 신청(휴가·외출) 연결 — 결재 화면 전용 양식과 승인자 급여 공제 결정.
//   재기안(parent_id 사슬)도 원래 신청에 연결된다. approvalRoutes·hrRoutes 둘 다 쓴다(순환 import 방지용 별도 모듈).
export async function hrLinkForDoc(q, docId) {
  let cur = Number(docId);
  for (let i = 0; i < 20 && cur; i++) {
    let r = null;
    try { r = (await q(`SELECT id FROM hr_outing_requests WHERE document_id=$1 LIMIT 1`, [cur])).rows[0]; } catch (e) { if (!(e && e.code === '42P01')) throw e; }
    if (r) return { kind: 'outing', id: Number(r.id) };
    try { r = (await q(`SELECT id FROM hr_leave_requests WHERE document_id=$1 LIMIT 1`, [cur])).rows[0]; } catch (e) { if (!(e && e.code === '42P01')) throw e; }
    if (r) return { kind: 'leave', id: Number(r.id) };
    const p = (await q(`SELECT parent_id FROM approval_documents WHERE id=$1`, [cur])).rows[0];
    cur = p && p.parent_id ? Number(p.parent_id) : 0;
  }
  return null;
}
// 승인 완료 직전 확인: 급여 공제 결정이 필요한 신청인데 아직 결정이 없으면 이유를 돌려준다.
//   외출 = 항상 필요 · 휴가 = 허가(permiso)만(연차 휴가는 급여 공제 없음)
export async function hrDecisionMissing(q, docId) {
  const l = await hrLinkForDoc(q, docId);
  if (!l) return null;
  try {
    if (l.kind === 'outing') {
      const r = (await q(`SELECT decided_deduct FROM hr_outing_requests WHERE id=$1`, [l.id])).rows[0];
      return r && r.decided_deduct == null ? 'outing' : null;
    }
    const r = (await q(`SELECT leave_type, decided_deduct, deduct_pref FROM hr_leave_requests WHERE id=$1`, [l.id])).rows[0];
    return r && r.leave_type !== 'vacaciones' && r.deduct_pref && r.decided_deduct == null ? 'leave' : null;
  } catch (e) { if (e && e.code === '42703') return null; throw e; }   // 0353 전
}
