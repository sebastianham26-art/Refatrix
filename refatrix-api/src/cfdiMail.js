// =====================================================================
// Refatrix ERP · cfdiMail.js — CFDI XML·PDF 를 ERP 가 직접 메일로 보낸다 (2026-12-09 · 0372)
//
//   Sebastian 2026-12-09: 「ERP 에서 별도 입력하는 이메일 주소로 메일 발송 · 이메일 주소는 설정에서 입력」
//     · 보내는 주소·이름·참조(CC)·숨은참조(BCC)·회신 주소 → CFDI 발행 › 설정 (cfdi_settings.mail_*)
//     · 메일 서버 접속(SMTP 호스트·포트·계정·비밀번호) → 관리 › 외부 서비스 키 「smtp」 (암호화 보관)
//     · 받는 사람 = 고객 세무정보의 CFDI 메일(발행·재발송 때 바꿔 입력 가능)
//   FiscalAPI 의 send(자기 PDF)는 더 쓰지 않는다.
// =====================================================================
import nodemailer from 'nodemailer';

let transportImpl = null;          // 테스트용 주입
export function _setTransport(t) { transportImpl = t; }

export function smtpConfig() {
  const port = Number(process.env.SMTP_PORT || 465);
  const sec = String(process.env.SMTP_SECURE || '').trim().toLowerCase();
  return {
    host: String(process.env.SMTP_HOST || '').trim(),
    port,
    secure: sec ? ['1', 'true', 'ssl', 'yes'].includes(sec) : port === 465,
    user: String(process.env.SMTP_USER || '').trim(),
    pass: String(process.env.SMTP_PASS || ''),
  };
}
export function mailReady() { const c = smtpConfig(); return !!(transportImpl || (c.host && c.user && c.pass)); }

function transport() {
  if (transportImpl) return transportImpl;
  const c = smtpConfig();
  return nodemailer.createTransport({ host: c.host, port: c.port, secure: c.secure, auth: { user: c.user, pass: c.pass },
    connectionTimeout: 20000, greetingTimeout: 20000, socketTimeout: 45000 });
}

// "a@x.com; b@y.com , c@z.mx" → 배열 · 틀린 주소는 bad 로
const EMAIL = /^[^@\s,;<>]+@[^@\s,;<>]+\.[^@\s,;<>]+$/;
export function splitEmails(s) {
  const list = String(s || '').split(/[,;\s]+/).map((x) => x.trim()).filter(Boolean);
  const ok = [], bad = [];
  for (const e of list) (EMAIL.test(e) ? ok : bad).push(e.toLowerCase());
  return { ok: [...new Set(ok)], bad };
}

export async function verifySmtp() {
  if (!mailReady()) return { ok: false, note: 'SMTP 호스트·계정·비밀번호가 필요합니다' };
  try { await transport().verify(); return { ok: true, note: '메일 서버에 접속했습니다' }; }
  catch (e) { return { ok: false, note: explainSmtp(e) }; }
}

export function explainSmtp(e) {
  const m = String((e && (e.response || e.message)) || e || '');
  if (/EAUTH|535|auth/i.test(m)) return `메일 계정 로그인 실패 — 계정·비밀번호(앱 비밀번호) 확인 (${m.slice(0, 160)})`;
  if (/ENOTFOUND|EAI_AGAIN/i.test(m)) return `메일 서버 주소를 찾지 못했습니다 — SMTP 호스트 확인 (${m.slice(0, 120)})`;
  if (/ETIMEDOUT|ECONNREFUSED|ECONNECTION|timeout/i.test(m)) return `메일 서버에 연결하지 못했습니다 — 포트(465/587)·보안 설정 확인 (${m.slice(0, 120)})`;
  if (/550|553|554|sender|from/i.test(m)) return `메일 서버가 보내는 주소를 거부했습니다 — 보내는 주소가 SMTP 계정에서 허용된 주소인지 확인 (${m.slice(0, 160)})`;
  return m.slice(0, 300) || '메일 발송 실패';
}

