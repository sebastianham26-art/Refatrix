// =====================================================================
// 2026-12-15 커미션 지급 요청 셀프 상신 — 순수 규칙 + 실제 PostgreSQL 종단 검증
//   실행: TEST_PG_URL=postgres://... node --test test/commission_selfreq_e2e.test.mjs   (전체 migrate 후)
//   흐름: 반제 완료월이 지나면(디렉터 월 확정 없이) 직원 영업사원이 본인 지급 요청 작성 → 상신
//         → Mauricio(검토·승인) → 디렉터 결재. 외부 커미셔너는 Mauricio 가 작성(→ 디렉터).
//         인보이스 내역·금액 수정 불가 · 결재 화면에 인보이스별 과거 지급 확인.
// =====================================================================
import { test, after } from 'node:test';
import assert from 'node:assert/strict';

const PG = process.env.TEST_PG_URL || '';
if (PG) process.env.DATABASE_URL = PG;
const SKIP = !PG;

after(async () => {
  if (!PG) return;
  const { pool } = await import('../src/db.js');
  await pool.end().catch(() => {});
  setTimeout(() => process.exit(process.exitCode || 0), 300);
});

// ── 순수 규칙 ──────────────────────────────────────────────────────────
test('R1 작성 권한 — 직원은 본인 · 외부 커미셔너는 검토자(hr_admin) · 디렉터는 전부', async () => {
  process.env.DATABASE_URL ||= 'postgres://x@localhost:1/x';
  const { requestDrafterRole: R, monthClosed } = await import('../src/routes/commissionRoutes.js');
  assert.equal(R({ role: 'sales', uid: 5, agentId: 5, agentIsCom: false, reviewerId: 9 }), 'self');
  assert.equal(R({ role: 'sales', uid: 5, agentId: 6, agentIsCom: false, reviewerId: 9 }), null, '다른 직원 것은 불가');
  assert.equal(R({ role: 'sales', uid: 5, agentId: 5, agentIsCom: true, reviewerId: 9 }), null, '커미셔너 본인은 작성 불가(Mauricio 작성)');
  assert.equal(R({ role: 'hr_admin', uid: 9, agentId: 7, agentIsCom: true, reviewerId: 9 }), 'reviewer');
  assert.equal(R({ role: 'treasury', uid: 9, agentId: 7, agentIsCom: true, reviewerId: 9 }), 'reviewer', '검토자로 지정된 사람');
  assert.equal(R({ role: 'hr_admin', uid: 9, agentId: 5, agentIsCom: false, reviewerId: 9 }), null, 'Mauricio 는 직원 것 작성 불가');
  assert.equal(R({ role: 'treasury', uid: 3, agentId: 7, agentIsCom: true, reviewerId: 9 }), null);
  assert.equal(R({ role: 'director', uid: 1, agentId: 7, agentIsCom: true, reviewerId: 9 }), 'director');
  assert.equal(monthClosed('2026-10', '2026-12-15'), true);
  assert.equal(monthClosed('2026-11', '2026-12-01'), true, '다음 달 1일부터');
  assert.equal(monthClosed('2026-12', '2026-12-31'), false);
  assert.equal(monthClosed('bad', '2026-12-31'), false);
});

// ── 실제 PostgreSQL 종단 ───────────────────────────────────────────────
const TAG = 'CSRTEST';
let app, query;
const ID = {}; const T = {};
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const mxNow = () => new Date(Date.now() - 6 * 3600 * 1000).toISOString().slice(0, 10);
const CUR = mxNow().slice(0, 7);
const CLOSED = '2026-10';

async function call(who, method, url, payload) {
  const res = await app.inject({ method, url, payload, headers: { authorization: 'Bearer ' + T[who] } });
  let body = null; try { body = res.json(); } catch { body = res.body; }
  return { code: res.statusCode, body };
}
async function ok(...a) { const r = await call(...a); assert.ok(r.code < 300, `${a[1]} ${a[2]} → ${r.code} ${JSON.stringify(r.body)}`); return r.body; }
const pendingOf = (det) => det.lines.filter((l) => l.status === 'pending').map((l) => l.user_id);

