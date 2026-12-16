// =====================================================================
// Refatrix ERP · cfdiService.js — CFDI 발행 흐름(DB + FiscalAPI) (2026-12-08 · 0371)
//
//   발행 순서(중복 타임브라도 방지):
//     ① 트랜잭션: 대상 행 잠금 → 점검 → Folio 배정 → cfdi_documents 「pending」 행 + 보낼 본문(request_json) 저장 → COMMIT
//     ② FiscalAPI 호출(Idempotency-Key = idem_key)
//     ③ 성공 → stamped · UUID · XML/PDF 저장 · 매출 SAT 번호 갱신 · 메일
//        확정 실패(4xx) → error (Folio 는 건너뜀, 다시 발행하면 새 Folio)
//        결과 모름(네트워크·시간초과·5xx) → pending 유지 → 「재시도」는 같은 키·같은 본문으로 → 두 번 발행되지 않음
//   SAT 취소 확정 시 매출·재고·AR 은 그대로(디렉터 승인 삭제/수정 절차로) — Sebastian 2026-12-08 결정
// =====================================================================
import { query, withTx } from './db.js';
import { logEvent } from './audit.js';
import { fa, faConfig, faReady, stampBalance } from './fiscalapi.js';
import { parseCfdiXml, buildCfdiPdf, cfdiFromPayload } from './cfdiPdf.js';
import { mailReady, sendMail, composeMail, splitEmails } from './cfdiMail.js';
import {
  r2, ingresoChecks, buildIngreso, egresoChecks, buildEgreso, planRep, repChecks, buildPago,
  parseStamp, explainError, interpretSatStatus, cdmxStamp, repDeadline, daysBetween, ymdOf,
  normRfc, isZip, recipientChecks, summarize, PAYMENT_FORMS,
  bankFromAccount, BANK_FORMS,
} from './cfdi.js';

export const ISSUER_ROLES = ['director', 'sales_support', 'treasury', 'hr_admin'];
// 2026-12-10 · 발행(타임브라도·취소·REP·메일)은 사용자별 권한 — 사용자·권한 › 인보이스(SAT) › 「CFDI 발행 (SAT)」 수정
//   (0377 이 기존 발행 역할 사용자에게 'cfdi' 수정을 채워 둠 · ISSUER_ROLES 는 화면 안내용으로만 남김)
export const canIssue = (perm) => !!perm && (perm.role === 'director'
  || (!!perm.pages && !!perm.pages.cfdi && perm.pages.cfdi !== 'blocked' && ((perm.pageAccess && perm.pageAccess.cfdi) || 'edit') === 'edit'));
const ACTIVE = ['pending', 'stamped', 'cancel_requested'];

const missingTable = (e) => e && (e.code === '42P01' || e.code === '42703');
// 가드는 다른 화면의 트랜잭션 안에서 돈다 — 표가 없을 때 오류를 내면 그 트랜잭션이 깨지므로 먼저 존재를 확인(오류 없음)
let cfdiTablesSeen = false;
export async function cfdiTablesExist(q) {
  if (cfdiTablesSeen) return true;
  const r = (await q(`SELECT to_regclass('public.cfdi_payment_docs') IS NOT NULL AS ok`)).rows[0];
  if (r && r.ok) cfdiTablesSeen = true;
  return cfdiTablesSeen;
}

// ── 설정 ───────────────────────────────────────────────────────────────
export async function loadSettings(q = query) {
  const r = (await q(`SELECT *, to_char(go_live_date,'YYYY-MM-DD') AS go_live, to_char(rep_ext_from,'YYYY-MM-DD') AS rep_from FROM cfdi_settings WHERE id=1`)).rows[0];
  return r || { id: 1, serie_i: 'R', serie_e: 'NC', serie_p: 'P', default_unit: 'H87', nc_payment_form: '15', nc_item_code: '84111506', auto_email: true };
}

async function nextFolio(c, kind) {
  const col = kind === 'I' ? 'next_folio_i' : kind === 'E' ? 'next_folio_e' : 'next_folio_p';
  const r = (await c.query(`UPDATE cfdi_settings SET ${col} = ${col} + 1 WHERE id=1 RETURNING ${col} - 1 AS folio`)).rows[0];
  return Number(r.folio);
}

// 다른 프로그램(Contpaqi 등)이 발행한 CFDI 와 ERP 매출 비교 허용 오차 — 품목별 IVA 반올림 차이(센타보) (2026-12-09)
export const EXT_AMOUNT_TOL = 1.00;

// ── 조회 도우미 ─────────────────────────────────────────────────────────
// liveOnly: 시험(env='test') 발행은 빼고 본다 — 시험 발행이 실제 인보이스 연결·매출 수정을 막지 않게 (2026-12-10)
export async function activeInvoiceDoc(q, invoiceId, { liveOnly = false } = {}) {
  if (!(await cfdiTablesExist(q))) return null;
  try {
    // 0376: SAT 에서 가져온 발행분은 매출 여러 건에 묶일 수 있음(cfdi_doc_invoices) · 실제(live) 문서를 먼저
    return (await q(`SELECT * FROM cfdi_documents WHERE kind='I' AND status = ANY($2::text[])
                        AND (sales_invoice_id=$1 OR id IN (SELECT cfdi_id FROM cfdi_doc_invoices WHERE sales_invoice_id=$1))
                        ${liveOnly ? `AND env <> 'test'` : ''}
                      ORDER BY (env = 'live') DESC, id DESC LIMIT 1`, [invoiceId, ACTIVE])).rows[0] || null;
  } catch (e) { if (missingTable(e)) return null; throw e; }
}
async function currentStampedInvoiceDoc(q, invoiceId) {
  // SAT 에서 내려받은(다른 프로그램 발행) 문서는 REP·NC 의 원 인보이스로 쓰지 않는다 — 그 프로그램에서 (2026-12-08 결정)
  return (await q(`SELECT * FROM cfdi_documents WHERE kind='I' AND sales_invoice_id=$1 AND status='stamped' AND source <> 'sat' ORDER BY id DESC LIMIT 1`, [invoiceId])).rows[0] || null;
}

// 다른 화면의 삭제·수정을 막는 가드 — 표가 아직 없으면(마이그레이션 전) 막지 않는다
export async function invoiceCfdiGuard(q, invoiceId) {
  const d = await activeInvoiceDoc(q, invoiceId, { liveOnly: true });
  if (!d) return null;
  if (d.source === 'sat') return { error: 'cfdi_active', source: 'sat', note: `다른 프로그램(Contpaqi 등)에서 발행한 인보이스(${[d.serie, d.folio].filter(Boolean).join('-') || '—'})와 연결돼 있습니다 — 인보이스 내역 (SAT) › 발행분 연결에서 「연결 취소」 후 진행하세요.`, cfdi_id: Number(d.id) };
  return { error: 'cfdi_active', source: d.source || 'erp', note: `SAT 인보이스(${d.serie || ''}-${d.folio || ''} · ${d.status === 'pending' ? '발행 확인 중' : d.status === 'cancel_requested' ? '취소 요청 중' : 'Vigente'})가 있습니다 — CFDI 발행 화면에서 SAT 취소가 확정된 뒤 진행하세요.`, cfdi_id: Number(d.id) };
}
export async function repGuardForPayment(q, paymentId) {
  if (!(await cfdiTablesExist(q))) return null;
  try {
    const d = (await q(`SELECT d.id, d.serie, d.folio, d.status FROM cfdi_payment_docs pd JOIN cfdi_documents d ON d.id=pd.cfdi_id
                          WHERE pd.payment_id=$1 AND d.status = ANY($2::text[]) LIMIT 1`, [paymentId, ACTIVE])).rows[0];
    return d ? { error: 'rep_active', note: `이 입금으로 발행된 REP(${d.serie || ''}-${d.folio || ''})가 있습니다 — REP 를 먼저 SAT 취소(02)한 뒤 반제를 지우세요.`, cfdi_id: Number(d.id) } : null;
  } catch (e) { if (missingTable(e)) return null; throw e; }
}
export async function repGuardForAllocation(q, allocationId) {
  if (!(await cfdiTablesExist(q))) return null;
  try {
    const d = (await q(`SELECT d.id, d.serie, d.folio FROM cfdi_payment_docs pd JOIN cfdi_documents d ON d.id=pd.cfdi_id
                          WHERE $1 = ANY(pd.allocation_ids) AND d.status = ANY($2::text[]) LIMIT 1`, [allocationId, ACTIVE])).rows[0];
    return d ? { error: 'rep_active', note: `이 반제가 들어간 REP(${d.serie || ''}-${d.folio || ''})가 있습니다 — REP 를 먼저 SAT 취소(02)한 뒤 지우세요.`, cfdi_id: Number(d.id) } : null;
  } catch (e) { if (missingTable(e)) return null; throw e; }
}
export async function egresoGuardForNc(q, ncId) {
  if (!(await cfdiTablesExist(q))) return null;
  try {
    const d = (await q(`SELECT id, serie, folio FROM cfdi_documents WHERE kind='E' AND nota_credito_id=$1 AND status = ANY($2::text[]) LIMIT 1`, [ncId, ACTIVE])).rows[0];
    return d ? { error: 'egreso_active', note: `이 NC 로 발행된 CFDI de Egreso(${d.serie || ''}-${d.folio || ''})가 있습니다 — 먼저 SAT 취소하세요.`, cfdi_id: Number(d.id) } : null;
  } catch (e) { if (missingTable(e)) return null; throw e; }
}

// ── 매출(I) ─────────────────────────────────────────────────────────────
async function quoteOf(q, invoiceId) {
  if (!invoiceId) return null;
  return (await q(`SELECT quote_no, customer_po_no FROM quotes WHERE invoice_id=$1 AND deleted_at IS NULL ORDER BY id DESC LIMIT 1`, [invoiceId])).rows[0] || null;
}
const cleanPo = (v) => { const t = String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, 60); return t || null; };

async function invoiceContext(q, invoiceId, { lock = false } = {}) {
  const invoice = (await q(`SELECT s.*, to_char(s.inv_date,'YYYY-MM-DD') AS inv_ymd FROM sales_invoices s WHERE s.id=$1 AND s.deleted_at IS NULL${lock ? ' FOR UPDATE' : ''}`, [invoiceId])).rows[0];
  if (!invoice) return null;
  const lines = (await q(
    `SELECT l.id, l.qty, l.unit_price, l.line_amount_mxn, p.code, p.name, p.sat_code, p.sat_unit
       FROM sales_invoice_lines l JOIN products p ON p.id=l.product_id
      WHERE l.invoice_id=$1 ORDER BY l.id`, [invoiceId])).rows;
  const customer = (await q(`SELECT id, code, name, rfc, fiscal_name, tax_regime, fiscal_zip, cfdi_use, cfdi_email, (constancia_fiscal IS NOT NULL AND btrim(constancia_fiscal) <> '') AS has_csf FROM customers WHERE id=$1`, [invoice.customer_id])).rows[0];
  return { invoice, lines, customer };
}

function ingresoDefaults(invoice, customer, opts) {
  const method = opts.method === 'PUE' || opts.method === 'PPD' ? opts.method : (Number(invoice.credit_days) > 0 ? 'PPD' : 'PUE');
  const form = method === 'PPD' ? '99' : (opts.form && PAYMENT_FORMS[opts.form] ? opts.form : '03');
  const use = opts.use || customer.cfdi_use || 'G01';
  return { method, form, use };
}

export async function previewIngreso(invoiceId, opts = {}) {
  const ctx = await invoiceContext(query, invoiceId);
  if (!ctx) return { error: 'not_found' };
  const settings = await loadSettings();
  const env = faConfig().env;
  const { method, form, use } = ingresoDefaults(ctx.invoice, ctx.customer, opts);
  const active = await activeInvoiceDoc(query, invoiceId);
  const replaceMode = !!opts.replace && active && active.status === 'stamped';
  const r = ingresoChecks({ ...ctx, settings, env, method, form, use, active: replaceMode ? null : active });
  if (!faReady()) { r.checks.unshift({ key: 'keys', ok: false, level: 'error', msg: 'FiscalAPI 키가 없습니다 — 관리 › 외부 서비스 키에 API Key·Tenant 입력' }); r.blocking = true; }
  if (replaceMode) r.checks.push({ key: 'replace', ok: true, level: 'warn', msg: `대체 발행: 새 인보이스에 「04 Sustitución」 로 ${active.serie}-${active.folio} 를 연결 → 발행 후 원본을 사유 01 로 취소` });
  const quote = await quoteOf(query, invoiceId);
  if (!mailReady()) r.checks.push({ key: 'mail', ok: true, level: 'warn', msg: '메일 서버(SMTP)가 설정되지 않아 고객 메일은 보내지 않습니다 — PDF·XML 은 저장됩니다' });
  return {
    ...r, method, form, use, env, replace: replaceMode,
    email: ctx.customer.cfdi_email || null,
    oc: { quote_no: quote ? quote.quote_no : null, customer_po: quote ? quote.customer_po_no : null },
    customer: ctx.customer,
    recipient: { rfc: normRfc(ctx.customer.rfc) || null, name: ctx.customer.fiscal_name || ctx.customer.name },
    serie: settings.serie_i, next_folio: Number(settings.next_folio_i),
  };
}

