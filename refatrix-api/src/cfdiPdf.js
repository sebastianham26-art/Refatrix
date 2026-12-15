// =====================================================================
// Refatrix ERP · cfdiPdf.js — CFDI 인쇄본(PDF)을 ERP 가 직접 만든다 (2026-12-09 · 0372)
//
//   Sebastian 2026-12-09 결정(B 방법): FiscalAPI 기본 PDF 대신 지금 쓰는 Factura 58 양식 그대로 +
//     · Serie-Folio(R-58) · 발행일시 · Hoja x de N
//     · 결제조건·만기일 · Moneda/Exportación
//     · ERP 고객코드 · 단위(H87)
//     · 입금 참조번호(R-58) · PPD 는 REP 안내 문구
//     · 영업사원 이름 + 인보이스 문의 연락처 QR
//     · OC = 매출의 원 견적번호 + 고객 발주번호
//
//   법적 내용(금액·수량·UUID·sellos)은 모두 **타임브라도된 XML** 에서 읽는다 — ERP 값으로 덮어쓰지 않는다.
//   ERP 에서는 표시용 보조정보(CTR 코드의 보조코드·EAN·품명·고객코드·주소·영업사원·견적번호)만 가져온다.
// =====================================================================
import PDFDocument from 'pdfkit';
import QRCode from 'qrcode';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PAYMENT_FORMS, TAX_REGIMES, CFDI_USES } from './cfdi.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
let LOGO = null;
function logo() {
  if (LOGO === null) { try { LOGO = fs.readFileSync(path.join(HERE, 'assets', 'refatrix-invoice-logo.png')); } catch (_) { LOGO = false; } }
  return LOGO || null;
}