async function cleanup() {
  const U = `(SELECT id FROM users WHERE login_id LIKE 'csrtest%')`;
  const D = `(SELECT id FROM approval_documents WHERE drafter_id IN ${U})`;
  await query(`DELETE FROM commission_approval_docs WHERE agent_id IN ${U} OR created_by IN ${U}`);
  await query(`UPDATE approval_payments SET txn_id=NULL WHERE document_id IN ${D}`);
  await query(`DELETE FROM transactions WHERE created_by IN ${U} OR owner_id IN ${U}`);
  for (const t of ['approval_files', 'approval_events', 'approval_notifications', 'approval_lines', 'approval_viewers', 'approval_payments', 'approval_revisions', 'approval_addenda', 'approval_comments', 'approval_links']) {
    await query(`DELETE FROM ${t} WHERE document_id IN ${D}`);
  }
  await query(`UPDATE approval_documents SET parent_id=NULL WHERE drafter_id IN ${U}`);
  await query(`DELETE FROM approval_documents WHERE drafter_id IN ${U}`);
  await query(`DELETE FROM commission_payment_allocations WHERE payment_id IN (SELECT id FROM commission_payments WHERE agent_id IN ${U})`);
  await query(`DELETE FROM commission_payouts WHERE agent_id IN ${U}`);
  await query(`DELETE FROM commission_payments WHERE agent_id IN ${U}`);
  await query(`DELETE FROM commission_agent_periods WHERE user_id IN ${U}`);
  await query(`DELETE FROM commission_agents WHERE user_id IN ${U}`);
  await query(`DELETE FROM sales_payment_allocations WHERE invoice_id IN (SELECT id FROM sales_invoices WHERE memo LIKE '%${TAG}%')`);
  await query(`DELETE FROM sales_payments WHERE memo LIKE '%${TAG}%'`);
  await query(`DELETE FROM sales_invoices WHERE memo LIKE '%${TAG}%'`);
  await query(`DELETE FROM bonus_payouts WHERE user_id IN ${U} OR confirmed_by IN ${U} OR updated_by IN ${U}`);
  await query(`DELETE FROM commission_batches WHERE confirmed_by IN ${U}`);
  await query(`DELETE FROM audit_log WHERE user_id IN ${U}`);
  await query(`DELETE FROM user_page_access WHERE user_id IN ${U}`);
  await query(`DELETE FROM customers WHERE name LIKE '${TAG}%'`);
  await query(`DELETE FROM accounts WHERE name LIKE '${TAG}%'`);
  await query(`UPDATE approval_settings SET director_user_id=NULL, ceo_user_id=NULL, finance_user_id=NULL, reviewer_user_id=NULL
                WHERE director_user_id IN ${U} OR ceo_user_id IN ${U} OR finance_user_id IN ${U} OR reviewer_user_id IN ${U}`);
  await query(`DELETE FROM users WHERE login_id LIKE 'csrtest%'`);
}