// 발행 전 「Prefactura」 PDF — 매출 확정 후, SAT 로 보내기 전에 같은 양식으로 (2026-12-09 Sebastian)
//   SAT 로 보낼 요청 본문을 그대로 만들어 인쇄(저장·번호 소모 없음). Serie-Folio 는 「다음 번호」라 provisional.
//   발행이 막히는 조건(RFC·Clave SAT·금액 불일치 등)이면 Prefactura 도 만들지 않는다 — 고객에게 틀린 서류가 가지 않게.
export async function draftIngresoPdf(invoiceId, opts = {}) {
  const ctx = await invoiceContext(query, invoiceId);
  if (!ctx) return { error: 'not_found' };
  const settings = await loadSettings();
  const env = faConfig().env;
  const active = await activeInvoiceDoc(query, invoiceId);
  if (active && active.status === 'stamped') return { error: 'already_stamped', note: `이미 SAT 발행됐습니다 (${active.serie}-${active.folio}) — 발행본 PDF 를 쓰세요` };
  const { method, form, use } = ingresoDefaults(ctx.invoice, ctx.customer, opts);
  const r = ingresoChecks({ ...ctx, settings, env, method, form, use, active: null });
  const blocking = r.checks.filter((c) => !c.ok && c.level === 'error' && c.key !== 'issuer');
  if (blocking.length) return { error: 'checks_failed', note: 'Prefactura 를 만들 수 없습니다 — ' + blocking.map((c) => c.msg).join(' · '), errors: blocking.map((c) => c.msg) };
  const payload = buildIngreso({ ...ctx, settings, folio: Number(settings.next_folio_i), method, form, use, date: cdmxStamp() });
  const cfdi = cfdiFromPayload(payload, { settings, totals: r.totals });
  const quote = await quoteOf(query, invoiceId);
  const fake = { kind: 'I', env, status: 'draft', customer_id: ctx.customer.id, sales_invoice_id: invoiceId,
    quote_no: quote ? quote.quote_no : null,
    customer_po: opts.customer_po !== undefined ? cleanPo(opts.customer_po) : (quote ? cleanPo(quote.customer_po_no) : null) };
  const { erp } = await pdfContext(fake, cfdi);
  const buf = await buildCfdiPdf({ cfdi, erp: { ...erp, draft: true }, settings });
  const code = String(ctx.customer.code || ctx.customer.id).replace(/[^A-Za-z0-9-]/g, '');
  return { ok: true, file_name: `Prefactura_${payload.series}-${payload.number}_${code}.pdf`, mime_type: 'application/pdf',
    data: 'data:application/pdf;base64,' + buf.toString('base64'), serie: payload.series, folio: payload.number, total: r.totals.total };
}

export async function stampIngreso(invoiceId, opts, user) {
  const env = faConfig().env;
  if (!faReady()) return { error: 'not_configured', note: 'FiscalAPI 키가 없습니다 — 관리 › 외부 서비스 키' };
  const prep = await withTx(async (c) => {
    const q = c.query.bind(c);
    const ctx = await invoiceContext(q, invoiceId, { lock: true });
    if (!ctx) return { error: 'not_found' };
    const settings = await loadSettings(q);
    const { method, form, use } = ingresoDefaults(ctx.invoice, ctx.customer, opts);
    const active = await activeInvoiceDoc(q, invoiceId);
    let replaces = null;
    if (opts.replace) {
      if (!active || active.status !== 'stamped') return { error: 'nothing_to_replace', note: '대체할 Vigente 인보이스가 없습니다' };
      const pendingNew = (await q(`SELECT id FROM cfdi_documents WHERE kind='I' AND sales_invoice_id=$1 AND status='pending' LIMIT 1`, [invoiceId])).rows[0];
      if (pendingNew) return { error: 'pending_exists', note: '발행 확인 중인 문서가 있습니다 — 먼저 재시도하세요' };
      replaces = active;
    }
    const r = ingresoChecks({ ...ctx, settings, env, method, form, use, active: replaces ? null : active });
    if (r.blocking) return { error: 'checks_failed', checks: r.checks, errors: r.errors };
    const folio = await nextFolio(c, 'I');
    const payload = buildIngreso({ ...ctx, settings, folio, method, form, use, date: cdmxStamp(), replacesUuid: replaces ? replaces.uuid : null });
    const idem = `rfx-${env}-I-${invoiceId}-${settings.serie_i}${folio}`;
    const quote = await quoteOf(q, invoiceId);
    const po = opts.customer_po !== undefined ? cleanPo(opts.customer_po) : (quote ? cleanPo(quote.customer_po_no) : null);
    const doc = (await q(
      `INSERT INTO cfdi_documents (kind, sales_invoice_id, customer_id, replaces_id, env, status, idem_key, serie, folio,
                                   subtotal_mxn, iva_mxn, total_mxn, payment_method, payment_form, cfdi_use, recipient_rfc, recipient_name,
                                   request_json, email_to, created_by, quote_no, customer_po)
       VALUES ('I',$1,$2,$3,$4,'pending',$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20) RETURNING *`,
      [invoiceId, ctx.customer.id, replaces ? replaces.id : null, env, idem, settings.serie_i, String(folio),
        r.totals.subtotal, r.totals.iva, r.totals.total, method, payload.paymentFormCode, payload.recipient.cfdiUseCode,
        payload.recipient.tin, payload.recipient.legalName, JSON.stringify(payload),
        opts.email === false ? null : (opts.email_to || ctx.customer.cfdi_email || null), user.userId,
        quote ? quote.quote_no : null, po])).rows[0];
    return { doc, settings, erpTotal: r2(Number(ctx.invoice.total_mxn)) };
  });
  if (prep.error) return prep;
  return sendAndFinalize(prep.doc, user, { settings: prep.settings, erpTotal: prep.erpTotal });
}

// ── 공통: 보내고 결과 반영 ─────────────────────────────────────────────
async function sendAndFinalize(doc, user, { settings, erpTotal } = {}) {
  settings = settings || await loadSettings();
  const payload = typeof doc.request_json === 'string' ? JSON.parse(doc.request_json) : doc.request_json;
  const resp = await fa.createInvoice(payload, doc.idem_key);
  if (!resp.ok) {
    const text = [resp.message, resp.details].filter(Boolean).join(' · ').slice(0, 3000);
    if (resp.network) {
      await query(`UPDATE cfdi_documents SET error_msg=$1 WHERE id=$2`, [text, doc.id]);
      return { error: 'unknown_result', retry: true, cfdi_id: Number(doc.id), note: `${text} — 발행됐는지 확인되지 않았습니다. 「재시도」를 누르면 같은 요청으로 확인합니다(두 번 발행되지 않음).` };
    }
    await query(`UPDATE cfdi_documents SET status='error', error_code=$1, error_msg=$2, response_json=$3 WHERE id=$4`,
      [String(resp.status || ''), text, JSON.stringify(resp.data == null ? null : resp.data), doc.id]);
    await logEvent({ userId: user.userId, action: 'create', target: `cfdi:${doc.id}`, result: 'denied', detail: { kind: doc.kind, failed: true, error: text.slice(0, 500) } });
    return { error: 'stamp_failed', cfdi_id: Number(doc.id), note: text, hints: explainError(text) };
  }
  const p = parseStamp(resp.data);
  if (!p.uuid) {
    await query(`UPDATE cfdi_documents SET error_msg=$1, response_json=$2 WHERE id=$3`, ['응답에 UUID 가 없습니다 — 재시도로 확인', JSON.stringify(resp.data), doc.id]);
    return { error: 'unknown_result', retry: true, cfdi_id: Number(doc.id), note: 'FiscalAPI 응답에 UUID 가 없습니다 — 「재시도」로 확인하세요.' };
  }
  const expected = erpTotal != null ? erpTotal : (doc.total_mxn != null ? r2(Number(doc.total_mxn)) : null);
  const mismatch = doc.kind !== 'P' && p.total != null && expected != null && Math.abs(p.total - expected) > 0.005;
  const slim = { ...resp.data }; if (Array.isArray(slim.responses)) slim.responses = slim.responses.map((x) => ({ ...x, invoiceBase64: undefined, invoiceBase64QrCode: undefined }));
  const done = await withTx(async (c) => {
    const upd = (await c.query(
      `UPDATE cfdi_documents SET status='stamped', fiscalapi_id=$1, uuid=$2, serie=COALESCE($3,serie), folio=COALESCE($4,folio),
              total_mismatch=$5, response_json=$6, error_code=NULL, error_msg=NULL, stamped_at=now(), stamped_by=$7
        WHERE id=$8 AND status='pending' RETURNING *`,
      [p.fiscalapiId, p.uuid, p.serie, p.folio, mismatch, JSON.stringify(slim), user.userId, doc.id])).rows[0];
    if (!upd) return null;
    // 2026-12-10 · 매출 SAT 번호·Folio 자동 입력은 설정(auto_fill_sat_no)이 켜져 있고 실제(live) 발행일 때만. (2026-12-16 0393 으로 켬)
    //   지금은 Contpaqi 발행 후 손으로 입력하는 절차 — 기본 꺼짐(0378). FiscalAPI 실제 발행을 시작할 때 켬.
    if (upd.kind === 'I' && upd.env === 'live') {
      await c.query(`UPDATE sales_invoices SET sat_no=$1, folio_no=$2, sat_entered_at=COALESCE(sat_entered_at, now()), updated_by=$3
                      WHERE id=$4 AND COALESCE((SELECT auto_fill_sat_no FROM cfdi_settings WHERE id=1), FALSE)`,
        [upd.uuid, `${upd.serie || ''}-${upd.folio || ''}`, user.userId, upd.sales_invoice_id]);
    }
    if (upd.kind === 'E' && upd.nota_credito_id) {
      await c.query(`UPDATE notas_credito SET cfdi_uuid=$1 WHERE id=$2`, [upd.uuid, upd.nota_credito_id]);
    }
    return upd;
  });
  if (!done) return { ok: true, already: true, cfdi_id: Number(doc.id) };
  await logEvent({ userId: user.userId, action: 'create', target: `cfdi:${done.id}`, detail: { kind: done.kind, uuid: done.uuid, serie: done.serie, folio: done.folio, env: done.env } });
  // 파일·메일은 실패해도 발행은 끝난 것(나중에 다시 받기 가능)
  const files = await fetchFiles(done, p.xmlBase64).catch(() => ({}));
  if (done.kind === 'I' && done.sales_invoice_id) {
    try {
      const { kickOrderStatusByInvoice } = await import('./orderStatusSync.js');
      kickOrderStatusByInvoice(done.sales_invoice_id, { origin: 'sat_entered', actorUserId: user.userId });
    } catch (_) { /* 없어도 됨 */ }
  }
  let emailed = null;
  if (settings.auto_email && done.email_to && mailReady()) emailed = await sendEmail(done, done.email_to).catch((e) => ({ ok: false, note: String(e && e.message || e) }));
  return { ok: true, cfdi_id: Number(done.id), uuid: done.uuid, serie: done.serie, folio: done.folio, total_mismatch: mismatch, files, emailed };
}