// ── XML 읽기(의존성 없이 — FiscalAPI 가 주는 CFDI 4.0 는 형식이 일정) ─────────────
const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
export function xmlDecode(s) {
  return String(s == null ? '' : s).replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (m, e) => {
    if (e[0] === '#') { const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); return Number.isFinite(n) ? String.fromCodePoint(n) : m; }
    return ENT[e.toLowerCase()] || m;
  });
}
function attrs(s) {
  const o = {}; const re = /([\w:.-]+)\s*=\s*"([^"]*)"/g; let m;
  while ((m = re.exec(s || ''))) o[m[1]] = xmlDecode(m[2]);
  return o;
}
function first(xml, tag) { const m = new RegExp(`<${tag}\\b([^>]*?)\\/?>`).exec(xml); return m ? attrs(m[1]) : null; }
function all(xml, tag) { const out = []; const re = new RegExp(`<${tag}\\b([^>]*?)\\/?>`, 'g'); let m; while ((m = re.exec(xml))) out.push(attrs(m[1])); return out; }
function block(xml, tag) { const m = new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)<\\/${tag}>`).exec(xml); return m ? m[1] : ''; }

export function parseCfdiXml(xmlIn) {
  const xml = String(xmlIn || '').replace(/^﻿/, '');
  const c = first(xml, 'cfdi:Comprobante');
  if (!c) return null;
  const conceptos = [];
  const reC = /<cfdi:Concepto\b([^>]*?)(\/>|>([\s\S]*?)<\/cfdi:Concepto>)/g; let m;
  while ((m = reC.exec(xml))) {
    const a = attrs(m[1]); const body = m[3] || '';
    const tras = all(body, 'cfdi:Traslado');
    conceptos.push({
      clave: a.ClaveProdServ || '', noId: a.NoIdentificacion || '', cantidad: Number(a.Cantidad || 0), unidad: a.ClaveUnidad || '', unidadTxt: a.Unidad || '',
      descripcion: a.Descripcion || '', valorUnitario: Number(a.ValorUnitario || 0), importe: Number(a.Importe || 0), descuento: Number(a.Descuento || 0),
      objetoImp: a.ObjetoImp || '',
      traslados: tras.map((t) => ({ impuesto: t.Impuesto, tipo: t.TipoFactor, tasa: Number(t.TasaOCuota || 0), base: Number(t.Base || 0), importe: Number(t.Importe || 0) })),
    });
  }
  const relBlocks = []; const reR = /<cfdi:CfdiRelacionados\b([^>]*)>([\s\S]*?)<\/cfdi:CfdiRelacionados>/g;
  while ((m = reR.exec(xml))) relBlocks.push({ tipo: attrs(m[1]).TipoRelacion || '', uuids: all(m[2], 'cfdi:CfdiRelacionado').map((x) => x.UUID) });
  // 문서 전체 IVA(Comprobante 바로 아래 Impuestos) — Concepto 안 Impuestos 와 구분: 마지막 TotalImpuestosTrasladados
  const impAll = all(xml, 'cfdi:Impuestos').filter((x) => x.TotalImpuestosTrasladados != null);
  const pagos = [];
  const reP = /<pago20:Pago\b([^>]*)>([\s\S]*?)<\/pago20:Pago>/g;
  while ((m = reP.exec(xml))) {
    const a = attrs(m[1]);
    pagos.push({
      fecha: a.FechaPago || '', forma: a.FormaDePagoP || '', moneda: a.MonedaP || '', monto: Number(a.Monto || 0), numOperacion: a.NumOperacion || '',
      tipoCambio: a.TipoCambioP || '', rfcOrd: a.RfcEmisorCtaOrd || '', ctaOrd: a.CtaOrdenante || '', bancoExt: a.NomBancoOrdExt || '',
      rfcBen: a.RfcEmisorCtaBen || '', ctaBen: a.CtaBeneficiario || '', tipoCadPago: a.TipoCadPago || '', cadPago: a.CadPago || '', selloPago: a.SelloPago || '',
      docs: all(m[2], 'pago20:DoctoRelacionado').map((d) => ({
        uuid: d.IdDocumento || '', serie: d.Serie || '', folio: d.Folio || '', parcialidad: d.NumParcialidad || '', moneda: d.MonedaDR || '', equivalencia: d.EquivalenciaDR || '',
        saldoAnt: Number(d.ImpSaldoAnt || 0), pagado: Number(d.ImpPagado || 0), insoluto: Number(d.ImpSaldoInsoluto || 0),
      })),
    });
  }
  const tfd = first(xml, 'tfd:TimbreFiscalDigital') || {};
  return {
    version: c.Version || '4.0', serie: c.Serie || '', folio: c.Folio || '', fecha: c.Fecha || '', sello: c.Sello || '', noCertificado: c.NoCertificado || '',
    formaPago: c.FormaPago || '', metodoPago: c.MetodoPago || '', condiciones: c.CondicionesDePago || '', moneda: c.Moneda || '', tipoCambio: c.TipoCambio || '',
    subTotal: Number(c.SubTotal || 0), descuento: Number(c.Descuento || 0), total: Number(c.Total || 0), tipo: c.TipoDeComprobante || '',
    exportacion: c.Exportacion || '', lugar: c.LugarExpedicion || '',
    emisor: first(xml, 'cfdi:Emisor') || {}, receptor: first(xml, 'cfdi:Receptor') || {},
    conceptos, relacionados: relBlocks,
    retenidos: (() => { const x = all(xml, 'cfdi:Impuestos').filter((i) => i.TotalImpuestosRetenidos != null); return x.length ? Number(x[x.length - 1].TotalImpuestosRetenidos || 0) : 0; })(),
    iva: impAll.length ? Number(impAll[impAll.length - 1].TotalImpuestosTrasladados || 0) : conceptos.reduce((s, x) => s + x.traslados.reduce((a, t) => a + t.importe, 0), 0),
    pagos, pagoTotales: first(xml, 'pago20:Totales') || null,
    tfd: { uuid: (tfd.UUID || '').toUpperCase(), fecha: tfd.FechaTimbrado || '', rfcProv: tfd.RfcProvCertif || '', selloCFD: tfd.SelloCFD || '', noCertSat: tfd.NoCertificadoSAT || '', selloSAT: tfd.SelloSAT || '', version: tfd.Version || '1.1' },
  };
}

// ── 발행 전 「Prefactura」: SAT 로 보낼 요청 본문(buildIngreso)을 그대로 인쇄용 객체로 ─────
//   금액은 발행 전 점검과 같은 계산(totals) — 타임브라도 후 XML 과 같아야 하며, 다르면 점검이 막는다.
export function cfdiFromPayload(payload, { settings = {}, totals = null } = {}) {
  const r2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
  const conceptos = (payload.items || []).map((i) => {
    const importe = r2(Number(i.quantity) * Number(i.unitPrice));
    const tax = (i.itemTaxes || [])[0];
    const tasa = tax ? Number(tax.taxRate) : 0;
    return {
      clave: i.itemCode || '', noId: i.itemSku || '', cantidad: Number(i.quantity), unidad: i.unitOfMeasurementCode || '', unidadTxt: '',
      descripcion: i.description || '', valorUnitario: Number(i.unitPrice), importe, descuento: 0, objetoImp: i.taxObjectCode || '02',
      traslados: tax ? [{ impuesto: tax.taxCode || '002', tipo: tax.taxTypeCode || 'Tasa', tasa, base: importe, importe: r2(importe * tasa) }] : [],
    };
  });
  const sub = totals ? Number(totals.subtotal) : r2(conceptos.reduce((a, c) => a + c.importe, 0));
  const iva = totals ? Number(totals.iva) : r2(conceptos.reduce((a, c) => a + c.traslados.reduce((x, t) => x + t.importe, 0), 0));
  const rc = payload.recipient || {};
  return {
    version: payload.versionCode || '4.0', serie: payload.series || '', folio: payload.number || '', fecha: payload.date || '', sello: '', noCertificado: '',
    formaPago: payload.paymentFormCode || '', metodoPago: payload.paymentMethodCode || '', condiciones: payload.paymentConditions || '', moneda: payload.currencyCode || 'MXN', tipoCambio: '',
    subTotal: sub, descuento: 0, total: totals ? Number(totals.total) : r2(sub + iva), tipo: payload.typeCode || 'I', exportacion: payload.exportCode || '01', lugar: payload.expeditionZipCode || '',
    emisor: { Rfc: settings.issuer_rfc || '', Nombre: settings.issuer_name || '', RegimenFiscal: settings.issuer_regime || '' },
    receptor: { Rfc: rc.tin || '', Nombre: rc.legalName || '', DomicilioFiscalReceptor: rc.zipCode || '', RegimenFiscalReceptor: rc.taxRegimeCode || '', UsoCFDI: rc.cfdiUseCode || '' },
    conceptos, relacionados: (payload.relatedInvoices || []).map((r) => ({ tipo: r.relationshipTypeCode, uuids: [r.uuid] })),
    iva, pagos: [], pagoTotales: null,
    tfd: { uuid: '', fecha: '', rfcProv: '', selloCFD: '', noCertSat: '', selloSAT: '', version: '1.1' },
  };
}

// 원본 문자열의 TFD 체인(Anexo 20 — 1.1)
export function tfdCadena(t) {
  return `||${t.version || '1.1'}|${t.uuid}|${t.fecha}|${t.rfcProv}|${t.selloCFD}|${t.noCertSat}||`;
}

// SAT 검증 QR (verificacfdi) — fe = 원 Sello 의 마지막 8자
export function satQrUrl(c) {
  const tt = Number(c.total || 0).toFixed(6).replace(/0+$/, '').replace(/\.$/, '.0');
  return `https://verificacfdi.facturaelectronica.sat.gob.mx/default.aspx?id=${c.tfd.uuid}&re=${encodeURIComponent(c.emisor.Rfc || '')}&rr=${encodeURIComponent(c.receptor.Rfc || '')}&tt=${tt}&fe=${String(c.sello || '').slice(-8)}`;
}