test('E0 준비 — 디렉터·대표·재무·Mauricio(검토자)·직원 2명·외부 커미셔너 · 10월 완납 · 이번 달 완납', { skip: SKIP }, async () => {
  ({ query } = await import('../src/db.js'));
  const { buildApp } = await import('../src/server.js');
  app = buildApp(); await app.ready();
  await cleanup();
  const mk = async (name, role, login) => Number((await query(`INSERT INTO users (name, role, pin_hash, login_id) VALUES ($1,$2,'x',$3) RETURNING id`, [name, role, login])).rows[0].id);
  ID.dir = await mk(`${TAG}Sebastian`, 'director', 'csrtest_dir');
  ID.ceo = await mk(`${TAG}Jang`, 'socio', 'csrtest_ceo');
  ID.fin = await mk(`${TAG}Christopher`, 'treasury', 'csrtest_fin');
  ID.mau = await mk(`${TAG}Mauricio`, 'hr_admin', 'csrtest_mau');
  ID.rep = await mk(`${TAG}Oscar`, 'sales', 'csrtest_rep');
  ID.rep2 = await mk(`${TAG}Luis`, 'sales', 'csrtest_rep2');
  ID.com = await mk(`${TAG}Armando`, 'sales', 'csrtest_com');
  const page = (u, k, a) => query(`INSERT INTO user_page_access (user_id, page_key, device_req, access) VALUES ($1,$2,'anywhere',$3) ON CONFLICT DO NOTHING`, [u, k, a]);
  await page(ID.fin, 'commission', 'edit'); await page(ID.mau, 'commission', 'edit');
  for (const u of [ID.rep, ID.rep2, ID.com]) await page(u, 'commission', 'view');
  await page(ID.com, 'guiacom', 'view');   // 외부 커미셔너 표시
  await query(`UPDATE approval_settings SET director_user_id=$1, ceo_user_id=$2, finance_user_id=$3, reviewer_user_id=$4, ceo_pre_threshold=100000 WHERE id=1`, [ID.dir, ID.ceo, ID.fin, ID.mau]);
  for (const k of ['dir', 'ceo', 'fin', 'mau', 'rep', 'rep2', 'com']) T[k] = app.jwt.sign({ sub: ID[k] });
  ID.acc = Number((await query(`INSERT INTO accounts (name, type, currency, open_balance, created_by) VALUES ($1,'bank','MXN',0,$2) RETURNING id`, [`${TAG}은행`, ID.dir])).rows[0].id);
  const cust = async (n, owner) => Number((await query(`INSERT INTO customers (name, code, credit_days, owner_id, phone, created_by) VALUES ($1,$2,30,$3,'+52 81 0000 0000',$4) RETURNING id`, [`${TAG}${n}`, `${TAG}-${n}`, owner, ID.dir])).rows[0].id);
  ID.cRep = await cust('고객A', ID.rep); ID.cRep2 = await cust('고객B', ID.rep2); ID.cCom = await cust('고객C', ID.com);
  for (const u of [ID.rep, ID.rep2, ID.com]) {
    await query(`INSERT INTO commission_agents (user_id, default_rate, active, created_by, updated_by) VALUES ($1,4,true,$2,$2)`, [u, ID.dir]);
    await query(`INSERT INTO commission_agent_periods (user_id, start_date, end_date, basis, rate, match_on, created_by, updated_by) VALUES ($1,'2026-06-01',NULL,'collection',4,'invoice',$2,$2)`, [u, ID.dir]);
  }
  const inv = async (sat, cust, date, sub, payDate) => {
    const id = Number((await query(
      `INSERT INTO sales_invoices (sat_no, customer_id, inv_date, credit_days, due_date, subtotal_mxn, iva_mxn, total_mxn, status, owner_id, memo, created_by)
       VALUES ($1,$2,$3,30,$3::date+30,$4,$5,$6,'posted',$7,$8,$7) RETURNING id`, [sat, cust, date, sub, sub * 0.16, sub * 1.16, ID.dir, `${TAG} ${sat}`])).rows[0].id);
    if (payDate) {
      const p = Number((await query(`INSERT INTO sales_payments (customer_id, pay_date, account_id, amount, memo, created_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`, [cust, payDate, ID.acc, sub * 1.16, `${TAG} ${sat}`, ID.dir])).rows[0].id);
      await query(`INSERT INTO sales_payment_allocations (payment_id, invoice_id, amount) VALUES ($1,$2,$3)`, [p, id, sub * 1.16]);
    }
    return id;
  };
  ID.A = await inv('CSR-A', ID.cRep, '2026-09-10', 10000, '2026-10-12');   // Oscar 10월분 400
  ID.N = await inv('CSR-N', ID.cRep, `${CUR}-01`, 5000, `${CUR}-02`);      // Oscar 이번 달(아직 안 끝남) 200
  ID.B = await inv('CSR-B', ID.cRep2, '2026-09-15', 2500, '2026-10-20');   // Luis 10월분 100
  ID.C = await inv('CSR-C', ID.cCom, '2026-09-20', 7500, '2026-10-25');    // Armando(커미셔너) 10월분 300
  await query(`DELETE FROM commission_batches WHERE settle_ym IN ($1,$2)`, [CLOSED, CUR]);   // 디렉터 확정 없음
});