async function storeFile(doc, kind, base64, name) {
  if (!base64) return null;
  const mime = kind === 'xml' ? 'application/xml' : kind === 'pdf' ? 'application/pdf' : 'application/xml';
  const data = `data:${mime};base64,${base64}`;
  const size = Math.floor((base64.length * 3) / 4);
  await query(`DELETE FROM cfdi_files WHERE cfdi_id=$1 AND file_kind=$2`, [doc.id, kind]);
  const r = (await query(`INSERT INTO cfdi_files (cfdi_id, file_kind, file_name, mime_type, file_data, file_size) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
    [doc.id, kind, name, mime, data, size])).rows[0];
  if (doc.kind === 'I' && doc.sales_invoice_id && kind !== 'ack') {
    await query(`DELETE FROM sales_invoice_files WHERE invoice_id=$1 AND file_name=$2`, [doc.sales_invoice_id, name]);
    await query(`INSERT INTO sales_invoice_files (invoice_id, file_name, mime_type, file_data, file_size, uploaded_by) VALUES ($1,$2,$3,$4,$5,$6)`,
      [doc.sales_invoice_id, name, mime, data, size, doc.stamped_by || null]);
  }
  return Number(r.id);
}
function baseName(doc) { return `${doc.serie || ''}-${doc.folio || ''}_${doc.uuid || doc.id}`.replace(/[^\w\-]+/g, '_'); }

async function fetchFiles(doc, xmlFromStamp) {
  const out = {};
  let xml = xmlFromStamp;
  if (!xml && doc.fiscalapi_id) { const x = await fa.xml(doc.fiscalapi_id); if (x.ok && x.data) xml = x.data.base64File || null; }
  if (xml) out.xml = await storeFile(doc, 'xml', xml, baseName(doc) + '.xml');
  // 인쇄본은 ERP 가 만든다(Factura 58 양식). 만들지 못하면 FiscalAPI 기본 PDF 로 대신 저장(빈손 방지)
  const built = xml ? await buildPdf(doc).catch((e) => ({ error: String(e && e.message || e) })) : { error: 'no_xml' };
  if (built && built.ok) out.pdf = built.file_id;
  else if (doc.fiscalapi_id) {
    const p = await fa.pdf(doc.fiscalapi_id);
    if (p.ok && p.data && p.data.base64File) { out.pdf = await storeFile(doc, 'pdf', p.data.base64File, baseName(doc) + '.pdf'); out.pdf_fallback = built && built.error; }
  }
  return out;
}

const fromDataUrl = (d) => { const s = String(d || ''); const i = s.indexOf('base64,'); return Buffer.from(i >= 0 ? s.slice(i + 7) : s, 'base64'); };

async function xmlOf(doc) {
  const f = (await query(`SELECT file_data FROM cfdi_files WHERE cfdi_id=$1 AND file_kind='xml' ORDER BY id DESC LIMIT 1`, [doc.id])).rows[0];
  return f ? fromDataUrl(f.file_data).toString('utf8') : null;
}

// 인쇄본에 넣을 ERP 보조정보(법적 값은 XML 에서)
export async function pdfContext(doc, cfdi) {
  const settings = await loadSettings();
  const cust = doc.customer_id ? (await query(`SELECT code, ship_address FROM customers WHERE id=$1`, [doc.customer_id])).rows[0] : null;
  let invId = doc.sales_invoice_id ? Number(doc.sales_invoice_id) : null;
  if (!invId && doc.kind === 'P') {
    const r = (await query(`SELECT DISTINCT sales_invoice_id FROM cfdi_payment_docs WHERE cfdi_id=$1`, [doc.id])).rows;
    if (r.length === 1) invId = Number(r[0].sales_invoice_id);
  }
  let inv = null, quote = null;
  if (invId) {
    inv = (await query(
      `SELECT s.credit_days, to_char(s.due_date,'YYYY-MM-DD') AS due, u.name AS seller_name, u.wa_phone AS seller_phone
         FROM sales_invoices s LEFT JOIN users u ON u.id = COALESCE(s.seller_id, s.owner_id) WHERE s.id=$1`, [invId])).rows[0] || null;
    quote = await quoteOf(query, invId);
  }
  const codes = [...new Set((cfdi ? cfdi.conceptos : []).map((c) => c.noId).filter(Boolean))];
  const items = {};
  if (codes.length) {
    for (const p of (await query(`SELECT code, scode, ean, name FROM products WHERE code = ANY($1::text[])`, [codes])).rows) items[p.code] = { scode: p.scode, ean: p.ean, name: p.name };
  }
  const cancelled = ['cancel_requested', 'cancelled'].includes(doc.status) && doc.cancel_reason;
  return {
    settings,
    erp: {
      env: doc.env, kind: doc.kind,
      customerCode: cust ? cust.code : null, address: cust ? cust.ship_address : null,
      seller: inv && inv.seller_name ? { name: inv.seller_name, phone: inv.seller_phone || null } : null,
      quoteNo: doc.kind === 'P' ? null : (doc.quote_no || (quote && quote.quote_no) || null),
      customerPo: doc.kind === 'P' ? null : (doc.customer_po || (doc.quote_no ? null : (quote && quote.customer_po_no)) || null),   // 0372 이전 문서는 견적의 발주번호
      creditDays: inv ? Number(inv.credit_days) : null, dueDate: inv ? inv.due : null,
      items,
      cancel: cancelled ? { reason: doc.cancel_reason, replacementUuid: doc.replacement_uuid } : null,
    },
  };
}

export async function buildPdf(doc) {
  const xml = await xmlOf(doc);
  if (!xml) return { error: 'no_xml', note: 'XML 이 아직 없습니다 — 「상태 확인」 또는 재시도 후 다시' };
  const cfdi = parseCfdiXml(xml);
  if (!cfdi || !cfdi.tfd.uuid) return { error: 'bad_xml', note: '저장된 XML 에서 타임브라도 정보를 읽지 못했습니다' };
  const { settings, erp } = await pdfContext(doc, cfdi);
  const buf = await buildCfdiPdf({ cfdi, erp, settings });
  const id = await storeFile(doc, 'pdf', buf.toString('base64'), baseName(doc) + '.pdf');
  await query(`UPDATE cfdi_documents SET pdf_built_at=now() WHERE id=$1`, [doc.id]);
  return { ok: true, file_id: id, bytes: buf.length };
}

// 설정(은행·문의처·Clave SAT 설명)을 바꾼 뒤 인쇄본만 다시 만든다 — XML·UUID 는 그대로
export async function rebuildPdf(docId) {
  const doc = (await query(`SELECT * FROM cfdi_documents WHERE id=$1`, [docId])).rows[0];
  if (!doc) return { error: 'not_found' };
  if (!doc.uuid) return { error: 'not_stamped', note: '발행되지 않은 문서' };
  if (!(await xmlOf(doc)) && doc.fiscalapi_id) {
    const x = await fa.xml(doc.fiscalapi_id);
    if (x.ok && x.data && x.data.base64File) await storeFile(doc, 'xml', x.data.base64File, baseName(doc) + '.xml');
  }
  const r = await buildPdf(doc).catch((e) => ({ error: 'pdf_failed', note: String(e && e.message || e) }));
  return r.ok ? { ok: true, note: '인쇄본(PDF)을 다시 만들었습니다' } : r;
}

export async function sendEmail(doc, to) {
  if (!doc.uuid) return { ok: false, note: '발행되지 않은 문서' };
  if (!mailReady()) return { ok: false, note: '메일 서버(SMTP)가 설정돼 있지 않습니다 — 관리 › 외부 서비스 키 「메일 발송(SMTP)」' };
  const addr = splitEmails(to);
  if (addr.bad.length) return { ok: false, note: `메일 주소 형식이 틀렸습니다: ${addr.bad.join(', ')}` };
  if (!addr.ok.length) return { ok: false, note: '받는 메일 주소가 없습니다' };
  const files = {};
  for (const kind of ['xml', 'pdf']) {
    const f = await getFile(doc.id, kind);
    if (!f.ok) return { ok: false, note: `${kind.toUpperCase()} 파일이 없습니다 — 먼저 「PDF 다시 만들기」/「상태 확인」` };
    files[kind] = f;
  }
  const settings = await loadSettings();
  const cust = doc.customer_id ? (await query(`SELECT name, fiscal_name FROM customers WHERE id=$1`, [doc.customer_id])).rows[0] : null;
  const { erp } = await pdfContext(doc, null);
  const m = composeMail({ doc, settings, seller: erp.seller, customerName: doc.recipient_name || (cust && (cust.fiscal_name || cust.name)) || '', dueDate: erp.dueDate });
  const r = await sendMail({
    settings, to: addr.ok.join(', '), subject: m.subject, html: m.html, text: m.text,
    attachments: [
      { filename: files.pdf.file_name, content: fromDataUrl(files.pdf.data), contentType: 'application/pdf' },
      { filename: files.xml.file_name, content: fromDataUrl(files.xml.data), contentType: 'application/xml' },
    ],
  });
  if (r.ok) await query(`UPDATE cfdi_documents SET email_to=$1, emailed_at=now(), email_error=NULL WHERE id=$2`, [addr.ok.join(', '), doc.id]);
  else await query(`UPDATE cfdi_documents SET email_error=$1 WHERE id=$2`, [String(r.note || '').slice(0, 500), doc.id]);
  return { ok: r.ok, note: r.ok ? `${addr.ok.join(', ')}${r.cc && r.cc.length ? ' (CC ' + r.cc.join(', ') + ')' : ''} 로 보냈습니다` : r.note };
}

export async function retryDoc(docId, user) {
  const doc = (await query(`SELECT * FROM cfdi_documents WHERE id=$1`, [docId])).rows[0];
  if (!doc) return { error: 'not_found' };
  if (doc.status !== 'pending') return { error: 'not_pending', note: `상태가 ${doc.status} 입니다` };
  if (doc.env !== faConfig().env) return { error: 'env_mismatch', note: `이 문서는 ${doc.env} 환경에서 만들어졌고 지금 키는 ${faConfig().env} 입니다 — 다른 환경으로 다시 보내지 않습니다(목록에서 「오류 처리」)` };
  let erpTotal = null;
  if (doc.kind === 'I') { const s = (await query(`SELECT total_mxn FROM sales_invoices WHERE id=$1`, [doc.sales_invoice_id])).rows[0]; erpTotal = s ? r2(Number(s.total_mxn)) : null; }
  return sendAndFinalize(doc, user, { erpTotal });
}

// 다른 환경(test↔live)에서 남은 「결과 모름」 문서를 정리 — 지금 키로는 확인할 수 없으므로 오류로 닫는다(디렉터)
export async function abandonDoc(docId, user) {
  const doc = (await query(`SELECT * FROM cfdi_documents WHERE id=$1`, [docId])).rows[0];
  if (!doc) return { error: 'not_found' };
  if (doc.status !== 'pending') return { error: 'not_pending', note: `상태가 ${doc.status} 입니다` };
  if (doc.env === faConfig().env) return { error: 'same_env', note: '지금 환경의 문서는 「재시도」로 확인하세요' };
  await query(`UPDATE cfdi_documents SET status='error', error_msg=$1 WHERE id=$2 AND status='pending'`,
    [`${doc.env} 환경 문서 — 환경 전환으로 정리(결과 미확인). ${doc.env === 'test' ? '시험 문서라 SAT 효력 없음.' : 'FiscalAPI 대시보드에서 발행 여부 확인 필요.'}`, doc.id]);
  await logEvent({ userId: user.userId, action: 'update', target: `cfdi:${doc.id}`, detail: { abandon: true, env: doc.env } });
  return { ok: true, note: '오류로 정리했습니다' };
}

// ── 파일 받기(없으면 FiscalAPI 에서 다시) ─────────────────────────────────
export async function getFile(docId, kind) {
  const doc = (await query(`SELECT * FROM cfdi_documents WHERE id=$1`, [docId])).rows[0];
  if (!doc) return { error: 'not_found' };
  let f = (await query(`SELECT file_name, mime_type, file_data FROM cfdi_files WHERE cfdi_id=$1 AND file_kind=$2 ORDER BY id DESC LIMIT 1`, [docId, kind])).rows[0];
  // ERP 인쇄본을 아직 만든 적 없으면(pdf_built_at 없음 = 09b 이전 발행분의 FiscalAPI 보라색 PDF 등) 지금 만든다
  if (kind === 'pdf' && doc.uuid && !doc.pdf_built_at) {
    const b = await rebuildPdf(doc.id).catch(() => null);   // XML 이 없으면 FiscalAPI 에서 받아 저장 후 생성
    if (b && b.ok) f = (await query(`SELECT file_name, mime_type, file_data FROM cfdi_files WHERE cfdi_id=$1 AND file_kind=$2 ORDER BY id DESC LIMIT 1`, [docId, kind])).rows[0];
  }
  if (!f && kind === 'pdf' && doc.uuid && (await xmlOf(doc))) {
    await buildPdf(doc).catch(() => {});
    f = (await query(`SELECT file_name, mime_type, file_data FROM cfdi_files WHERE cfdi_id=$1 AND file_kind=$2 ORDER BY id DESC LIMIT 1`, [docId, kind])).rows[0];
  }
  if (!f && kind !== 'ack' && doc.fiscalapi_id) {
    await fetchFiles(doc, null).catch(() => {});
    f = (await query(`SELECT file_name, mime_type, file_data FROM cfdi_files WHERE cfdi_id=$1 AND file_kind=$2 ORDER BY id DESC LIMIT 1`, [docId, kind])).rows[0];
  }
  return f ? { ok: true, file_name: f.file_name, mime_type: f.mime_type, data: f.file_data } : { error: 'no_file', note: '파일을 받지 못했습니다' };
}

// ── 취소 · 상태 ──────────────────────────────────────────────────────────
export async function cancelDoc(docId, { reason, replacementUuid }, user) {
  const doc = (await query(`SELECT * FROM cfdi_documents WHERE id=$1`, [docId])).rows[0];
  if (!doc) return { error: 'not_found' };
  if (doc.source === 'sat') return { error: 'external_doc', note: '다른 프로그램(Contpaqi 등)에서 발행해 SAT 에서 가져온 CFDI 입니다 — 취소는 발행한 프로그램에서 하세요' };
  if (!['stamped', 'cancel_rejected'].includes(doc.status)) return { error: 'not_cancelable', note: `상태 ${doc.status} — 취소할 수 없습니다` };
  if (!['01', '02', '03', '04'].includes(reason)) return { error: 'bad_reason' };
  let repl = null;
  if (reason === '01') {
    repl = String(replacementUuid || '').trim().toUpperCase();
    if (!repl) {
      const r = (await query(`SELECT uuid FROM cfdi_documents WHERE replaces_id=$1 AND status='stamped' ORDER BY id DESC LIMIT 1`, [doc.id])).rows[0];
      repl = r ? r.uuid : '';
    }
    if (!repl) return { error: 'replacement_required', note: '사유 01 은 대체 인보이스(먼저 발행된 새 CFDI)가 필요합니다' };
  }
  // 이 인보이스에 유효 REP·Egreso 가 걸려 있으면 SAT 가 거부한다(관련 문서 먼저 취소)
  if (doc.kind === 'I') {
    const rel = (await query(
      `SELECT d.serie, d.folio, d.kind FROM cfdi_documents d
        WHERE d.status = ANY($2::text[]) AND (d.related_id=$1 OR d.id IN (SELECT cfdi_id FROM cfdi_payment_docs WHERE invoice_cfdi_id=$1)) LIMIT 3`,
      [doc.id, ACTIVE])).rows;
    if (rel.length) return { error: 'related_active', note: `이 인보이스에 연결된 유효 문서(${rel.map((x) => `${x.kind} ${x.serie}-${x.folio}`).join(', ')})를 먼저 취소하세요` };
  }
  const resp = await fa.cancel({ id: doc.fiscalapi_id, cancellationReasonCode: reason, replacementUuid: repl || undefined });
  if (!resp.ok) {
    const text = [resp.message, resp.details].filter(Boolean).join(' · ').slice(0, 2000);
    await logEvent({ userId: user.userId, action: 'update', target: `cfdi:${doc.id}`, result: 'denied', detail: { cancel: reason, failed: true, error: text.slice(0, 400) } });
    return { error: 'cancel_failed', note: text, hints: explainError(text) };
  }
  await query(`UPDATE cfdi_documents SET status='cancel_requested', cancel_reason=$1, replacement_uuid=$2, cancel_requested_at=now(), cancel_requested_by=$3, sat_status=$4 WHERE id=$5`,
    [reason, repl, user.userId, JSON.stringify(resp.data && resp.data.invoiceUuids ? resp.data.invoiceUuids : null), doc.id]);
  if (resp.data && resp.data.base64CancellationAcknowledgement) {
    await storeFile({ ...doc }, 'ack', resp.data.base64CancellationAcknowledgement, baseName(doc) + '_acuse_cancelacion.xml').catch(() => {});
  }
  await logEvent({ userId: user.userId, action: 'update', target: `cfdi:${doc.id}`, detail: { cancel: reason, replacement: repl } });
  const st = await refreshStatus(doc.id).catch(() => null);
  return { ok: true, status: (st && st.status) || 'cancel_requested', note: (st && st.note) || 'SAT 에 취소를 요청했습니다' };
}

export async function refreshStatus(docId) {
  const doc = (await query(`SELECT * FROM cfdi_documents WHERE id=$1`, [docId])).rows[0];
  if (doc && doc.source === 'sat') return { error: 'external_doc', note: 'SAT 에서 가져온 CFDI — 취소 여부는 매주 SAT 메타데이터로 갱신됩니다' };
  if (!doc || !doc.fiscalapi_id) return { error: 'not_found' };
  const r = await fa.status(doc.fiscalapi_id);
  if (!r.ok) return { error: 'status_failed', note: r.message };
  const next = interpretSatStatus(r.data);
  let status = doc.status;
  if (next === 'cancelled' && doc.status !== 'cancelled') status = 'cancelled';
  else if (next === 'cancel_rejected' && doc.status === 'cancel_requested') status = 'cancel_rejected';
  else if (next === 'stamped' && doc.status === 'cancel_rejected') status = 'cancel_rejected';
  await query(`UPDATE cfdi_documents SET status=$1, sat_status=$2, sat_checked_at=now(), cancelled_at=CASE WHEN $1='cancelled' THEN COALESCE(cancelled_at, now()) ELSE cancelled_at END WHERE id=$3`,
    [status, JSON.stringify(r.data || null), doc.id]);
  if (status === 'cancelled' && doc.kind === 'E' && doc.nota_credito_id) {
    await query(`UPDATE notas_credito SET cfdi_uuid=NULL WHERE id=$1 AND upper(cfdi_uuid)=upper($2)`, [doc.nota_credito_id, doc.uuid]);
  }
  const label = { stamped: 'Vigente', cancel_requested: '취소 요청 중(고객 수락 대기일 수 있음)', cancelled: '취소됨', cancel_rejected: '고객이 취소를 거절함' }[status] || status;
  return { ok: true, status, note: `SAT 상태: ${label}`, raw: r.data };
}

// ── Egreso(NC) ───────────────────────────────────────────────────────────
async function ncContext(q, ncId, lock = false) {
  const nc = (await q(`SELECT * FROM notas_credito WHERE id=$1${lock ? ' FOR UPDATE' : ''}`, [ncId])).rows[0];
  if (!nc) return null;
  const related = await currentStampedInvoiceDoc(q, nc.invoice_id);
  const customer = (await q(`SELECT id, code, name, rfc, fiscal_name, tax_regime, fiscal_zip, cfdi_use, cfdi_email, (constancia_fiscal IS NOT NULL AND btrim(constancia_fiscal) <> '') AS has_csf FROM customers WHERE id=$1`, [nc.customer_id])).rows[0];
  const active = (await q(`SELECT * FROM cfdi_documents WHERE kind='E' AND nota_credito_id=$1 AND status = ANY($2::text[]) ORDER BY id DESC LIMIT 1`, [ncId, ACTIVE])).rows[0] || null;
  return { nc, related, customer, active };
}
export async function previewEgreso(ncId, opts = {}) {
  const ctx = await ncContext(query, ncId);
  if (!ctx) return { error: 'not_found' };
  const settings = await loadSettings();
  const env = faConfig().env;
  const form = opts.form || settings.nc_payment_form || '15';
  const r = egresoChecks({ ...ctx, settings, env, form });
  if (!faReady()) { r.checks.unshift({ key: 'keys', ok: false, level: 'error', msg: 'FiscalAPI 키가 없습니다' }); r.blocking = true; }
  return { ...r, form, env, email: ctx.customer.cfdi_email || null, customer: ctx.customer, serie: settings.serie_e, next_folio: Number(settings.next_folio_e) };
}
export async function stampEgreso(ncId, opts, user) {
  if (!faReady()) return { error: 'not_configured' };
  const env = faConfig().env;
  const prep = await withTx(async (c) => {
    const q = c.query.bind(c);
    const ctx = await ncContext(q, ncId, true);
    if (!ctx) return { error: 'not_found' };
    const settings = await loadSettings(q);
    const form = opts.form || settings.nc_payment_form || '15';
    const r = egresoChecks({ ...ctx, settings, env, form });
    if (r.blocking) return { error: 'checks_failed', checks: r.checks, errors: r.errors };
    const folio = await nextFolio(c, 'E');
    const payload = buildEgreso({ ...ctx, settings, folio, form, date: cdmxStamp() });
    const doc = (await q(
      `INSERT INTO cfdi_documents (kind, nota_credito_id, sales_invoice_id, customer_id, related_id, env, status, idem_key, serie, folio,
                                   subtotal_mxn, iva_mxn, total_mxn, payment_method, payment_form, cfdi_use, recipient_rfc, recipient_name, request_json, email_to, created_by)
       VALUES ('E',$1,$2,$3,$4,$5,'pending',$6,$7,$8,$9,$10,$11,'PUE',$12,$13,$14,$15,$16,$17,$18) RETURNING *`,
      [ncId, ctx.nc.invoice_id, ctx.customer.id, ctx.related.id, env, `rfx-${env}-E-${ncId}-${settings.serie_e}${folio}`, settings.serie_e, String(folio),
        r.totals.subtotal, r.totals.iva, r.totals.total, form, payload.recipient.cfdiUseCode, payload.recipient.tin, payload.recipient.legalName,
        JSON.stringify(payload), opts.email === false ? null : (ctx.customer.cfdi_email || null), user.userId])).rows[0];
    return { doc, settings };
  });
  if (prep.error) return prep;
  return sendAndFinalize(prep.doc, user, { settings: prep.settings });
}

// ── REP ──────────────────────────────────────────────────────────────────
// 2026-12-10 · REP 의 원 인보이스: ERP 발행분 + (운영 live · ERP 발행 시작일 이후 입금이면) SAT 에서 가져온 Contpaqi 발행분
//   여러 매출을 묶은 발행분은 대표 매출(sales_invoice_id) 하나로 모아 DoctoRelacionado 한 줄
async function repInvoiceDoc(q, invoiceId) {
  const erp = await currentStampedInvoiceDoc(q, invoiceId);
  if (erp) return erp;
  return (await q(`SELECT * FROM cfdi_documents WHERE kind='I' AND status='stamped' AND source='sat'
                     AND (sales_invoice_id=$1 OR id IN (SELECT cfdi_id FROM cfdi_doc_invoices WHERE sales_invoice_id=$1))
                   ORDER BY id DESC LIMIT 1`, [invoiceId])).rows[0] || null;
}
// Contpaqi 가 보낸 REP 이력(취소 제외) — 회차·지급액·마지막 잔액
async function extRepSummary(q, uuid) {
  let rows = [];
  try {
    rows = (await q(`SELECT e.parcialidad, e.pagado, e.insoluto, to_char(e.fecha_pago,'YYYY-MM-DD') AS fecha, e.rep_serie, e.rep_folio
                       FROM cfdi_ext_rep_docs e LEFT JOIN cfdi_received r ON r.uuid=e.rep_uuid
                      WHERE e.doc_uuid=$1 AND COALESCE(r.sat_status,'vigente') <> 'cancelado'
                      ORDER BY e.parcialidad, e.fecha_pago`, [String(uuid || '').toUpperCase()])).rows;
  } catch (e) { if (!missingTable(e)) throw e; }
  if (!rows.length) return null;
  const last = rows[rows.length - 1];
  return { rows, maxParc: Math.max(...rows.map((r) => Number(r.parcialidad) || 0)), paid: r2(rows.reduce((a, r) => a + Number(r.pagado || 0), 0)), lastInsoluto: r2(Number(last.insoluto)) };
}

async function repContext(q, paymentId) {
  const pay = (await q(`SELECT p.*, to_char(p.pay_date,'YYYY-MM-DD') AS pay_ymd, a.name AS account_name, a.cfdi_payment_form, a.bank_rfc AS acc_bank_rfc, a.bank_clabe AS acc_bank_clabe
                          FROM sales_payments p LEFT JOIN accounts a ON a.id=p.account_id WHERE p.id=$1`, [paymentId])).rows[0];
  if (!pay) return null;
  const customer = (await q(`SELECT id, code, name, rfc, fiscal_name, tax_regime, fiscal_zip, cfdi_use, cfdi_email, (constancia_fiscal IS NOT NULL AND btrim(constancia_fiscal) <> '') AS has_csf FROM customers WHERE id=$1`, [pay.customer_id])).rows[0];
  // 아직 유효 REP 에 들어가지 않은 현금 반제
  const allocations = (await q(
    `SELECT al.id, al.invoice_id, al.amount FROM sales_payment_allocations al
      WHERE al.payment_id=$1 AND COALESCE(al.kind,'cash')='cash'
        AND al.id NOT IN (SELECT unnest(pd.allocation_ids) FROM cfdi_payment_docs pd JOIN cfdi_documents d ON d.id=pd.cfdi_id WHERE d.status = ANY($2::text[]))
      ORDER BY al.id`, [paymentId, ACTIVE])).rows;
  const settings = await loadSettings(q);
  const live = faConfig().env === 'live';
  const invoiceCfdis = new Map(), prior = new Map(), egresos = new Map(), skip = new Map();
  // 매출 → 원 인보이스 CFDI (묶음이면 대표 매출 키로 모음)
  const keyOf = new Map();
  for (const iid of [...new Set(allocations.map((a) => Number(a.invoice_id)))]) {
    const ic = await repInvoiceDoc(q, iid);
    const key = ic && ic.source === 'sat' && ic.sales_invoice_id ? Number(ic.sales_invoice_id) : iid;
    keyOf.set(iid, key);
    if (!ic || invoiceCfdis.has(key)) continue;
    if (ic.source === 'sat') {
      // Contpaqi 발행분은 운영(live) + ERP 발행 시작일 이후 입금만 — 그 전은 Contpaqi 에서 REP (이중 발행 방지)
      if (!live) { skip.set(key, 'Contpaqi 발행분 — FiscalAPI 가 시험(test) 모드라 Contpaqi 에서 REP'); continue; }
      const repFrom = settings.rep_from || settings.go_live;   // 0381 · REP 시작일(없으면 ERP 발행 시작일)
      if (!repFrom || pay.pay_ymd < repFrom) { skip.set(key, `Contpaqi 발행분 — REP 시작일(${repFrom || '미설정'}) 이전 입금이라 Contpaqi 에서 REP`); continue; }
    }
    invoiceCfdis.set(key, ic);
    const pr = (await q(`SELECT COUNT(*)::int AS n, COALESCE(SUM(pd.amount),0) AS paid FROM cfdi_payment_docs pd JOIN cfdi_documents d ON d.id=pd.cfdi_id
                          WHERE pd.invoice_cfdi_id=$1 AND d.status = ANY($2::text[])`, [ic.id, ACTIVE])).rows[0];
    const ext = ic.source === 'sat' ? await extRepSummary(q, ic.uuid) : null;
    prior.set(Number(ic.id), ext
      ? { count: ext.maxParc + Number(pr.n), paid: Number(pr.paid), base: ext.lastInsoluto, ext }
      : { count: Number(pr.n), paid: Number(pr.paid) });
    const eg = (await q(`SELECT COALESCE(SUM(total_mxn),0) AS t FROM cfdi_documents WHERE kind='E' AND related_id=$1 AND status = ANY($2::text[])`, [ic.id, ACTIVE])).rows[0];
    egresos.set(Number(ic.id), Number(eg.t));
  }
  const mapped = allocations.map((a) => ({ ...a, invoice_id: keyOf.get(Number(a.invoice_id)) || Number(a.invoice_id) }));
  // 같은 입금일의 REP 가 Contpaqi 에서 이미 나갔으면(금액 ±1) 다시 내지 않음
  const sums = new Map();
  for (const a of mapped) sums.set(a.invoice_id, r2((sums.get(a.invoice_id) || 0) + Number(a.amount)));
  for (const [key, ic] of invoiceCfdis) {
    const pr = prior.get(Number(ic.id));
    if (!pr || !pr.ext) continue;
    const hit = pr.ext.rows.find((x) => x.fecha === pay.pay_ymd && Math.abs(Number(x.pagado) - (sums.get(key) || 0)) <= 1);
    if (hit) { skip.set(key, `Contpaqi 에서 이미 REP 발행(${[hit.rep_serie, hit.rep_folio].filter(Boolean).join('-') || '—'} · ${hit.fecha} · ${Number(hit.pagado).toFixed(2)})`); invoiceCfdis.delete(key); }
  }
  const plan = planRep({ allocations: mapped, invoiceCfdis, prior, egresos, skip });
  return { pay, customer, plan };
}
// REP 은행 정보: 입력값(opts.bank) > 이 입금에 저장된 값 > 이 고객이 지난번 쓴 계좌 · 받은 쪽은 입금 계좌 설정(은행 RFC·CLABE)
async function repBank(q, ctx, inBank) {
  const p = ctx.pay, b = inBank || {};
  const has = (k) => Object.prototype.hasOwnProperty.call(b, k);
  let src_account = has('src_account') ? b.src_account : p.src_account;
  let src_bank_rfc = has('src_bank_rfc') ? b.src_bank_rfc : p.src_bank_rfc;
  const operation_no = has('operation_no') ? b.operation_no : p.operation_no;
  let from_last = false;
  if (!has('src_account') && !p.src_account) {
    const last = (await q(`SELECT src_account, src_bank_rfc FROM sales_payments WHERE customer_id=$1 AND id<>$2 AND src_account IS NOT NULL AND btrim(src_account)<>'' ORDER BY pay_date DESC, id DESC LIMIT 1`, [p.customer_id, p.id])).rows[0];
    if (last) { src_account = last.src_account; src_bank_rfc = src_bank_rfc || last.src_bank_rfc; from_last = true; }
  }
  if (src_account && !src_bank_rfc) { const g = bankFromAccount(src_account); if (g && g.rfc) src_bank_rfc = g.rfc; }
  const dst_account = p.acc_bank_clabe || null;
  let dst_bank_rfc = p.acc_bank_rfc || null;
  if (dst_account && !dst_bank_rfc) { const g = bankFromAccount(dst_account); if (g && g.rfc) dst_bank_rfc = g.rfc; }
  const clean = (v) => (v == null || String(v).trim() === '' ? null : String(v).trim());
  return { src_account: clean(src_account), src_bank_rfc: clean(src_bank_rfc) && clean(src_bank_rfc).toUpperCase(), operation_no: clean(operation_no),
    dst_account: clean(dst_account), dst_bank_rfc: clean(dst_bank_rfc), from_last,
    src_bank_name: (bankFromAccount(src_account) || {}).name || null, dst_bank_name: (bankFromAccount(dst_account) || {}).name || null };
}

export async function previewRep(paymentId, opts = {}) {
  const ctx = await repContext(query, paymentId);
  if (!ctx) return { error: 'not_found' };
  const settings = await loadSettings();
  const env = faConfig().env;
  const form = opts.form || ctx.pay.cfdi_payment_form || '03';
  const bank = await repBank(query, ctx, opts.bank);
  const r = repChecks({ plan: ctx.plan, customer: ctx.customer, settings, env, form, payDate: ctx.pay.pay_ymd, bank });
  if (!faReady()) { r.checks.unshift({ key: 'keys', ok: false, level: 'error', msg: 'FiscalAPI 키가 없습니다' }); r.blocking = true; }
  return { ...r, form, env, plan: ctx.plan, pay_date: ctx.pay.pay_ymd, deadline: repDeadline(ctx.pay.pay_ymd), account: ctx.pay.account_name, email: ctx.customer.cfdi_email || null, customer: ctx.customer, serie: settings.serie_p, next_folio: Number(settings.next_folio_p),
    bank, bank_allowed: BANK_FORMS.includes(form) };
}
export async function stampRep(paymentId, opts, user) {
  if (!faReady()) return { error: 'not_configured' };
  const env = faConfig().env;
  const prep = await withTx(async (c) => {
    const q = c.query.bind(c);
    await q(`SELECT id FROM sales_payments WHERE id=$1 FOR UPDATE`, [paymentId]);
    const ctx = await repContext(q, paymentId);
    if (!ctx) return { error: 'not_found' };
    const settings = await loadSettings(q);
    const form = opts.form || ctx.pay.cfdi_payment_form || '03';
    const bank = await repBank(q, ctx, opts.bank);
    const r = repChecks({ plan: ctx.plan, customer: ctx.customer, settings, env, form, payDate: ctx.pay.pay_ymd, bank });
    if (r.blocking) return { error: 'checks_failed', checks: r.checks, errors: r.errors };
    // 입력한 고객 계좌·운영번호는 입금에 저장(다음 REP·같은 고객 다음 입금의 기본값)
    await q(`UPDATE sales_payments SET src_account=$2, src_bank_rfc=$3, operation_no=$4 WHERE id=$1`, [paymentId, bank.src_account, bank.src_bank_rfc, bank.operation_no]);
    const folio = await nextFolio(c, 'P');
    const payload = buildPago({ plan: ctx.plan, customer: ctx.customer, settings, folio, form, payDate: ctx.pay.pay_ymd, date: cdmxStamp(), bank });
    const doc = (await q(
      `INSERT INTO cfdi_documents (kind, payment_id, customer_id, env, status, idem_key, serie, folio, total_mxn, payment_form, cfdi_use,
                                   recipient_rfc, recipient_name, request_json, email_to, created_by)
       VALUES ('P',$1,$2,$3,'pending',$4,$5,$6,$7,$8,'CP01',$9,$10,$11,$12,$13) RETURNING *`,
      [paymentId, ctx.customer.id, env, `rfx-${env}-P-${paymentId}-${settings.serie_p}${folio}`, settings.serie_p, String(folio), ctx.plan.amount, form,
        payload.recipient.tin, payload.recipient.legalName, JSON.stringify(payload), opts.email === false ? null : (ctx.customer.cfdi_email || null), user.userId])).rows[0];
    for (const d of ctx.plan.docs) {
      await q(`INSERT INTO cfdi_payment_docs (cfdi_id, invoice_cfdi_id, sales_invoice_id, payment_id, allocation_ids, partiality, prev_balance, amount, remaining)
               VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [doc.id, d.invoice_cfdi_id, d.invoice_id, paymentId, d.allocation_ids, d.partiality, d.prev_balance, d.amount, d.remaining]);
    }
    return { doc, settings };
  });
  if (prep.error) return prep;
  return sendAndFinalize(prep.doc, user, { settings: prep.settings });
}