// 문의 연락처 QR — WhatsApp 번호가 있으면 wa.me(문의 문구 포함), 없으면 mailto
export function contactQrUrl({ whatsapp, email, ref }) {
  const digits = String(whatsapp || '').replace(/\D/g, '');
  const msg = `Hola, tengo una consulta sobre la factura ${ref || ''}`.trim();
  if (digits.length >= 10) return `https://wa.me/${digits.length === 10 ? '52' + digits : digits}?text=${encodeURIComponent(msg)}`;
  const em = String(email || '').trim();
  if (/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(em)) return `mailto:${em}?subject=${encodeURIComponent('Consulta factura ' + (ref || ''))}`;
  return null;
}

// ── 금액 → 스페인어 글자 ──────────────────────────────────────────────
const U = ['', 'UN', 'DOS', 'TRES', 'CUATRO', 'CINCO', 'SEIS', 'SIETE', 'OCHO', 'NUEVE', 'DIEZ', 'ONCE', 'DOCE', 'TRECE', 'CATORCE', 'QUINCE',
  'DIECISÉIS', 'DIECISIETE', 'DIECIOCHO', 'DIECINUEVE', 'VEINTE', 'VEINTIÚN', 'VEINTIDÓS', 'VEINTITRÉS', 'VEINTICUATRO', 'VEINTICINCO',
  'VEINTISÉIS', 'VEINTISIETE', 'VEINTIOCHO', 'VEINTINUEVE'];
const T = ['', '', '', 'TREINTA', 'CUARENTA', 'CINCUENTA', 'SESENTA', 'SETENTA', 'OCHENTA', 'NOVENTA'];
const C = ['', 'CIENTO', 'DOSCIENTOS', 'TRESCIENTOS', 'CUATROCIENTOS', 'QUINIENTOS', 'SEISCIENTOS', 'SETECIENTOS', 'OCHOCIENTOS', 'NOVECIENTOS'];
function under1000(n) {
  if (n === 0) return '';
  if (n === 100) return 'CIEN';
  const c = Math.floor(n / 100), r = n % 100;
  let s = C[c];
  if (r) {
    let t;
    if (r < 30) t = U[r];
    else { t = T[Math.floor(r / 10)]; if (r % 10) t += ' Y ' + U[r % 10]; }
    s = s ? s + ' ' + t : t;
  }
  return s;
}
export function intEnLetras(n) {
  n = Math.floor(Math.abs(Number(n) || 0));
  if (n === 0) return 'CERO';
  const parts = [];
  const mill = Math.floor(n / 1e6), miles = Math.floor((n % 1e6) / 1000), rest = n % 1000;
  if (mill) parts.push(mill === 1 ? 'UN MILLÓN' : `${intEnLetras(mill)} MILLONES`);
  if (miles) parts.push(miles === 1 ? 'MIL' : `${under1000(miles)} MIL`);
  if (rest) parts.push(under1000(rest));
  return parts.join(' ');
}
export function totalConLetra(total, moneda = 'MXN') {
  const cents = Math.round(Math.abs(Number(total) || 0) * 100);
  const ent = Math.floor(cents / 100), cc = String(cents % 100).padStart(2, '0');
  let w = intEnLetras(ent);
  const exactMillions = ent >= 1e6 && ent % 1e6 === 0;
  if (moneda === 'USD') return `${w}${exactMillions ? ' DE' : ''} ${ent === 1 ? 'DÓLAR' : 'DÓLARES'} ${cc}/100 USD`;
  return `${w}${exactMillions ? ' DE' : ''} ${ent === 1 ? 'PESO' : 'PESOS'} ${cc}/100 M.N.`;
}

export const money = (v) => '$' + Number(v || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const money6 = (v) => { const n = Number(v || 0); const s = n.toFixed(6).replace(/0{1,4}$/, ''); const [a, b] = s.split('.'); return '$' + Number(a).toLocaleString('en-US') + '.' + (b || '00').padEnd(2, '0'); };
const NAVY = '#1b2a78';
// 은행 RFC → 이름 (REP PDF 표시용)
const BANK_NAMES = { BNM840515VB1: 'Banamex', BBA830831LJ2: 'BBVA', BSM970519DU8: 'Santander', HMI950125KG8: 'HSBC', BII931004P61: 'Inbursa',
  SIN9412025I4: 'Scotiabank', BRM940216EQ6: 'Banregio', BMN930209927: 'Banorte', BAI0205236Y8: 'Banco Azteca' };
const MES = ['Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun', 'Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic'];
function fechaCorta(iso) { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || '')); return m ? `${m[3]}/${MES[Number(m[2]) - 1]}/${m[1]}` : String(iso || ''); }
const TIPO = { I: 'I - Ingreso', E: 'E - Egreso', P: 'P - Pago', T: 'T - Traslado', N: 'N - Nómina' };
const METODO = { PUE: 'PUE - Pago en una sola exhibición', PPD: 'PPD - Pago en parcialidades o diferido' };
const REL = { '01': 'Nota de crédito de los documentos relacionados', '02': 'Nota de débito de los documentos relacionados', '03': 'Devolución de mercancía sobre facturas o traslados previos', '04': 'Sustitución de los CFDI previos', '07': 'CFDI por aplicación de anticipo' };
const UNITS = { H87: 'Pieza', ACT: 'Actividad', E48: 'Unidad de servicio', KGM: 'Kilogramo', SET: 'Conjunto', XBX: 'Caja', PR: 'Par' };
const CANCEL_REASONS = { '01': 'Comprobante emitido con errores con relación', '02': 'Comprobante emitido con errores sin relación', '03': 'No se llevó a cabo la operación', '04': 'Operación nominativa relacionada en una factura global' };
const EXPORT = { '01': 'No aplica', '02': 'Definitiva', '03': 'Temporal' };
const withName = (map, code) => (code ? `${code}${map[code] ? ' - ' + map[code] : ''}` : '—');