test('E1 영업사원 화면 — 본인만 · 지난달은 작성 가능 · 이번 달은 월 마감 후', { skip: SKIP }, async () => {
  const r = await ok('rep', 'GET', '/api/commission/requests');
  assert.deepEqual(r.agents.map((a) => a.id), [ID.rep], '본인만');
  assert.equal(r.drafter_role, 'self');
  const oct = r.months.find((m) => m.settle_ym === CLOSED);
  assert.equal(oct.can_create, true); assert.equal(oct.total, 400); assert.equal(oct.invoice_count, 1); assert.equal(oct.phase, 'none');
  const cur = r.months.find((m) => m.settle_ym === CUR);
  assert.equal(cur.can_create, false); assert.equal(cur.block, 'month_open');
  assert.equal((await call('rep', 'GET', `/api/commission/requests?agent_id=${ID.rep2}`)).code, 403, '다른 직원 조회 불가');
  // Mauricio 화면 = 외부 커미셔너만
  const m0 = await ok('mau', 'GET', '/api/commission/requests');
  const mine = new Set([ID.rep, ID.rep2, ID.com]);
  assert.deepEqual(m0.agents.filter((a) => mine.has(a.id)).map((a) => a.id), [ID.com], '직원 제외 · 외부 커미셔너만');
  assert.ok(m0.agents.every((a) => a.is_com), '목록은 모두 외부 커미셔너');
  const m = await ok('mau', 'GET', `/api/commission/requests?agent_id=${ID.com}`);
  assert.equal(m.drafter_role, 'reviewer');
  assert.equal(m.months.find((x) => x.settle_ym === CLOSED).total, 300);
  // 커미셔너 본인 화면: 본인 행 없음(작성은 Mauricio)
  const c = await ok('com', 'GET', '/api/commission/requests');
  assert.deepEqual(c.agents, []);
});

test('E2 권한·기간 — 남의 것·커미셔너 본인·이번 달은 막힘', { skip: SKIP }, async () => {
  const post = (who, agent, ym) => call(who, 'POST', '/api/commission/requests', { agent_id: agent, settle_ym: ym });
  assert.equal((await post('rep', ID.rep2, CLOSED)).code, 403);
  assert.equal((await post('rep', ID.com, CLOSED)).body.error, 'not_drafter');
  assert.equal((await post('com', ID.com, CLOSED)).body.error, 'not_drafter', '커미셔너 본인 작성 불가');
  assert.equal((await post('mau', ID.rep, CLOSED)).body.error, 'not_drafter', 'Mauricio 는 직원 것 작성 불가');
  assert.equal((await post('fin', ID.com, CLOSED)).code, 403);
  assert.equal((await post('rep', ID.rep, CUR)).body.error, 'month_not_closed');
  assert.equal((await query(`SELECT 1 FROM commission_batches WHERE settle_ym=$1`, [CLOSED])).rows.length, 0, '아직 확정 기록 없음');
});

test('E3 영업사원 본인 작성 → 기안자 = 본인 · 그 달 자동 확정 · 상태 조회는 본인만', { skip: SKIP }, async () => {
  const r = await ok('rep', 'POST', '/api/commission/requests', { agent_id: ID.rep, settle_ym: CLOSED });
  assert.equal(r.total, 400); assert.equal(r.drafter_role, 'self');
  ID.docRep = r.document_id;
  const d = (await query(`SELECT d.drafter_id, d.status, d.planned_total, c.name AS cat FROM approval_documents d LEFT JOIN approval_categories c ON c.id=d.category_id WHERE d.id=$1`, [ID.docRep])).rows[0];
  assert.equal(Number(d.drafter_id), ID.rep); assert.equal(d.status, 'draft'); assert.equal(Number(d.planned_total), 400); assert.equal(d.cat, '영업 커미션');
  const b = (await query(`SELECT status, to_char(pay_date,'YYYY-MM-DD') AS pay_date, confirmed_by FROM commission_batches WHERE settle_ym=$1`, [CLOSED])).rows[0];
  assert.equal(b.status, 'confirmed'); assert.equal(b.pay_date, '2026-11-15'); assert.equal(Number(b.confirmed_by), ID.rep);
  const st = await ok('rep', 'GET', `/api/commission/approval-docs?agent_id=${ID.rep}&settle_ym=${CLOSED}`);
  assert.equal(st.phase, 'draft');
  assert.equal((await call('rep', 'GET', `/api/commission/approval-docs?agent_id=${ID.rep2}&settle_ym=${CLOSED}`)).code, 403);
  assert.equal((await call('rep', 'POST', '/api/commission/requests', { agent_id: ID.rep, settle_ym: CLOSED })).body.error, 'approval_doc_active', '중복 작성 막힘');
  const lst = await ok('rep', 'GET', '/api/commission/requests');
  const oct = lst.months.find((m) => m.settle_ym === CLOSED);
  assert.equal(oct.phase, 'draft'); assert.equal(oct.can_create, false); assert.equal(oct.doc.id, ID.docRep);
  // 다른 직원(Luis)도 같은 달에 각자 작성 가능(달이 이미 확정돼도)
  const l = await ok('rep2', 'POST', '/api/commission/requests', { agent_id: ID.rep2, settle_ym: CLOSED });
  assert.equal(l.total, 100);
});