// ── 목록 ─────────────────────────────────────────────────────────────────
export async function pendingSales({ settings } = {}) {
  settings = settings || await loadSettings();
  const since = settings.go_live || null;
  const rows = (await query(
    `SELECT s.id, to_char(s.inv_date,'YYYY-MM-DD') AS inv_date, s.sat_no, s.subtotal_mxn, s.iva_mxn, s.total_mxn, s.credit_days,
            c.code AS customer_code, c.name AS customer_name, c.rfc,
            (c.fiscal_name IS NOT NULL AND c.tax_regime IS NOT NULL AND c.fiscal_zip IS NOT NULL) AS fiscal_ok,
            d.id AS last_doc_id, d.status AS last_status, d.error_msg AS last_error
       FROM sales_invoices s JOIN customers c ON c.id=s.customer_id
       LEFT JOIN LATERAL (SELECT id, status, error_msg FROM cfdi_documents WHERE kind='I' AND sales_invoice_id=s.id ORDER BY id DESC LIMIT 1) d ON true
      WHERE s.deleted_at IS NULL AND s.status='posted' AND s.total_mxn > 0   -- 0원(PRO 판촉물만) 매출은 대상 아님
        AND (s.sat_no IS NULL OR s.sat_no LIKE 'TMP-%')
        AND NOT EXISTS (SELECT 1 FROM cfdi_documents x WHERE x.kind='I' AND x.sales_invoice_id=s.id AND x.status IN ('stamped','cancel_requested'))
        AND s.inv_date >= COALESCE($1::date, (now() AT TIME ZONE 'America/Mexico_City')::date - 60)
      ORDER BY s.inv_date DESC, s.id DESC LIMIT 300`, [since])).rows;
  return rows;
}
export async function pendingNc() {
  return (await query(
    `SELECT n.id, n.invoice_id, n.concepto, n.base_mxn, n.iva_mxn, n.total_mxn, n.status, to_char(n.approved_at,'YYYY-MM-DD') AS approved_at,
            c.code AS customer_code, c.name AS customer_name, d.serie, d.folio, d.uuid
       FROM notas_credito n JOIN customers c ON c.id=n.customer_id
       JOIN LATERAL (SELECT serie, folio, uuid FROM cfdi_documents WHERE kind='I' AND sales_invoice_id=n.invoice_id AND status='stamped' AND source <> 'sat' ORDER BY id DESC LIMIT 1) d ON true
      WHERE n.status IN ('approved','applied') AND n.cfdi_uuid IS NULL
        AND NOT EXISTS (SELECT 1 FROM cfdi_documents e WHERE e.kind='E' AND e.nota_credito_id=n.id AND e.status IN ('pending','stamped','cancel_requested'))
      ORDER BY n.id DESC LIMIT 200`)).rows;
}
export async function pendingRep() {
  const settings = await loadSettings();
  const repFrom = settings.rep_from || settings.go_live;   // 0381 · Contpaqi 발행분 REP 시작일(없으면 ERP 발행 시작일)
  const extOn = faConfig().env === 'live' && !!repFrom;    // Contpaqi 발행분 REP 는 운영 + 그날 이후 입금만
  const rows = (await query(
    `SELECT p.id AS payment_id, to_char(p.pay_date,'YYYY-MM-DD') AS pay_date, p.amount AS payment_amount,
            c.code AS customer_code, c.name AS customer_name, a.name AS account_name,
            COUNT(DISTINCT al.invoice_id)::int AS invoices, SUM(al.amount) AS rep_amount
       FROM sales_payment_allocations al
       JOIN sales_payments p ON p.id=al.payment_id
       JOIN customers c ON c.id=p.customer_id
       LEFT JOIN accounts a ON a.id=p.account_id
      WHERE COALESCE(al.kind,'cash')='cash'
        AND EXISTS (SELECT 1 FROM cfdi_documents d WHERE d.kind='I' AND d.status='stamped' AND d.payment_method='PPD'
                      AND (d.sales_invoice_id=al.invoice_id OR d.id IN (SELECT cfdi_id FROM cfdi_doc_invoices WHERE sales_invoice_id=al.invoice_id))
                      AND (d.source <> 'sat' OR ($1::boolean AND p.pay_date >= $2::date
                           AND NOT EXISTS (SELECT 1 FROM cfdi_ext_rep_docs e LEFT JOIN cfdi_received rr ON rr.uuid=e.rep_uuid
                                            WHERE e.doc_uuid=upper(d.uuid) AND e.fecha_pago=p.pay_date AND COALESCE(rr.sat_status,'vigente') <> 'cancelado'))))
        AND al.id NOT IN (SELECT unnest(pd.allocation_ids) FROM cfdi_payment_docs pd JOIN cfdi_documents x ON x.id=pd.cfdi_id WHERE x.status IN ('pending','stamped','cancel_requested'))
      GROUP BY p.id, p.pay_date, p.amount, c.code, c.name, a.name
      ORDER BY p.pay_date ASC, p.id ASC LIMIT 300`, [extOn, repFrom || '2999-12-31'])).rows;
  const today = cdmxStamp().slice(0, 10);
  // 2026-12-10 · 같은 고객 입금이 여러 건이어도 구분되도록 입금별 인보이스 번호(Serie-Folio · SAT 번호 · UUID)를 함께 보낸다
  const byPay = new Map();
  if (rows.length) {
    const inv = (await query(
      `SELECT al.payment_id, al.invoice_id, SUM(al.amount) AS amount, si.sat_no, si.folio_no, si.total_mxn,
              to_char(si.inv_date,'YYYY-MM-DD') AS invoice_date,
              (SELECT d.serie||'-'||d.folio FROM cfdi_documents d WHERE d.kind='I' AND d.status='stamped'
                  AND (d.sales_invoice_id=al.invoice_id OR d.id IN (SELECT cfdi_id FROM cfdi_doc_invoices WHERE sales_invoice_id=al.invoice_id))
                ORDER BY (d.env='live') DESC, d.id DESC LIMIT 1) AS cfdi_no,
              (SELECT d.uuid FROM cfdi_documents d WHERE d.kind='I' AND d.status='stamped'
                  AND (d.sales_invoice_id=al.invoice_id OR d.id IN (SELECT cfdi_id FROM cfdi_doc_invoices WHERE sales_invoice_id=al.invoice_id))
                ORDER BY (d.env='live') DESC, d.id DESC LIMIT 1) AS uuid
         FROM sales_payment_allocations al JOIN sales_invoices si ON si.id=al.invoice_id
        WHERE al.payment_id = ANY($1::bigint[]) AND COALESCE(al.kind,'cash')='cash'
          AND al.id NOT IN (SELECT unnest(pd.allocation_ids) FROM cfdi_payment_docs pd JOIN cfdi_documents x ON x.id=pd.cfdi_id WHERE x.status IN ('pending','stamped','cancel_requested'))
        GROUP BY al.payment_id, al.invoice_id, si.sat_no, si.folio_no, si.total_mxn, si.inv_date
        ORDER BY al.payment_id, al.invoice_id`, [rows.map((r) => r.payment_id)])).rows;
    for (const x of inv) {
      if (!byPay.has(String(x.payment_id))) byPay.set(String(x.payment_id), []);
      byPay.get(String(x.payment_id)).push({ invoice_id: x.invoice_id, amount: r2(Number(x.amount)), total: x.total_mxn == null ? null : r2(Number(x.total_mxn)),
        sat_no: x.sat_no || null, folio_no: x.folio_no || null, cfdi_no: x.cfdi_no || null, uuid: x.uuid || null, invoice_date: x.invoice_date || null });
    }
  }
  return rows.map((r) => {
    const dl = repDeadline(r.pay_date);
    return { ...r, payment_amount: r2(Number(r.payment_amount)), rep_amount: r2(Number(r.rep_amount)), deadline: dl, days_left: dl ? daysBetween(today, dl) : null,
      inv: byPay.get(String(r.payment_id)) || [] };
  });
}

