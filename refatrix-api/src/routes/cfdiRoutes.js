// =====================================================================
// Refatrix ERP · cfdiRoutes.js — /api/cfdi/* (2026-12-08 · 0371)
//   재무 › CFDI 발행(SAT) — 판매(I) · 취소 · Nota de crédito(E) · REP(P) · 고객 세무정보 · 설정
//   발행·취소요청: director · sales_support · treasury · hr_admin  (화면 열람: 수금/정산 또는 매출 화면 권한)
//   SAT 취소: 디렉터 + 본인 PIN · 설정: 디렉터
// =====================================================================
import { query, withTx } from '../db.js';
import { authGuard, requirePageAny, requireDirector } from '../middleware/authGuard.js';
import { pageAllowed } from '../permissions.js';
import { canViewTeam } from '../teams.js';
import { logEvent } from '../audit.js';
import { verifyPin } from '../auth.js';
import { fa, faConfig, faReady, stampBalance } from '../fiscalapi.js';
import { SONNET_NOW } from '../aiModelGuard.js';
import {
  PAYMENT_FORMS, CANCEL_REASONS, TAX_REGIMES, CFDI_USES, normRfc, isZip, isSatCode, cleanName, hasCompanySuffix, planSatCodes, planSatPaste,
  BANKS, BANK_FORMS,
} from '../cfdi.js';
import {
  canIssue, ISSUER_ROLES, loadSettings, previewIngreso, stampIngreso, retryDoc, cancelDoc, refreshStatus, sendEmail, getFile,
  previewEgreso, stampEgreso, previewRep, stampRep, pendingSales, pendingNc, pendingRep, listDocs, invoiceDocs, kpis, rebuildPdf, abandonDoc, draftIngresoPdf, importByUuid,
} from '../cfdiService.js';
import { mailReady, smtpConfig, verifySmtp, sendMail, splitEmails } from '../cfdiMail.js';

// 2026-12-10 · CFDI 발행 (SAT) 화면 = 사용자별 권한 'cfdi' (0377 이 기존 사용자에게 채움)
const VIEW_PAGES = ['cfdi'];
const VIEW = requirePageAny(VIEW_PAGES);
// 인보이스 출력(매출 확정 목록 등)은 예전처럼 수금/정산·매출·재무 권한으로도 열림
const PRINT_PAGES = ['cfdi', 'cfdi_received', 'settlement', 'sales', 'transactions'];
// 인쇄 전용(2026-12-09): 「매출 확정 목록 › 인보이스 출력」 — 견적(quote) 권한 영업도 같은 CFDI 양식을 보도록.
//   CFDI 화면 권한이 없고 견적 권한만 있으면 자기 가시 팀 고객의 인보이스만(매출 확정 목록과 같은 기준).
const PRINT = async (req, reply) => {
  const { perm, isRegistered } = req.ctx;
  if (perm.role === 'director') return;
  if (PRINT_PAGES.some((k) => pageAllowed(perm, k, isRegistered))) return;
  if (pageAllowed(perm, 'quote', isRegistered)) { req.cfdiTeamCheck = true; return; }
  return reply.code(403).send({ error: 'forbidden', page: VIEW_PAGES[0] });
};
async function printTeamOk(req, { invoiceId = null, docId = null }) {
  if (!req.cfdiTeamCheck) return true;
  const r = invoiceId
    ? (await query(`SELECT c.team_id FROM sales_invoices s JOIN customers c ON c.id=s.customer_id WHERE s.id=$1`, [invoiceId])).rows[0]
    : (await query(`SELECT c.team_id FROM cfdi_documents d JOIN customers c ON c.id=d.customer_id WHERE d.id=$1`, [docId])).rows[0];
  return !!r && canViewTeam(req.ctx.perm, r.team_id);
}
function needIssuer(req, reply, done) {
  if (!canIssue(req.ctx.perm)) return reply.code(403).send({ error: 'cfdi_role', note: 'CFDI 발행 권한이 없습니다 — 사용자·권한 › 인보이스 (SAT) › 「CFDI 발행 (SAT)」를 「수정」으로 받아야 합니다' });
  done();
}
const uid = (req) => ({ userId: req.ctx.perm.userId });
const send = (reply, out) => {
  if (out && out.error) {
    const code = out.error === 'not_found' ? 404 : out.error === 'not_configured' ? 409 : ['unknown_result'].includes(out.error) ? 202 : 409;
    return reply.code(code).send(out);
  }
  return out;
};