test('E4 내역·금액 수정 불가 — 임시저장 편집은 무시 · 결재 중 내용 수정은 거부', { skip: SKIP }, async () => {
  const det = await ok('rep', 'GET', `/api/approvals/${ID.docRep}`);
  assert.equal(det.commission.locked, true);
  const d = det.doc;
  const put = await ok('rep', 'PUT', `/api/approvals/${ID.docRep}`, {
    title: '내 마음대로', vendor: 'x', category_id: d.category_id, orig_sub: 999, iva_applied: true, pay_method: '계좌이체',
    payment_type: 'once', pay_due: '2026-12-31', currency: 'MXN', body: '수정', refs: [ID.fin],
  });
  assert.equal(put.commission_locked, true);
  const a = (await query(`SELECT title, planned_total, iva_applied, pay_method, to_char(pay_due,'YYYY-MM-DD') AS pay_due FROM approval_documents WHERE id=$1`, [ID.docRep])).rows[0];
  assert.equal(Number(a.planned_total), 400); assert.equal(a.iva_applied, false); assert.equal(a.pay_method, '현금'); assert.equal(a.pay_due, '2026-11-15');
  assert.match(a.title, /커미션 지급 승인 · CSRTESTOscar/);
  const pays = (await query(`SELECT planned_amount FROM approval_payments WHERE document_id=$1`, [ID.docRep])).rows;
  assert.deepEqual(pays.map((p) => Number(p.planned_amount)), [400]);
  const v = (await query(`SELECT user_id, kind FROM approval_viewers WHERE document_id=$1`, [ID.docRep])).rows;
  assert.ok(v.some((x) => Number(x.user_id) === ID.fin), '참조는 반영');
});

test('E5 상신 → Mauricio 검토·승인 → 디렉터 결재 · Mauricio 는 과거 지급 확인 · 내용 수정 거부', { skip: SKIP }, async () => {
  await ok('rep', 'POST', `/api/approvals/${ID.docRep}/submit`, {});
  let det = await ok('rep', 'GET', `/api/approvals/${ID.docRep}`);
  const main = det.lines.filter((l) => !['draft', 'post_ceo'].includes(l.step_type)).sort((x, y) => x.step_order - y.step_order);
  assert.deepEqual(main.map((l) => [l.step_type, l.user_id]), [['approve', ID.mau], ['director', ID.dir]], '결재선 = Mauricio → 디렉터');
  assert.deepEqual(pendingOf(det), [ID.mau]);
  const md = await ok('mau', 'GET', `/api/approvals/${ID.docRep}`);
  assert.ok(md.commission.history, '과거 지급 확인 데이터');
  assert.deepEqual(md.commission.history[ID.A], { paid: [], docs: [] }, '과거 지급 없음');
  const c = await call('mau', 'PUT', `/api/approvals/${ID.docRep}/content`, { title: md.doc.title, category_id: md.doc.category_id, orig_sub: 1, iva_applied: false, currency: 'MXN', payment_type: 'once', pay_due: '2026-11-15' });
  assert.equal(c.body.detail, 'commission_locked');
  await ok('mau', 'POST', `/api/approvals/${ID.docRep}/act`, { action: 'approve' });
  det = await ok('dir', 'GET', `/api/approvals/${ID.docRep}`);
  assert.deepEqual(pendingOf(det), [ID.dir]);
  await ok('dir', 'POST', `/api/approvals/${ID.docRep}/act`, { action: 'approve' });
  for (let i = 0; i < 3; i++) {   // 대표이사 사전승인 등 남은 단계(기준액 미만이면 없음)
    det = await ok('dir', 'GET', `/api/approvals/${ID.docRep}`);
    if (det.doc.status !== 'progress') break;
    const who = Object.keys(ID).find((k) => T[k] && ID[k] === pendingOf(det)[0]);
    await ok(who, 'POST', `/api/approvals/${ID.docRep}/act`, { action: 'approve' });
  }
  assert.equal(det.doc.status, 'approved');
  const st = await ok('rep', 'GET', `/api/commission/approval-docs?agent_id=${ID.rep}&settle_ym=${CLOSED}`);
  assert.equal(st.phase, 'approved');
});