export async function listDocs({ ym, kind, status, q: kw } = {}) {
  const where = [], args = [];
  if (ym && /^\d{4}-\d{2}$/.test(ym)) { args.push(ym); where.push(`to_char(d.created_at AT TIME ZONE 'America/Mexico_City','YYYY-MM')=$${args.length}`); }
  if (kind && ['I', 'E', 'P', 'N'].includes(kind)) { args.push(kind); where.push(`d.kind=$${args.length}`); }
  else where.push(`d.kind<>'N'`);   // 0386 · 주급 CFDI 는 인사 › 급여 화면에서
  if (status) { args.push(status); where.push(`d.status=$${args.length}`); }
  if (kw) { args.push('%' + String(kw).trim() + '%'); where.push(`(d.uuid ILIKE $${args.length} OR (d.serie||'-'||d.folio) ILIKE $${args.length} OR c.name ILIKE $${args.length} OR c.code ILIKE $${args.length}
      OR ('#'||d.payment_id) ILIKE $${args.length}
      OR EXISTS (SELECT 1 FROM cfdi_payment_docs pd JOIN cfdi_documents ic ON ic.id=pd.invoice_cfdi_id WHERE pd.cfdi_id=d.id AND ((COALESCE(ic.serie,'')||'-'||ic.folio) ILIKE $${args.length} OR ic.uuid ILIKE $${args.length})))`); }
  const rows = (await query(
    `SELECT d.id, d.kind, d.status, d.env, d.serie, d.folio, d.uuid, d.subtotal_mxn, d.iva_mxn, d.total_mxn, d.payment_method, d.payment_form,
            d.sales_invoice_id, d.nota_credito_id, d.payment_id, d.error_msg, d.total_mismatch, d.email_to, d.emailed_at, d.email_error, d.quote_no, d.customer_po, d.source,
            to_char(d.created_at AT TIME ZONE 'America/Mexico_City','YYYY-MM-DD HH24:MI') AS created,
            to_char(d.stamped_at AT TIME ZONE 'America/Mexico_City','YYYY-MM-DD HH24:MI') AS stamped,
            d.cancel_reason, c.code AS customer_code, c.name AS customer_name, u.name AS by_name,
            (SELECT COUNT(*)::int FROM cfdi_documents r WHERE r.replaces_id=d.id AND r.status='stamped') AS replaced,
            -- 2026-12-10 · 연결된 매출(여러 건 가능) · PAC 총액 vs ERP 총액 차이 표시용
            (SELECT array_agg(x.sales_invoice_id ORDER BY x.sales_invoice_id) FROM cfdi_doc_invoices x WHERE x.cfdi_id=d.id) AS inv_ids,
            CASE WHEN d.total_mismatch THEN COALESCE(CASE WHEN d.source='sat' THEN NULL ELSE (d.response_json->>'total')::numeric END, d.total_mxn) END AS pac_total,
            CASE WHEN d.total_mismatch THEN
              CASE WHEN d.kind='I' THEN COALESCE((SELECT SUM(s.total_mxn) FROM cfdi_doc_invoices x JOIN sales_invoices s ON s.id=x.sales_invoice_id WHERE x.cfdi_id=d.id),
                                                  (SELECT s.total_mxn FROM sales_invoices s WHERE s.id=d.sales_invoice_id))
                   ELSE d.total_mxn END END AS erp_total,
            -- 2026-12-11 · REP(P): 입금일 · 이 REP 로 갚은 인보이스(번호·회차·금액·잔액) — REP 「발행 완료」 목록용
            CASE WHEN d.kind='P' THEN (SELECT to_char(sp.pay_date,'YYYY-MM-DD') FROM sales_payments sp WHERE sp.id=d.payment_id) END AS pay_date,
            CASE WHEN d.kind='P' THEN (SELECT COALESCE(SUM(pd2.amount),0) FROM cfdi_payment_docs pd2 WHERE pd2.cfdi_id=d.id) END AS rep_amount,
            CASE WHEN d.kind='P' THEN (SELECT json_agg(json_build_object('serie',ic.serie,'folio',ic.folio,'uuid',ic.uuid,'invoice_id',COALESCE(pd.sales_invoice_id,ic.sales_invoice_id),
                     'partiality',pd.partiality,'amount',pd.amount,'remaining',pd.remaining) ORDER BY pd.id)
                FROM cfdi_payment_docs pd JOIN cfdi_documents ic ON ic.id=pd.invoice_cfdi_id WHERE pd.cfdi_id=d.id) END AS pay_docs
       FROM cfdi_documents d LEFT JOIN customers c ON c.id=d.customer_id LEFT JOIN users u ON u.id=COALESCE(d.stamped_by, d.created_by)
      ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
      ORDER BY d.id DESC LIMIT 500`, args)).rows;
  const n = (v) => (v == null ? null : r2(Number(v)));
  return rows.map((r) => {
    const ids = (r.inv_ids && r.inv_ids.length ? r.inv_ids : (r.sales_invoice_id ? [r.sales_invoice_id] : [])).map(Number);
    const pac = n(r.pac_total), erp = n(r.erp_total);
    return { ...r, subtotal_mxn: n(r.subtotal_mxn), iva_mxn: n(r.iva_mxn), total_mxn: n(r.total_mxn), inv_ids: ids,
      pac_total: pac, erp_total: erp, mismatch_diff: pac != null && erp != null ? r2(pac - erp) : null,
      rep_amount: n(r.rep_amount),
      pay_docs: Array.isArray(r.pay_docs) ? r.pay_docs.map((x) => ({ ...x, amount: n(x.amount), remaining: n(x.remaining) })) : null };
  });
}