export default async function cfdiRoutes(app) {
  // ── 메타 ──────────────────────────────────────────────────────────
  app.get('/api/cfdi/meta', { preHandler: [authGuard, VIEW] }, async (req) => {
    let s = null; try { s = await loadSettings(); } catch (_) { s = null; }
    const cfg = faConfig();
    return {
      ready: faReady(), env: cfg.env, migrated: !!s && s.id === 1 && 'next_folio_i' in s,
      can_issue: canIssue(req.ctx.perm), is_director: req.ctx.perm.role === 'director', issuer_roles: ISSUER_ROLES,
      settings: s ? { issuer_id: s.issuer_id, issuer_name: s.issuer_name, issuer_rfc: s.issuer_rfc, expedition_zip: s.expedition_zip,
        serie_i: s.serie_i, serie_e: s.serie_e, serie_p: s.serie_p, auto_email: s.auto_email, go_live: s.go_live || null,
        mail_from: s.mail_from || null } : null,
      mail_ready: mailReady(), smtp_user: smtpConfig().user || null,
      catalogs: { payment_forms: PAYMENT_FORMS, cancel_reasons: CANCEL_REASONS, tax_regimes: TAX_REGIMES, cfdi_uses: CFDI_USES, banks: BANKS, bank_forms: BANK_FORMS },
    };
  });

  app.get('/api/cfdi/kpis', { preHandler: [authGuard, VIEW] }, async () => {
    const k = await kpis();
    const [ps, pn, pr] = await Promise.all([pendingSales(), pendingNc(), pendingRep()]);
    return { ...k, unstamped_sales: ps.length, pending_nc: pn.length, pending_rep: pr.length, rep_urgent: pr.filter((x) => x.days_left != null && x.days_left <= 3).length };
  });

  // ── 판매 인보이스 ─────────────────────────────────────────────────
  app.get('/api/cfdi/invoice/:id', { preHandler: [authGuard, PRINT] }, async (req, reply) => {
    if (!(await printTeamOk(req, { invoiceId: Number(req.params.id) }))) return reply.code(403).send({ error: 'forbidden_team' });
    return send(reply, await invoiceDocs(Number(req.params.id)));
  });
  app.post('/api/cfdi/invoice/:id/preview', { preHandler: [authGuard, VIEW] }, async (req, reply) => send(reply, await previewIngreso(Number(req.params.id), req.body || {})));
  app.post('/api/cfdi/invoice/:id/stamp', { preHandler: [authGuard, VIEW, needIssuer] }, async (req, reply) => send(reply, await stampIngreso(Number(req.params.id), req.body || {}, uid(req))));

  // ── 문서 공통 ─────────────────────────────────────────────────────
  app.get('/api/cfdi/docs', { preHandler: [authGuard, VIEW] }, async (req) => ({ items: await listDocs(req.query || {}) }));
  app.post('/api/cfdi/docs/:id/retry', { preHandler: [authGuard, VIEW, needIssuer] }, async (req, reply) => send(reply, await retryDoc(Number(req.params.id), uid(req))));
  app.post('/api/cfdi/docs/:id/status', { preHandler: [authGuard, VIEW] }, async (req, reply) => send(reply, await refreshStatus(Number(req.params.id))));
  app.post('/api/cfdi/docs/:id/send', { preHandler: [authGuard, VIEW, needIssuer] }, async (req, reply) => {
    const d = (await query(`SELECT * FROM cfdi_documents WHERE id=$1`, [Number(req.params.id)])).rows[0];
    if (!d) return reply.code(404).send({ error: 'not_found' });
    return send(reply, await sendEmail(d, (req.body && req.body.email) || d.email_to));
  });
  // 발행 전 Prefactura PDF (저장·번호 소모 없음) — 화면 접근 권한이면 누구나(영업 포함)
  app.post('/api/cfdi/invoice/:id/draft-pdf', { preHandler: [authGuard, PRINT] }, async (req, reply) => {
    if (!(await printTeamOk(req, { invoiceId: Number(req.params.id) }))) return reply.code(403).send({ error: 'forbidden_team' });
    const b = req.body || {};
    return send(reply, await draftIngresoPdf(Number(req.params.id), { method: b.method, form: b.form, use: b.use, customer_po: b.customer_po }));
  });
  // ERP 밖(FiscalAPI 대시보드 등)에서 발행해 SAT 번호(UUID)만 입력한 매출 → FiscalAPI 에서 찾아 XML 가져와 연결 (2026-12-09)
  app.post('/api/cfdi/invoice/:id/import-uuid', { preHandler: [authGuard, PRINT] }, async (req, reply) => {
    if (!(await printTeamOk(req, { invoiceId: Number(req.params.id) }))) return reply.code(403).send({ error: 'forbidden_team' });
    return send(reply, await importByUuid(Number(req.params.id), uid(req)));
  });
  // 인쇄본(PDF)만 다시 만들기 — 설정(은행·문의처·Clave SAT 설명)을 바꾼 뒤
  app.post('/api/cfdi/docs/:id/pdf', { preHandler: [authGuard, VIEW, needIssuer] }, async (req, reply) => send(reply, await rebuildPdf(Number(req.params.id))));
  // 다른 환경(test↔live)에서 남은 「결과 모름」 정리 — 디렉터
  app.post('/api/cfdi/docs/:id/abandon', { preHandler: [authGuard, requireDirector] }, async (req, reply) => send(reply, await abandonDoc(Number(req.params.id), uid(req))));
  app.get('/api/cfdi/docs/:id/file/:kind', { preHandler: [authGuard, PRINT] }, async (req, reply) => {
    if (!(await printTeamOk(req, { docId: Number(req.params.id) }))) return reply.code(403).send({ error: 'forbidden_team' });
    const kind = String(req.params.kind);
    if (!['xml', 'pdf', 'ack'].includes(kind)) return reply.code(400).send({ error: 'bad_kind' });
    return send(reply, await getFile(Number(req.params.id), kind));
  });
  // SAT 취소 — 디렉터 + 본인 PIN
  app.post('/api/cfdi/docs/:id/cancel', { preHandler: [authGuard, requireDirector] }, async (req, reply) => {
    const b = req.body || {};
    const me = (await query(`SELECT pin_hash FROM users WHERE id=$1 AND deleted_at IS NULL`, [req.ctx.perm.userId])).rows[0];
    if (!me || !verifyPin(String(b.pin || ''), me.pin_hash)) return reply.code(403).send({ error: 'bad_pin', note: 'PIN 이 올바르지 않습니다' });
    return send(reply, await cancelDoc(Number(req.params.id), { reason: String(b.reason || ''), replacementUuid: b.replacement_uuid }, uid(req)));
  });

  // ── 대기 목록 ─────────────────────────────────────────────────────
  app.get('/api/cfdi/pending/sales', { preHandler: [authGuard, VIEW] }, async () => ({ items: await pendingSales() }));
  app.get('/api/cfdi/pending/nc', { preHandler: [authGuard, VIEW] }, async () => ({ items: await pendingNc() }));
  app.get('/api/cfdi/pending/rep', { preHandler: [authGuard, VIEW] }, async () => ({ items: await pendingRep() }));

  // ── Egreso · REP ──────────────────────────────────────────────────
  app.post('/api/cfdi/nc/:id/preview', { preHandler: [authGuard, VIEW] }, async (req, reply) => send(reply, await previewEgreso(Number(req.params.id), req.body || {})));
  app.post('/api/cfdi/nc/:id/stamp', { preHandler: [authGuard, VIEW, needIssuer] }, async (req, reply) => send(reply, await stampEgreso(Number(req.params.id), req.body || {}, uid(req))));
  app.post('/api/cfdi/rep/:paymentId/preview', { preHandler: [authGuard, VIEW] }, async (req, reply) => send(reply, await previewRep(Number(req.params.paymentId), req.body || {})));
  app.post('/api/cfdi/rep/:paymentId/stamp', { preHandler: [authGuard, VIEW, needIssuer] }, async (req, reply) => send(reply, await stampRep(Number(req.params.paymentId), req.body || {}, uid(req))));

  // ── 설정(디렉터) ──────────────────────────────────────────────────
  app.get('/api/cfdi/settings', { preHandler: [authGuard, VIEW] }, async () => {
    const s = await loadSettings();
    const accounts = (await query(`SELECT id, name, type, currency, cfdi_payment_form, bank_rfc, bank_clabe FROM accounts WHERE deleted_at IS NULL AND currency='MXN' ORDER BY name`)).rows;
    const missing = (await query(
      `SELECT p.id, p.code, p.name, COUNT(DISTINCT l.invoice_id)::int AS invoices
         FROM products p JOIN sales_invoice_lines l ON l.product_id=p.id JOIN sales_invoices s ON s.id=l.invoice_id
        WHERE s.deleted_at IS NULL AND s.inv_date >= (now() AT TIME ZONE 'America/Mexico_City')::date - 180
          AND (p.sat_code IS NULL OR p.sat_code !~ '^[0-9]{8}$')
          AND upper(p.code) NOT LIKE 'PRO%'   -- 2026-12-08e · PRO 판촉물은 판매가 아니다(CFDI 품목에서 빠짐)
        GROUP BY p.id, p.code, p.name ORDER BY invoices DESC, p.code LIMIT 200`)).rows;
    return { settings: { ...s, go_live_date: s.go_live || null, rep_ext_from: s.rep_from || null }, accounts, products_missing_satcode: missing };
  });
  app.put('/api/cfdi/settings', { preHandler: [authGuard, requireDirector] }, async (req, reply) => {
    const b = req.body || {};
    const zip = String(b.expedition_zip || '').trim();
    if (zip && !isZip(zip)) return reply.code(400).send({ error: 'bad_zip', note: '발행지 CP 는 숫자 5자리' });
    const ser = (v, d) => (String(v || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 10) || d);
    const golive = /^\d{4}-\d{2}-\d{2}$/.test(String(b.go_live_date || '')) ? b.go_live_date : null;
    const repFrom = /^\d{4}-\d{2}-\d{2}$/.test(String(b.rep_ext_from || '')) ? b.rep_ext_from : null;   // 0381
    await query(
      `UPDATE cfdi_settings SET issuer_id=COALESCE($1,issuer_id), issuer_rfc=COALESCE($2,issuer_rfc), issuer_name=COALESCE($3,issuer_name), issuer_regime=COALESCE($4,issuer_regime),
              expedition_zip=$5, serie_i=$6, serie_e=$7, serie_p=$8, default_unit=$9, nc_payment_form=$10, auto_email=$11, go_live_date=$12,
              updated_by=$13, updated_at=now(), rep_ext_from=$14 WHERE id=1`,
      [b.issuer_id || null, b.issuer_rfc || null, b.issuer_name || null, b.issuer_regime || null, zip || null,
        ser(b.serie_i, 'R'), ser(b.serie_e, 'NC'), ser(b.serie_p, 'P'), String(b.default_unit || 'H87').trim().toUpperCase().slice(0, 5) || 'H87',
        PAYMENT_FORMS[b.nc_payment_form] && b.nc_payment_form !== '99' ? b.nc_payment_form : '15', b.auto_email !== false, golive, req.ctx.perm.userId, repFrom]);
    await logEvent({ userId: req.ctx.perm.userId, action: 'update', target: 'cfdi_settings', detail: { expedition_zip: zip, issuer_id: b.issuer_id || undefined, go_live_date: golive, rep_ext_from: repFrom } });
    return { ok: true, settings: await loadSettings() };
  });
  // 인쇄본 표시 정보 · 메일 발송 주소 (2026-12-09 · 0372)
  app.put('/api/cfdi/settings/print-mail', { preHandler: [authGuard, requireDirector] }, async (req, reply) => {
    const b = req.body || {};
    const t = (v, n = 200) => { const x = String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, n); return x || null; };
    const one = (v, label) => {
      const x = splitEmails(v);
      if (x.bad.length) throw Object.assign(new Error('bad_email'), { note: `${label} 형식이 틀렸습니다: ${x.bad.join(', ')}` });
      return x.ok;
    };
    let from, cc, bcc, replyTo, inqEmail;
    try {
      from = one(b.mail_from, '보내는 주소'); cc = one(b.mail_cc, '참조(CC)'); bcc = one(b.mail_bcc, '숨은참조(BCC)');
      replyTo = one(b.mail_reply_to, '회신 주소'); inqEmail = one(b.inquiry_email, '문의 메일');
    } catch (e) { return reply.code(400).send({ error: 'bad_email', note: e.note }); }
    if (from.length > 1 || replyTo.length > 1 || inqEmail.length > 1) return reply.code(400).send({ error: 'bad_email', note: '보내는 주소·회신 주소·문의 메일은 하나만' });
    const wa = t(b.inquiry_whatsapp, 30);
    if (wa && String(wa).replace(/\D/g, '').length < 10) return reply.code(400).send({ error: 'bad_phone', note: '문의 WhatsApp 은 10자리 이상 번호(+52 81 …)' });
    const clabe = t(b.bank_clabe, 30);
    if (clabe && !/^\d{18}$/.test(clabe.replace(/\s/g, ''))) return reply.code(400).send({ error: 'bad_clabe', note: 'CLABE 는 숫자 18자리' });
    const sat = {};
    const src = b.sat_desc && typeof b.sat_desc === 'object' ? b.sat_desc : {};
    for (const [k, v] of Object.entries(src)) { const code = String(k).trim(); const d = t(v, 80); if (/^\d{8}$/.test(code) && d) sat[code] = d; }
    await query(
      `UPDATE cfdi_settings SET issuer_display_name=$1, issuer_address=$2, bank_name=$3, bank_account=$4, bank_clabe=$5, bank_beneficiary=$6,
              inquiry_label=$7, inquiry_whatsapp=$8, inquiry_email=$9, sat_desc=$10, mail_from=$11, mail_from_name=$12, mail_cc=$13, mail_bcc=$14, mail_reply_to=$15,
              updated_by=$16, updated_at=now() WHERE id=1`,
      [t(b.issuer_display_name, 80), t(b.issuer_address, 300), t(b.bank_name, 60), t(b.bank_account, 30), clabe ? clabe.replace(/\s/g, '') : null, t(b.bank_beneficiary, 120),
        t(b.inquiry_label, 60), wa, inqEmail[0] || null, JSON.stringify(sat), from[0] || null, t(b.mail_from_name, 80),
        cc.join(', ') || null, bcc.join(', ') || null, replyTo[0] || null, req.ctx.perm.userId]);
    await logEvent({ userId: req.ctx.perm.userId, action: 'update', target: 'cfdi_settings', detail: { print_mail: true, mail_from: from[0] || null } });
    return { ok: true, settings: await loadSettings() };
  });
  // 메일 시험 발송(디렉터) — SMTP 접속·보내는 주소가 맞는지 확인
  app.post('/api/cfdi/mail/test', { preHandler: [authGuard, requireDirector] }, async (req, reply) => {
    const to = String((req.body && req.body.to) || '').trim();
    const v = await verifySmtp();
    if (!v.ok) return reply.code(409).send({ error: 'smtp', note: v.note });
    const s = await loadSettings();
    const r = await sendMail({ settings: s, to, subject: 'Prueba de envío · Refatrix ERP (CFDI)',
      html: '<p>Prueba de envío de correo desde Refatrix ERP. Si recibió este mensaje, la configuración de correo para facturas CFDI funciona.</p>',
      text: 'Prueba de envío de correo desde Refatrix ERP. Si recibió este mensaje, la configuración de correo para facturas CFDI funciona.' });
    return r.ok ? { ok: true, note: `${to} 로 시험 메일을 보냈습니다` } : reply.code(409).send({ error: 'mail_failed', note: r.note });
  });
  app.put('/api/cfdi/accounts/:id/payment-form', { preHandler: [authGuard, requireDirector] }, async (req, reply) => {
    const b = req.body || {};
    // 2026-12-15 · 은행 RFC · 계좌번호(CLABE) — REP RfcEmisorCtaBen · CtaBeneficiario (보낸 값만 바꿈)
    if (b.bank_rfc !== undefined || b.bank_clabe !== undefined) {
      const rfc = String(b.bank_rfc || '').trim().toUpperCase(), acc = String(b.bank_clabe || '').replace(/[\s-]/g, '');
      if (rfc && !/^[A-ZÑ&]{3}[0-9]{6}[A-Z0-9]{3}$/.test(rfc)) return reply.code(400).send({ error: 'bad_rfc', note: '은행 RFC 는 12자리(예: BBA830831LJ2)' });
      if (acc && !/^(\d{10}|\d{11}|\d{15}|\d{16}|\d{18})$/.test(acc)) return reply.code(400).send({ error: 'bad_account', note: '계좌번호는 숫자 10·11·15·16·18자리(CLABE 18자리)' });
      const sets = [], args = [Number(req.params.id)];
      if (b.bank_rfc !== undefined) { args.push(rfc || null); sets.push(`bank_rfc=$${args.length}`); }
      if (b.bank_clabe !== undefined) { args.push(acc || null); sets.push(`bank_clabe=$${args.length}`); }
      await query(`UPDATE accounts SET ${sets.join(', ')} WHERE id=$1`, args);
      if (b.form === undefined) return { ok: true };
    }
    const f = String(b.form || '').trim();
    if (f && (!PAYMENT_FORMS[f] || f === '99')) return reply.code(400).send({ error: 'bad_form' });
    await query(`UPDATE accounts SET cfdi_payment_form=$1 WHERE id=$2`, [f || null, Number(req.params.id)]);
    return { ok: true };
  });
  // FiscalAPI 연결 확인 · 발행자 목록
  app.get('/api/cfdi/fiscalapi/me', { preHandler: [authGuard, VIEW] }, async () => {
    const cfg = faConfig();
    if (!faReady()) return { ok: false, env: cfg.env, note: 'FiscalAPI 키가 없습니다 — 관리 › 외부 서비스 키에서 FiscalAPI API Key · Tenant 입력' };
    const r = await fa.me();
    if (!r.ok) return { ok: false, env: cfg.env, note: r.message || '연결 실패', status: r.status };
    // 타임브레는 발행인(설정의 issuer_id)에게 붙는 경우가 많다 — 발행인 잔액을 먼저, 없으면 API 키 계정(/me)
    let balance = null, balanceOf = 'me';
    try {
      const st = (await query(`SELECT issuer_id FROM cfdi_settings WHERE id=1`)).rows[0];
      if (st && st.issuer_id && (!r.data || String(st.issuer_id) !== String(r.data.id))) {
        const p = await fa.person(st.issuer_id);
        if (p.ok && p.data) { const v = stampBalance(p.data); if (v != null) { balance = v; balanceOf = 'issuer'; } }
      }
    } catch { /* 발행인 조회 실패 → /me 로 */ }
    const meBalance = stampBalance(r.data);
    if (balance == null) balance = meBalance;
    // 2026-12-10 · 구매한 타임브레는 계정(API 키 사람)에 들어오고, 발행에는 발행인 잔액이 쓰인다 → 둘 다 보여 준다
    return { ok: true, env: cfg.env, name: r.data && r.data.legalName, rfc: r.data && r.data.tin, environment: r.data && r.data.environment,
      balance, balance_of: balanceOf, account_balance: meBalance };
  });
  app.get('/api/cfdi/fiscalapi/people', { preHandler: [authGuard, requireDirector] }, async (req, reply) => {
    if (!faReady()) return reply.code(409).send({ error: 'not_configured', note: 'FiscalAPI 키가 없습니다' });
    // 2026-12-08b · pageSize 최대 50 · 목록 권한이 없어도 「API 키의 사람」(= Refatrix)은 /me 로 항상 고를 수 있게
    const me = await fa.me();
    const meItem = me.ok && me.data ? { id: me.data.id, legalName: me.data.legalName, tin: me.data.tin, zipCode: null, taxRegime: null, userType: 'API 키의 사람', fromKey: true } : null;
    const r = await fa.people(1, 50);
    let items = [];
    if (r.ok) {
      items = ((r.data && r.data.items) || []).map((p) => ({
        id: p.id, legalName: p.legalName, tin: p.tin, zipCode: p.zipCode, taxRegime: p.satTaxRegimeId || (p.satTaxRegime && p.satTaxRegime.code) || null,
        userType: (p.userType && (p.userType.description || p.userType.code)) || p.userTypeId || null,
      }));
    }
    if (meItem && !items.some((x) => x.id === meItem.id)) items.unshift(meItem);
    if (!items.length) return reply.code(502).send({ error: 'fiscalapi', note: (r.message || me.message || '발행자 목록을 받지 못했습니다') });
    return { items, list_error: r.ok ? null : r.message };
  });

  // ── 고객 세무정보 ──────────────────────────────────────────────────
  app.get('/api/cfdi/customers', { preHandler: [authGuard, VIEW] }, async (req) => {
    const kw = String((req.query && req.query.q) || '').trim();
    const missing = String((req.query && req.query.missing) || '') === '1';
    const args = []; const where = ['c.deleted_at IS NULL'];
    if (kw) { args.push('%' + kw + '%'); where.push(`(c.name ILIKE $1 OR c.code ILIKE $1 OR c.rfc ILIKE $1 OR c.fiscal_name ILIKE $1)`); }
    if (missing) where.push(`(c.fiscal_name IS NULL OR c.tax_regime IS NULL OR c.fiscal_zip IS NULL)`);
    const rows = (await query(
      `SELECT c.id, c.code, c.name, c.rfc, c.fiscal_name, c.tax_regime, c.fiscal_zip, c.cfdi_use, c.cfdi_email,
              (c.constancia_fiscal IS NOT NULL AND btrim(c.constancia_fiscal) <> '') AS has_csf,
              (SELECT to_char(MAX(s.inv_date),'YYYY-MM-DD') FROM sales_invoices s WHERE s.customer_id=c.id AND s.deleted_at IS NULL) AS last_sale
         FROM customers c WHERE ${where.join(' AND ')}
        ORDER BY (SELECT MAX(s.inv_date) FROM sales_invoices s WHERE s.customer_id=c.id AND s.deleted_at IS NULL) DESC NULLS LAST, c.code
        LIMIT 300`, args)).rows;
    return { items: rows.map((r) => ({ ...r, complete: !!(r.fiscal_name && r.tax_regime && isZip(r.fiscal_zip)) || !normRfc(r.rfc) })) };
  });
  app.put('/api/cfdi/customers/:id/fiscal', { preHandler: [authGuard, VIEW, needIssuer] }, async (req, reply) => {
    const b = req.body || {}; const id = Number(req.params.id);
    const name = cleanName(b.fiscal_name);
    const regime = String(b.tax_regime || '').trim();
    const zip = String(b.fiscal_zip || '').trim();
    const use = String(b.cfdi_use || '').trim().toUpperCase();
    const email = String(b.cfdi_email || '').trim();
    if (zip && !isZip(zip)) return reply.code(400).send({ error: 'bad_zip', note: 'CP 는 숫자 5자리' });
    if (regime && !/^\d{3}$/.test(regime)) return reply.code(400).send({ error: 'bad_regime' });
    if (use && !CFDI_USES[use]) return reply.code(400).send({ error: 'bad_use' });
    if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return reply.code(400).send({ error: 'bad_email', note: '메일 형식이 틀렸습니다' });
    const r = await query(
      `UPDATE customers SET fiscal_name=$1, tax_regime=$2, fiscal_zip=$3, cfdi_use=$4, cfdi_email=$5, fiscal_updated_at=now(), fiscal_updated_by=$6
        WHERE id=$7 AND deleted_at IS NULL RETURNING id`, [name || null, regime || null, zip || null, use || null, email || null, req.ctx.perm.userId, id]);
    if (!r.rows[0]) return reply.code(404).send({ error: 'not_found' });
    await logEvent({ userId: req.ctx.perm.userId, action: 'update', target: `customer:${id}`, detail: { fiscal: { fiscal_name: name, tax_regime: regime, fiscal_zip: zip, cfdi_use: use } } });
    return { ok: true, warn: name && hasCompanySuffix(name) ? 'Razón social 끝에 회사 형태(S.A. DE C.V. 등)가 있습니다 — CFDI 4.0 은 회사 형태를 빼고 씁니다' : null };
  });
  // Constancia(CSF) AI 판독 — 저장하지 않고 제안만 돌려준다(사람이 확인 후 저장)
  app.post('/api/cfdi/customers/:id/read-csf', { preHandler: [authGuard, VIEW, needIssuer] }, async (req, reply) => {
    const c = (await query(`SELECT id, rfc, constancia_fiscal FROM customers WHERE id=$1`, [Number(req.params.id)])).rows[0];
    if (!c) return reply.code(404).send({ error: 'not_found' });
    const m = String(c.constancia_fiscal || '').match(/^data:([^;,]+);base64,(.+)$/s);
    if (!m) return reply.code(409).send({ error: 'no_csf', note: '이 고객에 Constancia 파일이 첨부돼 있지 않습니다(고객 화면에서 첨부)' });
    if (!process.env.ANTHROPIC_API_KEY) return reply.code(409).send({ error: 'no_ai_key', note: 'Anthropic 키가 없습니다' });
    const mime = m[1].toLowerCase(); const data = m[2].replace(/\s+/g, '');
    const block = mime === 'application/pdf'
      ? { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data } }
      : { type: 'image', source: { type: 'base64', media_type: /png/.test(mime) ? 'image/png' : /webp/.test(mime) ? 'image/webp' : 'image/jpeg', data } };
    const prompt = 'Este documento es una Constancia de Situación Fiscal del SAT (México). Devuelve SOLO un JSON con: '
      + '{"rfc":"","razon_social":"(Denominación/Razón Social o Nombre completo, en MAYÚSCULAS, SIN el régimen de capital como S.A. DE C.V.)",'
      + '"regimen_codes":["código SAT de 3 dígitos de cada régimen vigente, p.ej. 601, 612, 626"],"codigo_postal":"5 dígitos del domicilio fiscal"}. '
      + 'Si un dato no aparece, deja "". No agregues texto fuera del JSON.';
    const ac = new AbortController(); const t = setTimeout(() => ac.abort(), 90000);
    try {
      const r = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST', signal: ac.signal,
        headers: { 'content-type': 'application/json', 'x-api-key': process.env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01' },
        body: JSON.stringify({ model: process.env.CFDI_AI_MODEL || SONNET_NOW(), max_tokens: 600, messages: [{ role: 'user', content: [block, { type: 'text', text: prompt }] }] }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) return reply.code(502).send({ error: 'ai_failed', note: (j.error && j.error.message) || `AI ${r.status}` });
      const text = (j.content || []).filter((x) => x.type === 'text').map((x) => x.text).join('\n');
      const js = JSON.parse((text.match(/\{[\s\S]*\}/) || ['{}'])[0]);
      const rfc = normRfc(js.rfc);
      const regimes = (Array.isArray(js.regimen_codes) ? js.regimen_codes : []).map((x) => String(x).match(/\d{3}/)).filter(Boolean).map((x) => x[0]);
      return {
        ok: true,
        suggestion: { rfc, fiscal_name: cleanName(js.razon_social), tax_regime: regimes[0] || '', regimes, fiscal_zip: String(js.codigo_postal || '').replace(/\D/g, '').slice(0, 5) },
        rfc_matches: !normRfc(c.rfc) || !rfc || rfc === normRfc(c.rfc),
        customer_rfc: normRfc(c.rfc) || null,
      };
    } catch (e) {
      return reply.code(502).send({ error: 'ai_failed', note: e && e.name === 'AbortError' ? 'AI 응답 시간 초과' : 'AI 판독 실패' });
    } finally { clearTimeout(t); }
  });

  // ── Clave SAT 일괄 채우기(디렉터) — 같은 앞자리 제품의 Clave SAT 를 빈 제품에 (2026-12-08e) ──
  //   앞자리 = 첫 숫자·하이픈 앞 글자(CBKH-28 → CBKH). 그 앞자리에 Clave SAT 가 하나도 없으면 앞 2글자(CB) 기준.
  //   PRO 판촉물 · 삭제된 제품은 대상 아님. 이미 Clave SAT 가 있는 제품은 건드리지 않는다.
  const loadPlan = async () => planSatCodes((await query(`SELECT id, code, name, sat_code FROM products WHERE deleted_at IS NULL`)).rows);
  app.get('/api/cfdi/products/satcode-plan', { preHandler: [authGuard, VIEW] }, async () => {
    const groups = await loadPlan();
    return { groups, missing: groups.reduce((n, g) => n + g.products.length, 0) };
  });
  app.post('/api/cfdi/products/satcode-apply', { preHandler: [authGuard, requireDirector] }, async (req, reply) => {
    const items = Array.isArray(req.body && req.body.items) ? req.body.items : [];
    if (!items.length) return reply.code(400).send({ error: 'no_items' });
    const bad = items.find((x) => !isSatCode(x && x.sat_code));
    if (bad) return reply.code(400).send({ error: 'bad_sat_code', note: `Clave SAT 는 숫자 8자리: ${bad && bad.key}` });
    const groups = new Map((await loadPlan()).map((g) => [g.key, g]));
    let updated = 0; const done = [];
    for (const it of items) {
      const g = groups.get(String(it.key)); if (!g) continue;
      const ids = g.products.map((x) => x.id);
      const r = await query(`UPDATE products SET sat_code=$1 WHERE id = ANY($2::bigint[]) AND deleted_at IS NULL AND upper(code) NOT LIKE 'PRO%'
                               AND (sat_code IS NULL OR sat_code !~ '^[0-9]{8}$')`, [String(it.sat_code).trim(), ids]);
      updated += r.rowCount; done.push({ key: g.key, sat_code: String(it.sat_code).trim(), n: r.rowCount });
    }
    await logEvent({ userId: req.ctx.perm.userId, action: 'update', target: 'products:sat_code_bulk', detail: { updated, groups: done.slice(0, 80) } });
    return { ok: true, updated, groups: done };
  });

  // ── Clave SAT 붙여넣기 업로드 (2026-12-08f) — 미리보기(dry_run) 는 발행 담당 · 적용은 디렉터 ──
  //   body: { rows:[{key, sat_code, unit?}], overwrite?:bool, dry_run?:bool }
  app.post('/api/cfdi/products/satcode-paste', { preHandler: [authGuard, VIEW, needIssuer] }, async (req, reply) => {
    const b = req.body || {};
    const rows = Array.isArray(b.rows) ? b.rows.slice(0, 20000) : [];
    if (!rows.length) return reply.code(400).send({ error: 'no_rows', note: '붙여 넣은 줄이 없습니다' });
    const dry = b.dry_run !== false;
    if (!dry && req.ctx.perm.role !== 'director') return reply.code(403).send({ error: 'director_only', note: '적용은 디렉터만 할 수 있습니다' });
    const products = (await query(`SELECT id, code, sat_code, sat_unit FROM products WHERE deleted_at IS NULL`)).rows;
    const plan = planSatPaste(rows, products, { overwrite: !!b.overwrite });
    const summary = { rows: plan.rows.length, invalid: plan.invalid.length, unmatched: plan.unmatched.length, change: plan.changes.length, promo_skipped: plan.promoSkipped };
    if (dry) return { ok: true, dry_run: true, summary, rows: plan.rows, invalid: plan.invalid.slice(0, 200), unmatched: plan.unmatched.slice(0, 300), sample: plan.changes.slice(0, 300) };
    // 적용 — 같은 (Clave SAT, 단위) 끼리 묶어서 UPDATE
    const groups = new Map();
    for (const ch of plan.changes) { const k = `${ch.to}|${ch.unit || ''}`; const g = groups.get(k) || { to: ch.to, unit: ch.unit, ids: [] }; g.ids.push(ch.id); groups.set(k, g); }
    let updated = 0;
    await withTx(async (c) => {
      for (const g of groups.values()) {
        const r = await c.query(`UPDATE products SET sat_code=$1, sat_unit=COALESCE($2, sat_unit) WHERE id = ANY($3::bigint[]) AND deleted_at IS NULL`, [g.to, g.unit, g.ids]);
        updated += r.rowCount;
      }
    });
    await logEvent({ userId: req.ctx.perm.userId, action: 'update', target: 'products:sat_code_paste', detail: { updated, overwrite: !!b.overwrite, rows: plan.rows.length, changes: plan.changes.slice(0, 200).map((x) => [x.code, x.from, x.to]) } });
    return { ok: true, updated, summary };
  });

  // 제품 Clave SAT · 단위 입력(빠른 수정)
  app.put('/api/cfdi/products/:id/sat', { preHandler: [authGuard, VIEW, needIssuer] }, async (req, reply) => {
    const code = String((req.body && req.body.sat_code) || '').trim();
    const unit = String((req.body && req.body.sat_unit) || '').trim().toUpperCase();
    if (code && !isSatCode(code)) return reply.code(400).send({ error: 'bad_sat_code', note: 'Clave SAT 는 숫자 8자리' });
    const r = await query(`UPDATE products SET sat_code=COALESCE(NULLIF($1,''),sat_code), sat_unit=NULLIF($2,'') WHERE id=$3 RETURNING id`, [code, unit, Number(req.params.id)]);
    if (!r.rows[0]) return reply.code(404).send({ error: 'not_found' });
    await logEvent({ userId: req.ctx.perm.userId, action: 'update', target: `product:${req.params.id}`, detail: { sat_code: code || undefined, sat_unit: unit || undefined } });
    return { ok: true };
  });
}