const DOC_ES = { I: 'Factura', E: 'Nota de crédito', P: 'Complemento de pago' };
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const money = (v) => '$' + Number(v || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

// 메일 본문(스페인어) — 법적 효력은 첨부 XML. 본문은 안내용.
export function composeMail({ doc, settings = {}, seller = null, customerName = '', dueDate = null }) {
  const ref = `${doc.serie || ''}-${doc.folio || ''}`;
  const kind = DOC_ES[doc.kind] || 'CFDI';
  const company = settings.issuer_display_name || 'REFATRIX';
  const subject = `${kind} ${ref} · ${company}${doc.env === 'test' ? ' [PRUEBA]' : ''}`;
  const rows = [
    ['Serie-Folio', ref], ['Folio fiscal (UUID)', doc.uuid],
    doc.total_mxn != null ? ['Total', `${money(doc.total_mxn)} MXN`] : null,
    doc.kind === 'I' && doc.payment_method === 'PPD' && dueDate ? ['Fecha de vencimiento', dueDate] : null,
  ].filter(Boolean);
  const bank = doc.kind === 'I' && settings.bank_name
    ? `<p style="margin:14px 0 4px"><b>Datos bancarios</b><br>Banco: ${esc(settings.bank_name)}${settings.bank_account ? '<br>Cuenta: ' + esc(settings.bank_account) : ''}${settings.bank_clabe ? '<br>CLABE: ' + esc(settings.bank_clabe) : ''}${settings.bank_beneficiary ? '<br>Beneficiario: ' + esc(settings.bank_beneficiary) : ''}<br>Referencia: <b>${esc(ref)}</b></p>` : '';
  const contact = [seller && seller.name ? `Su vendedor: ${esc(seller.name)}${seller.phone ? ' · Tel. ' + esc(seller.phone) : ''}` : null,
    settings.inquiry_whatsapp ? `WhatsApp facturación: ${esc(settings.inquiry_whatsapp)}` : null,
    settings.inquiry_email ? `Correo: ${esc(settings.inquiry_email)}` : null].filter(Boolean).join('<br>');
  const intro = doc.kind === 'P' ? 'le enviamos el Complemento de Recepción de Pagos (REP) correspondiente a su pago.'
    : doc.kind === 'E' ? 'le enviamos la nota de crédito (CFDI de Egreso) correspondiente.'
    : 'le enviamos su factura electrónica (CFDI 4.0).';
  const html = `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;color:#222;max-width:620px">
${doc.env === 'test' ? '<p style="background:#fde8e8;color:#a00;padding:6px 10px"><b>PRUEBA — este documento no tiene validez fiscal.</b></p>' : ''}
<p>Estimado cliente${customerName ? ' <b>' + esc(customerName) + '</b>' : ''}:</p>
<p>Por medio del presente ${intro} Adjuntamos el archivo XML y su representación impresa en PDF.</p>
<table style="border-collapse:collapse;font-size:13px">${rows.map(([k, v]) => `<tr><td style="padding:3px 12px 3px 0;color:#666">${esc(k)}</td><td style="padding:3px 0"><b>${esc(v)}</b></td></tr>`).join('')}</table>
${bank}
${contact ? `<p style="margin-top:14px">Para cualquier duda sobre este documento:<br>${contact}</p>` : ''}
<p style="margin-top:18px">Atentamente,<br><b>${esc(company)}</b></p>
<p style="font-size:11px;color:#888">Puede verificar este CFDI en https://verificacfdi.facturaelectronica.sat.gob.mx</p></div>`;
  const textBody = html.replace(/<\/td><td[^>]*>/g, ': ').replace(/<br>/g, '\n').replace(/<\/(p|tr)>/g, '\n').replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/\n{3,}/g, '\n\n').trim();
  return { subject, html, text: textBody };
}

// attachments: [{ filename, content(Buffer), contentType }]
export async function sendMail({ settings = {}, to, subject, html, text, attachments }) {
  if (!mailReady()) return { ok: false, notConfigured: true, note: '메일 서버(SMTP)가 설정돼 있지 않습니다 — 관리 › 외부 서비스 키 「메일 발송(SMTP)」' };
  const c = smtpConfig();
  const fromAddr = String(settings.mail_from || c.user || '').trim();
  if (!EMAIL.test(fromAddr)) return { ok: false, note: '보내는 주소가 없습니다 — CFDI 발행 › 설정 › 메일 발송' };
  const t = splitEmails(to);
  if (t.bad.length) return { ok: false, note: `메일 주소 형식이 틀렸습니다: ${t.bad.join(', ')}` };
  if (!t.ok.length) return { ok: false, note: '받는 메일 주소가 없습니다' };
  const cc = splitEmails(settings.mail_cc).ok, bcc = splitEmails(settings.mail_bcc).ok;
  const replyTo = splitEmails(settings.mail_reply_to).ok[0] || undefined;
  try {
    const info = await transport().sendMail({
      from: { name: settings.mail_from_name || 'Refatrix Facturación', address: fromAddr },
      to: t.ok, cc: cc.length ? cc : undefined, bcc: bcc.length ? bcc : undefined, replyTo,
      subject, html, text, attachments,
    });
    return { ok: true, to: t.ok, cc, messageId: info && info.messageId };
  } catch (e) {
    return { ok: false, note: explainSmtp(e) };
  }
}