// ── PDF ─────────────────────────────────────────────────────────────────
//   cfdi: parseCfdiXml 결과 · erp: 표시용 보조정보 · settings: cfdi_settings 행
//   erp = { env, kind, customerCode, address, seller:{name,phone}, quoteNo, customerPo, creditDays, dueDate,
//           items: { [code]: { scode, ean, name } }, cancel:{reason, replacementUuid}|null }
export async function buildCfdiPdf({ cfdi, erp = {}, settings = {} }) {
  const draft = !!erp.draft;
  const generic = !!erp.generic;   // 받은 CFDI(공급업체 발행) — Refatrix 로고·은행·문의 상자·OC 없이
  if (!cfdi || !cfdi.tfd || (!draft && !cfdi.tfd.uuid)) throw new Error('타임브라도된 XML 이 아닙니다');
  const doc = new PDFDocument({ size: 'LETTER', margins: { top: 30, left: 36, right: 36, bottom: 20 }, bufferPages: true, autoFirstPage: true,
    info: { Title: `${draft ? 'Prefactura' : 'CFDI'} ${cfdi.serie}-${cfdi.folio}`, Author: 'Refatrix ERP', Subject: cfdi.tfd.uuid || 'Prefactura (sin timbrar)' } });
  const chunks = []; doc.on('data', (b) => chunks.push(b));
  const done = new Promise((res, rej) => { doc.on('end', () => res(Buffer.concat(chunks))); doc.on('error', rej); });

  const L = 36, R = 576, W = R - L, BOTTOM = 792 - 46;
  const ref = `${cfdi.serie ? cfdi.serie + '-' : ''}${cfdi.folio}`;
  const isTest = erp.env === 'test';
  const F = 'Helvetica', FB = 'Helvetica-Bold', FM = 'Courier';
  const text = (s, x, y, o = {}) => doc.font(o.bold ? FB : (o.mono ? FM : F)).fontSize(o.size || 8.5).fillColor(o.color || '#111').text(String(s == null ? '' : s), x, y, { width: o.width, align: o.align || 'left', lineGap: o.lineGap || 0.6, lineBreak: o.lineBreak !== false, characterSpacing: 0 });
  const kv = (label, value, x, y, width, size = 8.5) => {
    doc.font(FB).fontSize(size).fillColor('#111').text(label + ' ', x, y, { width, continued: true, lineGap: 0.6 });
    doc.font(F).text(String(value == null || value === '' ? '—' : value), { lineGap: 0.6 });
    return doc.y;
  };
  const ensure = (h) => { if (doc.y + h > BOTTOM) { doc.addPage(); doc.y = 34; return true; } return false; };

  // 1) 머리 — 로고 + 증명 정보
  const lg = generic ? null : logo();
  if (generic) text(cfdi.emisor.Nombre || cfdi.emisor.Rfc || '', L, 34, { bold: true, size: 14, width: 190 });
  else if (lg) doc.image(lg, L, 30, { width: 165 });
  else text('REFATRIX', L, 40, { bold: true, size: 22 });
  const metaRows = draft ? [
    ['Tipo de Comprobante:', TIPO[cfdi.tipo] || cfdi.tipo],
    ['Documento:', 'PREFACTURA — sin timbrar'],
    ['Folio Fiscal:', 'Se asigna al timbrar ante el SAT'],
    ['Fecha de elaboración:', cfdi.fecha],
  ] : [
    ['Tipo de Comprobante:', TIPO[cfdi.tipo] || cfdi.tipo],
    ['Serie del Certificado del emisor:', cfdi.noCertificado],
    ['Folio Fiscal:', cfdi.tfd.uuid],
    ['No. de serie del Certificado del SAT:', cfdi.tfd.noCertSat],
    ['Fecha de emisión:', cfdi.fecha],
    ['Fecha y hora de certificación:', cfdi.tfd.fecha],
  ];
  let my = 30;
  for (const [k, v] of metaRows) {
    text(k, 214, my, { bold: true, width: 164, align: 'right', size: 8.2 });
    text(v, 382, my, { width: 194, size: 8.2 });
    my = Math.max(my + 11, doc.y + 1.5);
  }
  text('Lugar de expedición (C.P.):', 214, my + 1, { bold: true, width: 164, align: 'right', size: 10 });
  text(cfdi.lugar, 382, my + 1, { width: 194, size: 10 });
  my += 16;

  // 2) Emisor | Serie-Folio · OC · 결제 정보
  let y = Math.max(my, 30 + 52) + 8;
  const isP = cfdi.tipo === 'P';
  // 2026-12-15 · REP 는 Contpaqi 「Recibo electrónico de pago」 양식: 제목 띠 · Emisor(Beneficiario) / Receptor(Ordenante del Pago)
  if (isP) { doc.rect(L, y, W, 20).fill(NAVY); text('RECIBO ELECTRÓNICO DE PAGO', L, y + 5, { bold: true, size: 12, width: W, align: 'center', color: '#fff' }); y += 28; }
  const em = cfdi.emisor;
  text(isP ? 'Emisor (Beneficiario)' : 'Emisor', L, y, { bold: true, size: 10 }); let ly = doc.y + 1;
  text(settings.issuer_display_name || em.Nombre || 'REFATRIX', L, ly, { bold: true, width: 270 }); ly = doc.y + 0.5;
  ly = kv('RFC:', em.Rfc, L, ly, 270);
  ly = kv('Régimen Fiscal:', withName(TAX_REGIMES, em.RegimenFiscal), L, ly, 270);
  if (settings.issuer_address) { text('Domicilio:', L, ly, { bold: true }); text(settings.issuer_address, L, doc.y, { width: 270 }); ly = doc.y; }

  const rx = 320, rw = R - rx;
  if (draft) { text('PREFACTURA', rx, y, { bold: true, size: 12.5, width: rw, align: 'center', color: '#b00020' }); y = doc.y; }
  text(`Serie-Folio: ${ref}${draft ? ' (provisional)' : ''}`, rx, y, { bold: true, size: draft ? 10.5 : 12.5, width: rw, align: 'center' });
  let ry = doc.y + 1;
  const ocParts = [erp.quoteNo ? `Cotización ${erp.quoteNo}` : null, erp.customerPo ? `OC cliente ${erp.customerPo}` : null].filter(Boolean);
  if (cfdi.tipo !== 'P' && !generic) { text(`OC: ${ocParts.length ? ocParts.join(' · ') : '—'}`, rx, ry, { size: 9, width: rw, align: 'center' }); ry = doc.y; }
  ry += 6;
  const rightLine = (label, value) => {
    const v = String(value == null || value === '' ? '—' : value);
    doc.fontSize(8.5); const wl = doc.font(FB).widthOfString(label + ' '), wv = doc.font(F).widthOfString(v);
    if (wl + wv <= rw) {
      text(label, R - wl - wv, ry, { bold: true, lineBreak: false });
      text(v, R - wv, ry, { lineBreak: false });
      ry += 11;
    } else {
      text(label, rx, ry, { bold: true, width: rw, align: 'right' });
      text(v, rx, doc.y, { width: rw, align: 'right' });
      ry = doc.y + 1;
    }
  };
  if (cfdi.tipo !== 'P') {
    rightLine('Método de Pago:', METODO[cfdi.metodoPago] || cfdi.metodoPago);
    rightLine('Forma de Pago:', withName(PAYMENT_FORMS, cfdi.formaPago));
  }
  rightLine('Uso CFDI:', withName(CFDI_USES, cfdi.receptor.UsoCFDI));
  rightLine('Moneda:', `${cfdi.moneda}${cfdi.tipoCambio && cfdi.moneda !== 'MXN' ? ' · TC ' + cfdi.tipoCambio : ''} · Exportación: ${withName(EXPORT, cfdi.exportacion)}`);
  if (cfdi.tipo === 'I') {
    const cond = cfdi.condiciones || (cfdi.metodoPago === 'PPD' && erp.creditDays ? `Crédito ${erp.creditDays} días` : (cfdi.metodoPago === 'PUE' ? 'Contado' : ''));
    rightLine('Condiciones de pago:', `${cond || '—'}${erp.dueDate && cfdi.metodoPago === 'PPD' ? ' · Vence: ' + erp.dueDate : ''}`);
  }

  // 3) Receptor (왼쪽) | 영업사원 · 문의 QR (오른쪽 상자)
  y = Math.max(ly, ry) + 10;
  const rc = cfdi.receptor;
  text(isP ? 'Receptor (Ordenante del Pago)' : 'Receptor', L, y, { bold: true, size: 10 }); let ry2 = doc.y + 1;
  ry2 = kv('Cliente:', `${rc.Nombre || ''}${erp.customerCode ? '  (' + erp.customerCode + ')' : ''}`, L, ry2, 330);
  ry2 = kv('RFC:', rc.Rfc, L, ry2, 330);
  ry2 = kv('Domicilio Fiscal:', rc.DomicilioFiscalReceptor, L, ry2, 330);
  ry2 = kv('Régimen Fiscal:', withName(TAX_REGIMES, rc.RegimenFiscalReceptor), L, ry2, 330);
  if (erp.address) ry2 = kv('Domicilio:', erp.address, L, ry2, 330);

  const bx = 384, bw = R - bx, by = y;
  let boxH = 0;
  if (!generic) {
  const contactUrl = contactQrUrl({ whatsapp: settings.inquiry_whatsapp || (erp.seller && erp.seller.phone), email: settings.inquiry_email, ref });
  const qrSize = 58;
  {
    const tx = contactUrl ? bx + qrSize + 12 : bx + 6, tw = contactUrl ? bw - qrSize - 16 : bw - 12;
    text('Atención y dudas', tx, by + 5, { bold: true, size: 8.5, width: tw });
    if (erp.seller && erp.seller.name) { text(`Vendedor: ${erp.seller.name}`, tx, doc.y + 1, { size: 8, width: tw }); if (erp.seller.phone) text(`Tel. ${erp.seller.phone}`, tx, doc.y, { size: 8, width: tw }); }
    const line2 = [settings.inquiry_label || 'Facturación', settings.inquiry_whatsapp ? `WhatsApp ${settings.inquiry_whatsapp}` : null, settings.inquiry_email || null].filter(Boolean);
    text(line2.join('\n'), tx, doc.y + 2, { size: 7.6, width: tw, color: '#333' });
    if (contactUrl) text('Escanee para consultar', tx, doc.y + 1, { size: 6.8, width: tw, color: '#666' });
    boxH = Math.max(doc.y - by + 5, contactUrl ? qrSize + 10 : 0);
    if (contactUrl) await drawQr(doc, contactUrl, bx + 5, by + 5, qrSize);
    doc.lineWidth(0.6).strokeColor('#999').roundedRect(bx, by, bw, boxH, 3).stroke();
  }
  }
  y = Math.max(ry2, by + boxH) + 8;

  // 4) 취소 사유 · 관련 Folio
  const cancel = erp.cancel || null;
  if (!isP || (cancel && cancel.reason)) {
    kv('Motivo de cancelación:', cancel && cancel.reason ? withName(CANCEL_REASONS, cancel.reason) : '', L + 80, y, 400, 8.5);
    kv('Folio relacionado:', cancel && cancel.replacementUuid ? cancel.replacementUuid : '', L + 80, doc.y, 400, 8.5);
    doc.y += 6;
  } else doc.y = y;

  // 5) 품목 표 (REP 는 「Pago」 고정 개념 1줄뿐이라 Contpaqi 처럼 생략)
  if (!isP) {
  const cols = [
    { k: 'cant', t: 'Cantidad', w: 36, a: 'center' }, { k: 'ctr', t: 'CTR', w: 60, a: 'center' }, { k: 'alt', t: 'Código Alterno', w: 60, a: 'center' },
    { k: 'sat', t: 'Clave SAT', w: 74, a: 'center' }, { k: 'desc', t: 'Descripción', w: 92, a: 'center' }, { k: 'vu', t: 'Valor unitario', w: 52, a: 'right' },
    { k: 'ean', t: 'Código de Barra (EAN13)', w: 62, a: 'center' }, { k: 'imp', t: 'Impuestos', w: 46, a: 'center' }, { k: 'importe', t: 'Importe', w: 58, a: 'right' },
  ];
  const satDesc = settings.sat_desc && typeof settings.sat_desc === 'object' ? settings.sat_desc : {};
  const rows = cfdi.conceptos.map((c) => {
    const it = (erp.items && erp.items[c.noId]) || null;
    const iva = c.traslados.find((t) => t.impuesto === '002');
    const desc = it && it.name ? it.name : (c.noId && c.descripcion.startsWith(c.noId) ? c.descripcion.slice(c.noId.length).trim() : c.descripcion);
    return {
      cant: fmtQty(c.cantidad), ctr: c.noId || '', alt: it && it.scode ? it.scode : '', sat: c.clave, satSub: satDesc[c.clave] || '',
      desc, vu: money6(c.valorUnitario), ean: it && it.ean ? it.ean : '',
      imp: iva ? (iva.tipo === 'Exento' ? 'IVA Exento' : `IVA ${Math.round(iva.tasa * 100)}%`) : (c.objetoImp === '01' ? 'No objeto' : '—'), impSub: iva && iva.tipo !== 'Exento' ? `Importe: ${iva.importe.toFixed(2)}` : '',
      importe: money(c.importe), descuento: c.descuento,
    };
  });
  const headH = 22;
  const drawHead = () => {
    let x = L; const y0 = doc.y;
    doc.rect(L, y0, W, headH).fillAndStroke('#eeeeee', '#888');
    for (const c of cols) { text(c.t, x + 2, y0 + (c.t.length > 14 ? 3 : 7.5), { bold: true, size: 7.3, width: c.w - 4, align: 'center' }); x += c.w; }
    x = L; doc.strokeColor('#888').lineWidth(0.6); for (const c of cols.slice(0, -1)) { x += c.w; doc.moveTo(x, y0).lineTo(x, y0 + headH).stroke(); }
    doc.y = y0 + headH;
  };
  ensure(headH + 30); drawHead();
  const cellH = (r) => Math.max(...cols.map((c) => {
    doc.font(F).fontSize(7.6); let h = doc.heightOfString(String(r[c.k] || ' '), { width: c.w - 5 });
    if (c.k === 'sat' && r.satSub) { doc.fontSize(6.6); h += doc.heightOfString(r.satSub, { width: c.w - 5 }) + 1; }
    if (c.k === 'imp' && r.impSub) { doc.fontSize(6.6); h += doc.heightOfString(r.impSub, { width: c.w - 5 }) + 1; }
    return h;
  })) + 6;
  let rowTop = doc.y;
  const closeTable = (bottomY) => {
    doc.strokeColor('#888').lineWidth(0.6);
    let x = L; doc.moveTo(L, rowTop).lineTo(L, bottomY).stroke();
    for (const c of cols) { x += c.w; doc.moveTo(x, rowTop).lineTo(x, bottomY).stroke(); }
    doc.moveTo(L, bottomY).lineTo(R, bottomY).stroke();
  };
  for (const r of rows) {
    const h = cellH(r);
    if (doc.y + h > BOTTOM) { closeTable(doc.y); doc.addPage(); doc.y = 34; drawHead(); rowTop = doc.y; }
    const y0 = doc.y; let x = L;
    for (const c of cols) {
      text(r[c.k], x + 2.5, y0 + 3, { size: 7.6, width: c.w - 5, align: c.a });
      if (c.k === 'sat' && r.satSub) text(r.satSub, x + 2.5, doc.y + 0.5, { size: 6.6, width: c.w - 5, align: 'center', color: '#333' });
      if (c.k === 'imp' && r.impSub) text(r.impSub, x + 2.5, doc.y + 0.5, { size: 6.6, width: c.w - 5, align: 'center', color: '#333' });
      x += c.w;
    }
    doc.y = y0 + h;
  }
  closeTable(doc.y);
  doc.y += 5;
  const units = [...new Set(cfdi.conceptos.map((c) => c.unidad).filter(Boolean))];
  const qtyTotal = cfdi.conceptos.reduce((s, c) => s + c.cantidad, 0);
  kv('Cantidad Total:', `${fmtQty(qtyTotal)}${units.length === 1 ? '   ·   Unidad: ' + units[0] + (UNITS[units[0]] ? ' ' + UNITS[units[0]] : '') : ''}`, L, doc.y, W, 9);
  }

  // 6) 관련 CFDI (REP 는 있을 때만)
  if (!isP || cfdi.relacionados.length) {
  doc.y += 6; ensure(40);
  text('CFDI RELACIONADOS', L, doc.y, { bold: true, size: 9, width: W, align: 'center' });
  const relY = doc.y + 2;
  text('Tipo de relación:', L, relY, { bold: true, size: 8.5, width: 180 }); text("Lista de CFDI's relacionados:", L + 190, relY, { bold: true, size: 8.5, width: W - 190 });
  doc.y = relY + 11;
  if (!cfdi.relacionados.length) text('—', L, doc.y, { size: 8.5 });
  for (const rb of cfdi.relacionados) { const yy = doc.y; text(withName(REL, rb.tipo), L, yy, { size: 8, width: 180 }); text(rb.uuids.join('\n'), L + 190, yy, { size: 8, width: W - 190 }); doc.y = Math.max(doc.y, yy + 10); }
  }

  // 7) 결제 보완(REP) — Contpaqi 「Recibo electrónico de pago」 와 같은 구성
  if (isP && cfdi.pagos.length) {
    const bandT = (t) => { ensure(40); const y0 = doc.y + 6; doc.rect(L, y0, W, 13).fill(NAVY); text(t, L, y0 + 2.5, { bold: true, size: 8.6, width: W, align: 'center', color: '#fff' }); doc.y = y0 + 16; };
    const C1 = L, C2 = L + 150, C3 = L + 276, C4 = L + 426;
    const pair = (k1, v1, k2, v2) => {
      const y0 = doc.y;
      text(k1, C1, y0, { size: 8, width: 148, color: NAVY }); text(v1, C2, y0, { size: 8, width: 124 }); const h1 = doc.y;
      let h2 = y0;
      if (k2 != null) { text(k2, C3, y0, { size: 8, width: 148, color: NAVY }); text(v2, C4, y0, { size: 8, width: R - C4 }); h2 = doc.y; }
      doc.y = Math.max(h1, h2, y0 + 11) + 1;
    };
    const bankName = (rfc) => (BANK_NAMES[rfc] ? ` (${BANK_NAMES[rfc]})` : '');
    for (const p of cfdi.pagos) {
      bandT('DETALLE DEL PAGO: BANCO ORDENANTE - BENEFICIARIO');
      pair('RFC Emisor Cuenta Ordenante:', p.rfcOrd ? p.rfcOrd + bankName(p.rfcOrd) : '—', 'RFC Emisor Cuenta Beneficiario:', p.rfcBen ? p.rfcBen + bankName(p.rfcBen) : '—');
      pair('Cuenta Ordenante:', p.ctaOrd || '—', 'Cuenta Beneficiario:', p.ctaBen || '—');
      if (p.bancoExt) pair('Nombre del Banco Extranjero:', p.bancoExt, null, null);
      bandT('INFORMACIÓN DEL PAGO');
      pair('Fecha de Pago:', fechaCorta(p.fecha), 'Tipo de Cambio:', p.tipoCambio || '1');
      pair('Forma de Pago:', withName(PAYMENT_FORMS, p.forma), 'Monto:', money(p.monto));
      pair('Moneda:', p.moneda === 'MXN' ? 'MXN - Peso Mexicano' : p.moneda, 'Número de Operación:', p.numOperacion || '—');
      if (p.tipoCadPago || p.cadPago || p.selloPago) {
        bandT('DATOS DEL SPEI');
        pair('Tipo Cadena Pago:', p.tipoCadPago || '—', null, null);
        if (p.cadPago) { text('Cadena Original del Comprobante de Pago:', L, doc.y, { size: 8, color: NAVY }); text(p.cadPago, L, doc.y + 1, { mono: true, size: 6.4, width: W }); doc.y += 2; }
        if (p.selloPago) { text('Sello del Pago:', L, doc.y, { size: 8, color: NAVY }); text(p.selloPago, L, doc.y + 1, { mono: true, size: 6.4, width: W }); doc.y += 2; }
      }
      // 지불 문서 표
      ensure(46); const y0 = doc.y + 6; doc.rect(L, y0, W, 13).fill('#7a7a7a'); text('DOCUMENTOS PAGADOS', L, y0 + 2.5, { bold: true, size: 8.6, width: W, align: 'center', color: '#fff' });
      const pc = [{ t: 'UUID', w: 160, a: 'left' }, { t: 'Serie', w: 34, a: 'center' }, { t: 'Folio', w: 40, a: 'center' }, { t: 'Moneda', w: 36, a: 'center' }, { t: 'Tipo de cambio', w: 40, a: 'center' },
        { t: 'Parc.', w: 38, a: 'center' }, { t: 'Saldo anterior', w: 64, a: 'right' }, { t: 'Pagado', w: 64, a: 'right' }, { t: 'Saldo insoluto', w: 64, a: 'right' }];
      let yy = y0 + 15, x = L;
      for (const c of pc) { text(c.t, x + 2, yy, { bold: true, size: 7, width: c.w - 4, align: c.a === 'left' ? 'center' : c.a }); x += c.w; }
      yy += 18; doc.lineWidth(0.5).strokeColor('#888').moveTo(L, yy - 3).lineTo(R, yy - 3).stroke();
      for (const d of p.docs) {
        if (yy + 13 > BOTTOM) { doc.addPage(); yy = 34; }
        const vals = [d.uuid, d.serie || '', d.folio || '', d.moneda || p.moneda || 'MXN', d.equivalencia || '1', d.parcialidad, money(d.saldoAnt), money(d.pagado), money(d.insoluto)];
        x = L; for (let i = 0; i < pc.length; i++) { text(vals[i], x + 2, yy, { size: 7.3, width: pc[i].w - 4, align: pc[i].a }); x += pc[i].w; }
        yy += 12;
      }
      doc.lineWidth(0.4).strokeColor('#bbb').moveTo(L, yy).lineTo(R, yy).stroke();
      doc.y = yy + 4;
    }
    // 이 결제로 신고되는 IVA (Totales)
    const t = cfdi.pagoTotales || {};
    if (t.TotalTrasladosBaseIVA16 || t.TotalTrasladosImpuestoIVA16) {
      kv('Impuestos del pago:', `Base IVA 16% ${money(t.TotalTrasladosBaseIVA16)}   ·   IVA 16% ${money(t.TotalTrasladosImpuestoIVA16)}${t.TotalRetencionesISR ? '   ·   Ret. ISR ' + money(t.TotalRetencionesISR) : ''}`, L, doc.y + 2, W, 8);
    }
  }

  // 8) 합계 · 글자 금액 · SAT QR · 은행
  doc.y += isP ? 6 : 10; ensure(isP ? 140 : 175);
  const ty = doc.y;
  const QR = isP ? 84 : 100;
  const showMoney = cfdi.tipo !== 'P';
  text('Total con letra:', L, ty, { bold: true, size: 9 });
  text(showMoney ? totalConLetra(cfdi.total, cfdi.moneda) : totalConLetra(cfdi.pagos.reduce((s, p) => s + p.monto, 0), cfdi.pagos[0] ? cfdi.pagos[0].moneda : 'MXN'), L, doc.y + 1, { size: 8.5, width: 230 });
  const qy = doc.y + 6;
  if (draft) {
    doc.save().lineWidth(0.8).dash(3, { space: 3 }).strokeColor('#999').rect(L, qy, 100, 100).stroke().undash().restore();
    text('El código QR de verificación SAT se genera al timbrar', L + 8, qy + 34, { size: 7.5, color: '#777', width: 84, align: 'center' });
  } else {
    await drawQr(doc, satQrUrl(cfdi), L, qy, QR);
    text('Verificación SAT', L, qy + QR + 2, { size: 6.8, color: '#555', width: QR, align: 'center' });
  }
  const leftBottom = qy + QR + 12;

  const tx = 372, tw = R - tx;
  let yy = ty;
  const tline = (k, v, big) => { text(k, tx, yy, { bold: true, size: big ? 11 : 9.5, width: tw - 95, align: 'right' }); text(v, R - 92, yy, { bold: !!big, size: big ? 11 : 9.5, width: 92, align: 'right' }); yy += big ? 15 : 13; };
  if (showMoney) {
    tline('Subtotal:', money(cfdi.subTotal));
    tline('Descuentos:', money(cfdi.descuento));
    tline('I.V.A. 16%:', money(cfdi.iva));
    if (cfdi.retenidos) tline('Retenciones:', '-' + money(cfdi.retenidos));
    tline('Total:', money(cfdi.total), true);
  } else {
    tline('Total pagado:', money(cfdi.pagos.reduce((s, p) => s + p.monto, 0)), true);
  }
  let rightBottom = yy;
  if (cfdi.tipo === 'I' && settings.bank_name && !generic) {
    yy += 6;
    text('DATOS BANCARIOS', tx, yy, { bold: true, size: 9 }); yy = doc.y + 2;
    const lines = [`Banco: ${settings.bank_name}`, settings.bank_account ? `Cuenta: ${settings.bank_account}` : null, settings.bank_clabe ? `CLABE: ${settings.bank_clabe}` : null,
      settings.bank_beneficiary ? `Beneficiario: ${settings.bank_beneficiary}` : null].filter(Boolean);
    doc.font(FB).fontSize(9.2);
    const bh = doc.heightOfString(lines.join('\n'), { width: tw - 16, lineGap: 2 }) + 24;
    doc.lineWidth(1.4).strokeColor('#111').rect(tx, yy, tw, bh).stroke();
    text(lines.join('\n'), tx + 8, yy + 6, { bold: true, size: 9.2, width: tw - 16, lineGap: 2 });
    text(`Referencia de pago: ${ref}`, tx + 8, doc.y + 2, { size: 8.5, width: tw - 16 });
    rightBottom = yy + bh;
  }
  doc.y = Math.max(leftBottom, rightBottom) + (isP ? 6 : 12);

  // 9) 서명 · 원본 문자열
  ensure(30);
  text(draft ? 'Prefactura — este documento NO es un CFDI y no tiene validez fiscal' : 'Este documento es una representación impresa de un CFDI', L, doc.y, { bold: true, size: 9.5, width: W, align: 'center', color: draft ? '#b00020' : '#111' });
  doc.y += 6;
  const band = (title, body) => {
    doc.font(FM).fontSize(6.4); const h = doc.heightOfString(body, { width: W, lineGap: 0.8 });
    ensure(h + 18);
    const y0 = doc.y; doc.rect(L, y0, W, 11).fill('#dddddd');
    text(title, L, y0 + 2, { bold: true, size: 8, width: W, align: 'center' });
    text(body, L, y0 + 13, { mono: true, size: 6.4, width: W, lineGap: 0.8 });
    doc.y += 5;
  };
  if (draft) {
    ensure(40);
    const y0 = doc.y; doc.rect(L, y0, W, 11).fill('#dddddd');
    text('Documento sin timbrar', L, y0 + 2, { bold: true, size: 8, width: W, align: 'center' });
    text(`Folio fiscal, sellos digitales y cadena original se asignan al timbrar ante el SAT. La serie-folio ${ref} es provisional. El CFDI oficial (XML y PDF) se enviará al emitirse; los importes de esta prefactura son los que se timbrarán.`, L, y0 + 14, { size: 8, width: W });
    doc.y += 6;
  } else {
    band('Sello digital del CFDI', cfdi.tfd.selloCFD || cfdi.sello);
    band('Sello del SAT', cfdi.tfd.selloSAT);
    band('Cadena original del complemento de certificación digital del SAT', tfdCadena(cfdi.tfd));
  }
  if (cfdi.tipo === 'I' && cfdi.metodoPago === 'PPD' && !generic) {
    ensure(34);
    const y0 = doc.y; doc.rect(L, y0, W, 11).fill('#dddddd');
    text('Pago en parcialidades o diferido (PPD)', L, y0 + 2, { bold: true, size: 8, width: W, align: 'center' });
    text(`Al recibir su pago se emitirá el Complemento de Recepción de Pagos (REP) correspondiente. Favor de indicar la referencia ${ref} en su transferencia.`, L, y0 + 14, { size: 8, width: W });
    doc.y = Math.max(doc.y, y0 + 26);
  }

  // 10) 쪽 바닥 · 시험 워터마크
  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i++) {
    doc.switchToPage(i);
    doc.page.margins.bottom = 0;
    text(draft ? `Prefactura sin validez fiscal · elaborada ${cfdi.fecha}` : `Este documento es una representación impresa de un CFDI · Versión ${cfdi.version}`, L, 792 - 30, { size: 7.5, color: '#555', width: 360, lineBreak: false });
    text(`Hoja ${i - range.start + 1} de ${range.count}`, R - 150, 792 - 30, { size: 7.5, color: '#555', width: 150, align: 'right', lineBreak: false });
    if (isTest || draft) {
      doc.save(); doc.rotate(-35, { origin: [306, 420] });
      doc.font(FB).fontSize(44).fillColor('#d0021b').fillOpacity(0.12).text(draft ? 'PREFACTURA · SIN VALIDEZ FISCAL' : 'PRUEBA · SIN VALIDEZ FISCAL', -144, 400, { width: 900, align: 'center', lineBreak: false });
      doc.restore(); doc.fillOpacity(1);
    }
  }
  doc.end();
  return done;
}

function fmtQty(n) { const v = Number(n || 0); return Number.isInteger(v) ? String(v) : v.toFixed(3).replace(/0+$/, '').replace(/\.$/, ''); }

async function drawQr(doc, data, x, y, size) {
  const qr = QRCode.create(data, { errorCorrectionLevel: 'M' });
  const n = qr.modules.size, quiet = 1, cell = size / (n + quiet * 2);
  doc.save().fillColor('#000');
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.modules.get(r, c)) doc.rect(x + (c + quiet) * cell, y + (r + quiet) * cell, cell + 0.05, cell + 0.05);
  doc.fill().restore();
}