export async function invoiceDocs(invoiceId) {
  const inv = (await query(`SELECT id, total_mxn, sat_no, folio_no, status, credit_days, customer_id FROM sales_invoices WHERE id=$1`, [invoiceId])).rows[0];
  if (!inv) return { error: 'not_found' };
  const docs = (await query(
    `SELECT d.id, d.kind, d.status, d.env, d.serie, d.folio, d.uuid, d.total_mxn, d.payment_method, d.payment_form, d.cfdi_use,
            d.error_msg, d.total_mismatch, d.email_to, d.emailed_at, d.email_error, d.replaces_id, d.cancel_reason, d.quote_no, d.customer_po, d.source,
            to_char(d.stamped_at AT TIME ZONE 'America/Mexico_City','YYYY-MM-DD HH24:MI') AS stamped,
            to_char(d.created_at AT TIME ZONE 'America/Mexico_City','YYYY-MM-DD HH24:MI') AS created, u.name AS by_name
       FROM cfdi_documents d LEFT JOIN users u ON u.id=COALESCE(d.stamped_by,d.created_by)
      WHERE d.sales_invoice_id=$1 OR d.id IN (SELECT cfdi_id FROM cfdi_doc_invoices WHERE sales_invoice_id=$1) ORDER BY d.id DESC`, [invoiceId])).rows;
  const reps = (await query(
    `SELECT pd.partiality, pd.prev_balance, pd.amount, pd.remaining, d.id, d.serie, d.folio, d.uuid, d.status, d.payment_id
       FROM cfdi_payment_docs pd JOIN cfdi_documents d ON d.id=pd.cfdi_id WHERE pd.sales_invoice_id=$1 ORDER BY d.id`, [invoiceId])).rows;
  let active = docs.find((d) => d.kind === 'I' && ACTIVE.includes(d.status) && d.env === 'live')
    || docs.find((d) => d.kind === 'I' && ACTIVE.includes(d.status)) || null;   // 실제(live) 먼저 · 시험은 그다음
  // 2026-12-09 · 매출 SAT 번호가 UUID 인데 이 매출에 연결된 기록이 없으면 UUID 로 찾는다(다른 매출 행에 붙어 있던 경우)
  let linkedByUuid = false;
  if (!active && isUuid(inv.sat_no)) {
    const byUuid = await docByUuid(inv.sat_no);
    if (byUuid) { active = byUuid; linkedByUuid = true; }
  }
  let erpTotal = r2(Number(inv.total_mxn));
  // 여러 매출을 묶은 발행분이면 금액 비교는 묶음 합계로
  let group = null;
  if (active) {
    const g = (await query(
      `SELECT s.id, s.total_mxn, to_char(s.inv_date,'YYYY-MM-DD') AS inv_date,
              (SELECT quote_no FROM quotes WHERE invoice_id=s.id AND deleted_at IS NULL ORDER BY id DESC LIMIT 1) AS quote_no
         FROM cfdi_doc_invoices x JOIN sales_invoices s ON s.id=x.sales_invoice_id WHERE x.cfdi_id=$1 ORDER BY s.inv_date, s.id`, [active.id])).rows;
    if (g.length > 1) {
      group = g.map((x) => ({ id: Number(x.id), total_mxn: r2(Number(x.total_mxn)), inv_date: x.inv_date, quote_no: x.quote_no }));
      erpTotal = r2(group.reduce((a, x) => a + x.total_mxn, 0));
    }
  }
  return {
    group, group_total: group ? erpTotal : null,
    invoice: { id: Number(inv.id), total_mxn: erpTotal, sat_no: inv.sat_no, folio_no: inv.folio_no, status: inv.status, credit_days: Number(inv.credit_days) },
    docs: docs.map((d) => ({ ...d, total_mxn: d.total_mxn == null ? null : r2(Number(d.total_mxn)) })),
    reps: reps.map((x) => ({ ...x, prev_balance: r2(Number(x.prev_balance)), amount: r2(Number(x.amount)), remaining: r2(Number(x.remaining)) })),
    active, amount_differs: !!(active && active.status === 'stamped' && active.total_mxn != null && Math.abs(r2(Number(active.total_mxn)) - erpTotal) > (active && active.source && active.source !== 'erp' ? EXT_AMOUNT_TOL : 0.005)),
    manual: !!(inv.sat_no && !String(inv.sat_no).startsWith('TMP-') && !active),
    sat_no_is_uuid: isUuid(inv.sat_no), linked_by_uuid: linkedByUuid,
  };
}