test('E6 외부 커미셔너 — Mauricio 가 작성 → 결재선은 디렉터(본인 칸 생략)', { skip: SKIP }, async () => {
  const r = await ok('mau', 'POST', '/api/commission/requests', { agent_id: ID.com, settle_ym: CLOSED });
  assert.equal(r.total, 300); assert.equal(r.drafter_role, 'reviewer');
  ID.docCom = r.document_id;
  assert.equal(Number((await query(`SELECT drafter_id FROM approval_documents WHERE id=$1`, [ID.docCom])).rows[0].drafter_id), ID.mau);
  await ok('mau', 'POST', `/api/approvals/${ID.docCom}/submit`, {});
  const det = await ok('mau', 'GET', `/api/approvals/${ID.docCom}`);
  const main = det.lines.filter((l) => !['draft', 'post_ceo'].includes(l.step_type));
  assert.deepEqual(main.map((l) => [l.step_type, l.user_id]), [['director', ID.dir]]);
  assert.deepEqual(pendingOf(det), [ID.dir]);
  const m = await ok('mau', 'GET', `/api/commission/requests?agent_id=${ID.com}`);
  assert.equal(m.months.find((x) => x.settle_ym === CLOSED).phase, 'progress');
});

test('E7 과거 지급 확인 — 이미 지급된 인보이스 · 다른 지급승인 문서에 올라간 인보이스 표시', { skip: SKIP }, async () => {
  // Armando 인보이스 C 가 예전에 다른 전표로 지급된 기록(이중 지급 의심)
  const pay = Number((await query(`INSERT INTO commission_payments (agent_id, amount, settled, paid_date, note, evi_name, evi_mime, evi_data, created_by)
    VALUES ($1,300,300,'2026-08-15','옛 지급','r.png','image/png','AA==',$2) RETURNING id`, [ID.com, ID.dir])).rows[0].id);
  await query(`INSERT INTO commission_payment_allocations (payment_id, invoice_id, amount) VALUES ($1,$2,300)`, [pay, ID.C]);
  // 인보이스 C 를 담은 다른 지급승인 문서(진행 중) — Luis 의 10월 문서 스냅샷에 C 를 넣어 흉내
  const lr = (await query(`SELECT id, snapshot FROM commission_approval_docs WHERE agent_id=$1 AND settle_ym=$2`, [ID.rep2, CLOSED])).rows[0];
  const s = JSON.parse(lr.snapshot); s.lines.push({ invoice_id: ID.C, sat_no: 'CSR-C', expected: 300 });
  await query(`UPDATE commission_approval_docs SET snapshot=$2 WHERE id=$1`, [lr.id, JSON.stringify(s)]);
  const md = await ok('mau', 'GET', `/api/approvals/${ID.docCom}`);
  const h = md.commission.history[ID.C];
  assert.equal(h.paid.length, 1); assert.equal(h.paid[0].amount, 300); assert.equal(h.paid[0].paid_date, '2026-08-15'); assert.equal(h.paid[0].payment_id, pay);
  assert.equal(h.docs.length, 1); assert.equal(h.docs[0].settle_ym, CLOSED); assert.equal(h.docs[0].agent_name, `${TAG}Luis`); assert.equal(h.docs[0].phase, 'draft');
  // 자기 문서는 다른 문서 목록에 안 나온다
  const own = await ok('dir', 'GET', `/api/approvals/${ID.docRep}`);
  assert.deepEqual(own.commission.history[ID.A].docs, []);
  // 되돌리기(아래 지급 단계에 영향 없게)
  await query(`DELETE FROM commission_payment_allocations WHERE payment_id=$1`, [pay]);
  await query(`DELETE FROM commission_payments WHERE id=$1`, [pay]);
});

test('E8 승인된 요청 → 수령증 업로드로 지급 마감 · 마감 뒤 이 문서 자신의 지급은 「과거 지급」에서 제외', { skip: SKIP }, async () => {
  const r = await ok('fin', 'POST', `/api/commission/approval-docs/${ID.docRep}/settle`, { paid_date: '2026-11-15', evidence: PNG });
  assert.equal(r.commission_settled, 400);
  const st = await ok('rep', 'GET', '/api/commission/requests');
  assert.equal(st.months.find((m) => m.settle_ym === CLOSED).phase, 'settled');
  const det = await ok('mau', 'GET', `/api/approvals/${ID.docRep}`);
  assert.deepEqual(det.commission.history[ID.A].paid, [], '자기 지급은 제외');
});

test('E9 정리', { skip: SKIP }, async () => { await cleanup(); });