// ── ERP 밖(FiscalAPI 대시보드 등)에서 발행한 UUID 를 매출에 연결 (2026-12-09) ─────────────
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function isUuid(v) { return UUID_RE.test(String(v || '').trim()); }
async function docByUuid(uuid) {
  return (await query(
    `SELECT d.id, d.kind, d.status, d.env, d.serie, d.folio, d.uuid, d.total_mxn, d.payment_method, d.payment_form, d.cfdi_use,
            d.error_msg, d.total_mismatch, d.email_to, d.emailed_at, d.email_error, d.replaces_id, d.cancel_reason, d.quote_no, d.customer_po, d.source,
            d.sales_invoice_id,
            to_char(d.stamped_at AT TIME ZONE 'America/Mexico_City','YYYY-MM-DD HH24:MI') AS stamped,
            to_char(d.created_at AT TIME ZONE 'America/Mexico_City','YYYY-MM-DD HH24:MI') AS created
       FROM cfdi_documents d WHERE d.kind='I' AND upper(d.uuid)=upper($1) AND d.status IN ('stamped','cancel_requested','cancel_rejected','cancelled')
      ORDER BY d.id DESC LIMIT 1`, [String(uuid).trim()])).rows[0] || null;
}

//   FiscalAPI 목록에서 UUID 를 찾아 XML 을 받아 ERP 기록(cfdi_documents · stamped)을 만들고 인쇄본을 만든다.
//   안전장치: XML 의 UUID 가 같아야 하고, 수신자 RFC 가 고객 RFC(없으면 XAXX010101000)와 같아야 한다. 총액 차이는 total_mismatch 표시.
export async function importByUuid(invoiceId, user, { maxPages = 40 } = {}) {
  const inv = (await query(`SELECT s.id, s.sat_no, s.total_mxn, s.customer_id, c.rfc FROM sales_invoices s LEFT JOIN customers c ON c.id=s.customer_id WHERE s.id=$1`, [invoiceId])).rows[0];
  if (!inv) return { error: 'not_found' };
  if (!isUuid(inv.sat_no)) return { error: 'not_uuid', note: 'SAT 번호가 UUID 형식이 아닙니다(Contpaqi 등 다른 프로그램 번호)' };
  const uuid = String(inv.sat_no).trim().toUpperCase();
  const own = (await query(`SELECT id FROM cfdi_documents WHERE sales_invoice_id=$1 AND kind='I' AND upper(uuid)=$2 LIMIT 1`, [invoiceId, uuid])).rows[0];
  if (own) return { ok: true, cfdi_id: Number(own.id), already: true };
  const other = await docByUuid(uuid);
  if (other) return { ok: true, cfdi_id: Number(other.id), linked_by_uuid: true };
  // ERP 에 그 UUID 기록이 상태 무관하게 있는지(오류 정리·다른 매출 등) — 진단용
  const anyDoc = (await query(`SELECT id, status, env, sales_invoice_id FROM cfdi_documents WHERE upper(uuid)=$1 ORDER BY id DESC LIMIT 1`, [uuid])).rows[0];
  if (!faReady()) return { error: 'not_configured', note: 'FiscalAPI 키가 없습니다' };
  let found = null, lastErr = null, scanned = 0, shape = null, newest = null;
  const uuidOf = (x) => String(x.uuid || x.invoiceUuid || (x.stamp && x.stamp.uuid) || (x.timbre && x.timbre.uuid) || '').toUpperCase();
  for (let page = 1; page <= maxPages && !found; page++) {
    const r = await fa.invoices(page, 50);
    if (!r.ok) { lastErr = `${r.status || ''} ${r.message || ''}`.trim(); break; }
    const items = (r.data && (r.data.items || r.data.data)) || (Array.isArray(r.data) ? r.data : []);
    if (page === 1) {
      shape = r.data && !Array.isArray(r.data) ? Object.keys(r.data).slice(0, 8).join(',') : (Array.isArray(r.data) ? 'array' : typeof r.data);
      if (items[0]) { newest = `${items[0].series || ''}-${items[0].number || ''} ${uuidOf(items[0]).slice(0, 8)} ${items[0].date || items[0].createdAt || ''}`.trim(); shape += ` · item: ${Object.keys(items[0]).slice(0, 12).join(',')}`; }
    }
    scanned += items.length;
    found = items.find((x) => uuidOf(x) === uuid) || null;
    if (items.length < 50) break;
  }
  if (!found) {
    const env = faConfig().env;
    const why = lastErr ? `FiscalAPI 목록을 받지 못했습니다 — ${lastErr}`
      : `FiscalAPI(${env})의 인보이스 ${scanned}건 중 UUID ${uuid} 가 없습니다${newest ? ` (가장 최근: ${newest})` : ''}`;
    const erp = anyDoc ? ` · ERP 기록 #${anyDoc.id}(${anyDoc.env}·${anyDoc.status}·매출 #${anyDoc.sales_invoice_id || '-'}) 있음` : ' · ERP 에도 이 UUID 기록 없음';
    const hint = scanned === 0 && !lastErr ? ` · 응답 형식: ${shape || '없음'}` : ` · ${env === 'test' ? '운영(live)이나 다른 PAC(Contpaqi 등)에서 발행했다면 지금 테스트 키로는 찾을 수 없습니다' : '다른 PAC(Contpaqi 등)에서 발행한 것 같습니다'}`;
    return { error: 'not_in_fiscalapi', note: why + erp + hint, scanned, shape };
  }
  const x = await fa.xml(found.id);
  const b64 = x.ok && x.data && x.data.base64File ? String(x.data.base64File).replace(/^data:[^,]*,/, '') : null;
  if (!b64) return { error: 'no_xml', note: `FiscalAPI 에서 XML 을 받지 못했습니다${x.message ? ' — ' + x.message : ''}` };
  const xml = Buffer.from(b64, 'base64').toString('utf8');
  const c = parseCfdiXml(xml);
  if (!c || c.tfd.uuid !== uuid) return { error: 'bad_xml', note: '받은 XML 의 UUID 가 매출 SAT 번호와 다릅니다' };
  if (c.tipo !== 'I') return { error: 'not_ingreso', note: `이 UUID 는 ${c.tipo} 유형 CFDI 입니다` };
  const custRfc = normRfc(inv.rfc) || 'XAXX010101000';
  const recRfc = normRfc(c.receptor.Rfc);
  if (recRfc !== custRfc) return { error: 'other_customer', note: `CFDI 수신자 RFC(${recRfc})가 이 매출 고객 RFC(${custRfc})와 다릅니다 — SAT 번호를 확인하세요` };
  const mismatch = Math.abs(r2(c.total) - r2(Number(inv.total_mxn))) > EXT_AMOUNT_TOL;
  const env = faConfig().env;
  const doc = (await query(
    `INSERT INTO cfdi_documents (kind, sales_invoice_id, customer_id, env, status, idem_key, fiscalapi_id, uuid, serie, folio,
                                 subtotal_mxn, iva_mxn, total_mxn, payment_method, payment_form, cfdi_use, recipient_rfc, recipient_name,
                                 request_json, total_mismatch, stamped_at, stamped_by, created_by, error_msg, source)
     VALUES ('I',$1,$2,$3,'stamped',$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,'{}'::jsonb,$17,($18::timestamp AT TIME ZONE 'America/Mexico_City'),$19,$19,$20,'fiscalapi')
     ON CONFLICT (idem_key) DO NOTHING RETURNING *`,
    [invoiceId, inv.customer_id, env, `import-${env}-${uuid}`, String(found.id), uuid, c.serie || null, c.folio || null,
      r2(c.subTotal), r2(c.iva), r2(c.total), c.metodoPago || null, c.formaPago || null, c.receptor.UsoCFDI || null, recRfc, c.receptor.Nombre || null,
      mismatch, c.tfd.fecha || null, user ? user.userId : null, 'ERP 밖(FiscalAPI)에서 발행 → UUID 로 가져옴'])).rows[0];
  if (!doc) { const d = (await query(`SELECT id FROM cfdi_documents WHERE idem_key=$1`, [`import-${env}-${uuid}`])).rows[0]; return { ok: true, cfdi_id: Number(d.id), already: true }; }
  await storeFile(doc, 'xml', b64, baseName(doc) + '.xml');
  await buildPdf(doc).catch(() => {});
  await logEvent({ userId: user ? user.userId : null, action: 'create', target: `cfdi:${doc.id}`, detail: { imported_uuid: uuid, sales_invoice_id: invoiceId, total_mismatch: mismatch } });
  return { ok: true, cfdi_id: Number(doc.id), imported: true, total_mismatch: mismatch };
}

export async function kpis() {
  const r = (await query(
    `SELECT SUM(CASE WHEN status='stamped' AND to_char(stamped_at AT TIME ZONE 'America/Mexico_City','YYYY-MM')=to_char(now() AT TIME ZONE 'America/Mexico_City','YYYY-MM') THEN 1 ELSE 0 END)::int AS month_stamped,
            SUM(CASE WHEN status='cancel_requested' THEN 1 ELSE 0 END)::int AS cancel_requested,
            SUM(CASE WHEN status='pending' THEN 1 ELSE 0 END)::int AS pending,
            SUM(CASE WHEN status='error' AND created_at > now() - interval '7 days' THEN 1 ELSE 0 END)::int AS errors_7d
       FROM cfdi_documents WHERE kind<>'N'`)).rows[0];
  return r;
}

// ── 백그라운드: 취소 요청 상태 · 결과 모름(pending) 재확인 ─────────────────
export function startCfdiWorker(app) {
  const tick = async () => {
    if (!faReady()) return;
    try {
      const cr = (await query(`SELECT id FROM cfdi_documents WHERE status='cancel_requested' AND (sat_checked_at IS NULL OR sat_checked_at < now() - interval '3 hours') ORDER BY id LIMIT 30`)).rows;
      for (const x of cr) await refreshStatus(x.id).catch(() => {});
      const pend = (await query(`SELECT * FROM cfdi_documents WHERE status='pending' AND kind<>'N' AND created_at < now() - interval '3 minutes' AND created_at > now() - interval '3 days' ORDER BY id LIMIT 10`)).rows;
      const envNow = faConfig().env;
      // 시험(test) 때 남은 pending 을 운영(live) 키로 다시 보내지 않는다(반대도) — 그 환경 문서만 재확인
      for (const d of pend) { if (d.env !== envNow) continue; await sendAndFinalize(d, { userId: d.created_by }).catch(() => {}); }
    } catch (e) { if (!missingTable(e)) app.log.warn({ err: String(e.message || e) }, 'cfdi worker'); }
  };
  const t1 = setTimeout(tick, 30000); t1.unref?.();
  const t2 = setInterval(tick, 15 * 60 * 1000); t2.unref?.();
}

export { recipientChecks, summarize, isZip };

// ── SAT 에서 내려받은 「발행」 CFDI 를 매출에 연결 (2026-12-09 · 0374) ─────────────────
//   다른 프로그램(Contpaqi 등) 발행분 — source='sat'. 보기·출력·메일만(REP·NC·취소는 그 프로그램에서).
export async function linkSatIssued(xml, invoiceIds, user = null, { cancelled = false } = {}) {
  const c = parseCfdiXml(xml);
  if (!c || !c.tfd.uuid) return { error: 'bad_xml' };
  const uuid = c.tfd.uuid.toUpperCase();
  const ids = [...new Set((Array.isArray(invoiceIds) ? invoiceIds : [invoiceIds]).map(Number).filter((x) => x > 0))];
  if (!ids.length) return { error: 'invoice_required', note: '매출을 고르세요' };
  const invs = [];
  for (const id of ids) {
    const inv = (await query(`SELECT s.id, s.total_mxn, s.customer_id FROM sales_invoices s WHERE s.id=$1 AND s.deleted_at IS NULL`, [id])).rows[0];
    if (!inv) return { error: 'not_found', note: `매출 #${id} 을(를) 찾지 못했습니다` };
    const act = await activeInvoiceDoc(query, id, { liveOnly: true });
    if (act) return { error: 'has_cfdi', note: `매출 #${id} 에는 이미 CFDI(${act.serie || ''}-${act.folio || ''})가 연결돼 있습니다` };
    invs.push(inv);
  }
  const inv = invs[0];                                     // 대표 매출(고객·담당자·PDF 정보)
  const invoiceId = Number(inv.id);
  const sum = r2(invs.reduce((a, x) => a + Number(x.total_mxn), 0));
  const mismatch = Math.abs(r2(c.total) - sum) > EXT_AMOUNT_TOL;
  const qns = [];
  for (const id of ids) { const qq = await quoteOf(query, id); if (qq && qq.quote_no && !qns.includes(qq.quote_no)) qns.push(qq.quote_no); }
  const doc = (await query(
    `INSERT INTO cfdi_documents (kind, sales_invoice_id, customer_id, env, status, idem_key, uuid, serie, folio,
                                 subtotal_mxn, iva_mxn, total_mxn, payment_method, payment_form, cfdi_use, recipient_rfc, recipient_name,
                                 request_json, total_mismatch, stamped_at, stamped_by, created_by, error_msg, source, cancelled_at, quote_no)
     VALUES ('I',$1,$2,'live',$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,'{}'::jsonb,$16,($17::timestamp AT TIME ZONE 'America/Mexico_City'),$18,$18,
             '다른 프로그램 발행 · SAT 에서 가져옴','sat', CASE WHEN $3='cancelled' THEN now() END, $19)
     ON CONFLICT (idem_key) DO NOTHING RETURNING *`,
    [invoiceId, inv.customer_id, cancelled ? 'cancelled' : 'stamped', `sat-${uuid}`, uuid, c.serie || null, c.folio || null,
      r2(c.subTotal), r2(c.iva), r2(c.total), c.metodoPago || null, c.formaPago || null, c.receptor.UsoCFDI || null, normRfc(c.receptor.Rfc), c.receptor.Nombre || null,
      mismatch, c.tfd.fecha || null, user ? user.userId : null, qns.length ? qns.join(', ').slice(0, 200) : null])).rows[0];
  if (!doc) return { ok: true, already: true };
  for (const id of ids) await query(`INSERT INTO cfdi_doc_invoices (cfdi_id, sales_invoice_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`, [doc.id, id]);
  await fillSalesFromSatDoc(Number(doc.id)).catch(() => null);   // 0379 · 매출 SAT 번호·Folio 를 실제 인보이스 값으로
  await storeFile(doc, 'xml', Buffer.from(xml, 'utf8').toString('base64'), baseName(doc) + '.xml');
  await buildPdf(doc).catch(() => {});
  return { ok: true, cfdi_id: Number(doc.id), total_mismatch: mismatch, invoice_ids: ids, quote_no: qns.join(', ') || null, erp_total: sum };
}

// ── 0379 · 실제 인보이스(SAT 에서 가져온 Contpaqi 등) 번호를 매출에 채우기 ─────────────────────
//   SAT 번호 = UUID (대표 매출 한 건만 — sat_no 는 UNIQUE) · No. de Folio = Serie-Folio (묶인 매출 모두)
//   칸이 비었거나 TMP- 이거나 ERP 시험 발행 번호일 때만 채움 — 손으로 넣은 다른 번호는 그대로
const REPLACEABLE_SAT_SQL = (col) => `(${col} IS NULL OR trim(${col})='' OR ${col} LIKE 'TMP-%'
   OR upper(trim(${col})) IN (SELECT upper(uuid) FROM cfdi_documents WHERE source='erp' AND env='test' AND uuid IS NOT NULL))`;
const REPLACEABLE_FOLIO_SQL = (col, idCol) => `(${col} IS NULL OR trim(${col})=''
   OR ${col} IN (SELECT COALESCE(serie,'') || '-' || COALESCE(folio,'') FROM cfdi_documents WHERE source='erp' AND env='test' AND sales_invoice_id=${idCol}))`;
export async function fillSalesFromSatDoc(cfdiId) {
  const d = (await query(`SELECT id, uuid, serie, folio, sales_invoice_id, source FROM cfdi_documents WHERE id=$1`, [cfdiId])).rows[0];
  if (!d || d.source !== 'sat' || !d.uuid) return { filled: [] };
  const uuid = String(d.uuid).toUpperCase();
  const folioNo = d.folio ? (d.serie ? `${d.serie}-${d.folio}` : String(d.folio)) : null;
  const links = (await query(`SELECT sales_invoice_id FROM cfdi_doc_invoices WHERE cfdi_id=$1`, [cfdiId])).rows.map((r) => Number(r.sales_invoice_id));
  const primary = Number(d.sales_invoice_id) || links[0];
  if (primary && !links.includes(primary)) { await query(`INSERT INTO cfdi_doc_invoices (cfdi_id, sales_invoice_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`, [cfdiId, primary]); links.push(primary); }
  const filled = [];
  if (primary) {
    const r = (await query(
      `UPDATE sales_invoices s SET sat_no=$2, sat_entered_at=COALESCE(s.sat_entered_at, now())
        WHERE s.id=$1 AND s.deleted_at IS NULL AND ${REPLACEABLE_SAT_SQL('s.sat_no')}
          AND NOT EXISTS (SELECT 1 FROM sales_invoices o WHERE o.id<>s.id AND upper(trim(o.sat_no))=$2)
        RETURNING s.id`, [primary, uuid])).rows;
    if (r.length) {
      await query(`UPDATE cfdi_doc_invoices SET filled_sat_no=TRUE WHERE cfdi_id=$1 AND sales_invoice_id=$2`, [cfdiId, primary]);
      filled.push({ id: primary, sat_no: uuid });
      try { const { kickOrderStatusByInvoice } = await import('./orderStatusSync.js'); kickOrderStatusByInvoice(primary, { origin: 'sat_entered' }); } catch (_) { /* CRM 연동 없음 */ }
    }
  }
  if (folioNo && links.length) {
    const r = (await query(
      `UPDATE sales_invoices s SET folio_no=$2 WHERE s.id = ANY($1::bigint[]) AND s.deleted_at IS NULL AND ${REPLACEABLE_FOLIO_SQL('s.folio_no', 's.id')} RETURNING s.id`,
      [links, folioNo])).rows.map((x) => Number(x.id));
    if (r.length) await query(`UPDATE cfdi_doc_invoices SET filled_folio_no=TRUE WHERE cfdi_id=$1 AND sales_invoice_id = ANY($2::bigint[])`, [cfdiId, r]);
    for (const id of r) { const f = filled.find((x) => x.id === id); if (f) f.folio_no = folioNo; else filled.push({ id, folio_no: folioNo }); }
  }
  await query(`UPDATE cfdi_doc_invoices SET fill_checked=TRUE WHERE cfdi_id=$1`, [cfdiId]);
  return { filled };
}
// 이미 연결돼 있던 발행분 — 한 번씩 채우기(수집 주기마다 아직 안 본 것만)
export async function fillAllLinkedSat(limit = 2000) {
  const docs = (await query(`SELECT DISTINCT d.id FROM cfdi_documents d JOIN cfdi_doc_invoices x ON x.cfdi_id=d.id
                             WHERE d.source='sat' AND d.kind='I' AND NOT x.fill_checked LIMIT $1`, [limit])).rows;
  let n = 0;
  for (const r of docs) { const x = await fillSalesFromSatDoc(Number(r.id)); n += x.filled.length; }
  return { docs: docs.length, filled: n };
}

// 연결 취소 — SAT 에서 가져온 발행분만(ERP·FiscalAPI 발행분은 SAT 취소로)
export async function unlinkSatIssued(cfdiId) {
  const doc = (await query(`SELECT * FROM cfdi_documents WHERE id=$1`, [cfdiId])).rows[0];
  if (!doc) return { error: 'not_found' };
  if (doc.source !== 'sat') return { error: 'not_sat', note: 'ERP 에서 발행한 CFDI 는 연결 취소할 수 없습니다 — SAT 취소를 쓰세요' };
  const ids = (await query(`SELECT sales_invoice_id FROM cfdi_doc_invoices WHERE cfdi_id=$1`, [cfdiId])).rows.map((r) => Number(r.sales_invoice_id));
  if (doc.sales_invoice_id && !ids.includes(Number(doc.sales_invoice_id))) ids.push(Number(doc.sales_invoice_id));
  // 0379 · 연결할 때 자동으로 채운 SAT 번호·Folio 는 다시 비움(그 사이 손으로 바꿨으면 그대로)
  const fills = (await query(`SELECT sales_invoice_id, filled_sat_no, filled_folio_no FROM cfdi_doc_invoices WHERE cfdi_id=$1`, [cfdiId])).rows;
  const folioNo = doc.folio ? (doc.serie ? `${doc.serie}-${doc.folio}` : String(doc.folio)) : null;
  for (const f of fills) {
    if (f.filled_sat_no) await query(`UPDATE sales_invoices SET sat_no=NULL, sat_entered_at=NULL WHERE id=$1 AND upper(trim(sat_no))=$2`, [f.sales_invoice_id, String(doc.uuid || '').toUpperCase()]);
    if (f.filled_folio_no && folioNo) await query(`UPDATE sales_invoices SET folio_no=NULL WHERE id=$1 AND folio_no=$2`, [f.sales_invoice_id, folioNo]);
  }
  const base = baseName(doc);
  if (doc.sales_invoice_id) await query(`DELETE FROM sales_invoice_files WHERE invoice_id=$1 AND file_name IN ($2,$3)`, [doc.sales_invoice_id, base + '.xml', base + '.pdf']);
  await query(`DELETE FROM cfdi_documents WHERE id=$1`, [cfdiId]);   // cfdi_files · cfdi_doc_invoices 함께 삭제
  return { ok: true, uuid: String(doc.uuid || '').toUpperCase(), invoice_ids: ids };
}
