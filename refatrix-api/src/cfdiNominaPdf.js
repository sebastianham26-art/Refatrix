// =====================================================================
// Refatrix ERP · cfdiNominaPdf.js — 주급 CFDI(Recibo de nómina) 인쇄본 (2026-12-15 · 0386)
//
//   CONTPAQi Nóminas 「Comprobante Fiscal Digital por Internet」 수령증과 같은 배치:
//     머리(회사·RFC·Reg Pat·Régimen·Lugar de expedición · Fecha/Hora)
//     직원(번호 - 이름 · RFC · CURP · 입사일 · Jornada · NSS · Domicilio fiscal | Ejercicio · Periodo · Días de pago · Fecha pago · Puesto · Depto · SBC · Régimen)
//     Percepciones(Agrup SAT · No. · Concepto · Gravado · Exento · Total) | Deducciones(Agrup SAT · No. · Concepto · Total)
//     합계 · Neto del recibo · 금액 글자 · 수령 문구 + Firma del empleado
//     SAT QR · 인증 정보 · Sello CFDI · Sello SAT · Cadena original del complemento de certificación
//   법적 내용(금액·UUID·sellos)은 모두 타임브라도된 XML 에서 읽는다. ERP 에서는 표시용(직원번호·입사일·주 번호)만.
// =====================================================================
import PDFDocument from 'pdfkit';
import QRCode from 'qrcode';
import { parseCfdiXml, satQrUrl, tfdCadena, totalConLetra, money, xmlDecode } from './cfdiPdf.js';

function attrs(s) { const o = {}; const re = /([\w:]+)="([^"]*)"/g; let m; while ((m = re.exec(s || ''))) o[m[1]] = xmlDecode(m[2]); return o; }
const first = (xml, tag) => { const m = new RegExp(`<${tag}\\b([^>]*?)\\/?>`).exec(xml); return m ? attrs(m[1]) : null; };
const all = (xml, tag) => { const out = []; const re = new RegExp(`<${tag}\\b([^>]*?)\\/?>`, 'g'); let m; while ((m = re.exec(xml))) out.push(attrs(m[1])); return out; };

export function parseNominaXml(xml) {
  const s = String(xml || '');
  const nom = first(s, 'nomina12:Nomina');
  if (!nom) return null;
  const perc = []; const reP = /<nomina12:Percepcion\b([^>]*?)(\/>|>([\s\S]*?)<\/nomina12:Percepcion>)/g; let m;
  while ((m = reP.exec(s))) perc.push(attrs(m[1]));
  const subs = first(s, 'nomina12:SubsidioAlEmpleo');
  const otros = []; const reO = /<nomina12:OtroPago\b([^>]*?)(\/>|>([\s\S]*?)<\/nomina12:OtroPago>)/g;
  while ((m = reO.exec(s))) { const a = attrs(m[1]); const sub = m[3] ? first(m[3], 'nomina12:SubsidioAlEmpleo') : null; otros.push({ ...a, SubsidioCausado: sub ? sub.SubsidioCausado : null }); }
  return {
    nomina: nom, emisor: first(s, 'nomina12:Emisor') || {}, receptor: first(s, 'nomina12:Receptor') || {},
    percepciones: first(s, 'nomina12:Percepciones') || {}, deducciones: first(s, 'nomina12:Deducciones') || {},
    perc, ded: all(s, 'nomina12:Deduccion'), otros, subsidio: subs,
  };
}

const PERIODICIDAD = { '01': 'Diario', '02': 'Semanal', '03': 'Catorcenal', '04': 'Quincenal', '05': 'Mensual', '10': 'Decenal', '99': 'Otra' };
const JORNADA = { '01': 'Diurna', '02': 'Nocturna', '03': 'Mixta', '04': 'Por hora', '05': 'Reducida', '06': 'Continuada', '07': 'Partida', '08': 'Por turnos', '99': 'Otra' };
const dmy = (ymd) => (ymd && /^\d{4}-\d{2}-\d{2}/.test(ymd) ? `${ymd.slice(8, 10)}/${ymd.slice(5, 7)}/${ymd.slice(0, 4)}` : ymd || '');
const MES = ['Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun', 'Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic'];
const dMonY = (ymd) => (ymd && /^\d{4}-\d{2}-\d{2}/.test(ymd) ? `${ymd.slice(8, 10)}/${MES[+ymd.slice(5, 7) - 1]}/${ymd.slice(0, 4)}` : ymd || '');
const num = (v) => Number(v || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
// 주 번호(목~수 주 · 그 해 첫 목요일이 1주) — 인사 화면의 Week 번호와 같은 규칙: 기간 시작일의 ISO 주
function isoWeek(ymd) {
  const d = new Date(Date.UTC(+ymd.slice(0, 4), +ymd.slice(5, 7) - 1, +ymd.slice(8, 10)));
  const day = (d.getUTCDay() + 6) % 7; d.setUTCDate(d.getUTCDate() - day + 3);
  const f = new Date(Date.UTC(d.getUTCFullYear(), 0, 4));
  return 1 + Math.round(((d - f) / 86400000 - 3 + ((f.getUTCDay() + 6) % 7)) / 7);
}

async function drawOne(doc, { xml, line = {}, env }) {
  const c = parseCfdiXml(xml);
  const N = parseNominaXml(xml);
  if (!c || !N || !c.tfd || !c.tfd.uuid) throw new Error('타임브라도된 Nómina XML 이 아닙니다');
  const L = 36, R = 576, W = R - L;
  const F = 'Helvetica', FB = 'Helvetica-Bold', FM = 'Courier';
  const t = (s, x, y, o = {}) => doc.font(o.bold ? FB : (o.mono ? FM : F)).fontSize(o.size || 8).fillColor(o.color || '#111')
    .text(String(s == null ? '' : s), x, y, { width: o.width, align: o.align || 'left', lineGap: o.lineGap || 0.4, lineBreak: o.lineBreak !== false });
  const box = (x, y, w, h, fill) => { if (fill) doc.rect(x, y, w, h).fillColor(fill).fill(); doc.rect(x, y, w, h).lineWidth(0.6).strokeColor('#555').stroke(); };
  const fechaCfdi = c.fecha || '';
  const ymd = fechaCfdi.slice(0, 10), hm = fechaCfdi.slice(11, 19);

  if (env === 'test') { doc.save(); doc.rotate(-30, { origin: [306, 400] }); t('PRUEBA — SIN VALIDEZ FISCAL', 60, 380, { bold: true, size: 40, color: '#f3c4c4', width: 520, align: 'center' }); doc.restore(); }

  // 머리
  t('Comprobante Fiscal Digital por Internet', L, 24, { size: 8, color: '#555' });
  let y = 36;
  box(L, y, W, 58, '#f2f2f2');
  t(c.emisor.Nombre || 'REFATRIX', L + 6, y + 5, { bold: true, size: 13 });
  t('RFC:', L + 6, y + 22, { bold: true, size: 9 }); t(c.emisor.Rfc || '', L + 34, y + 22, { bold: true, size: 9 });
  t('Reg Pat:', L + 200, y + 22, { size: 8.5 }); t(N.emisor.RegistroPatronal || '', L + 240, y + 22, { size: 8.5 });
  t(`Reg Fiscal:  ${c.emisor.RegimenFiscal || ''}  ${c.emisor.RegimenFiscal === '601' ? 'General de Ley Personas Morales' : ''}`, L + 6, y + 34, { size: 8 });
  t(`Lugar de expedición:  ${c.lugar || ''}`, L + 6, y + 45, { size: 8 });
  t('Fecha:', R - 130, y + 6, { size: 8.5 }); t(dMonY(ymd), R - 80, y + 6, { size: 8.5, width: 76, align: 'right' });
  t('Hora:', R - 130, y + 18, { size: 8.5 }); t(hm, R - 80, y + 18, { size: 8.5, width: 76, align: 'right' });
  t(`Serie-Folio: ${c.serie || ''}-${c.folio || ''}`, R - 170, y + 30, { size: 8, width: 166, align: 'right' });

  // 직원 · 기간
  y += 66;
  box(L, y, W, 104);
  const rc = c.receptor, nr = N.receptor, nn = N.nomina;
  t(`${nr.NumEmpleado || line.staff_no || ''} - ${rc.Nombre || ''}`, L + 6, y + 5, { bold: true, size: 10, width: 300 });
  const lab = (k, v, x, yy, w1 = 100, w2 = 160) => { t(k, x, yy, { size: 8 }); t(v, x + w1, yy, { size: 8, width: w2 }); };
  let yy = y + 20;
  lab('RFC:', rc.Rfc || '', L + 6, yy); yy += 11;
  lab('CURP:', nr.Curp || '', L + 6, yy); yy += 11;
  lab('Fecha Ini Relación Lab:', dmy(nr.FechaInicioRelLaboral), L + 6, yy); yy += 11;
  lab('Jornada:', `${nr.TipoJornada || ''} ${JORNADA[nr.TipoJornada] || ''}`, L + 6, yy); yy += 11;
  lab('NSS:', nr.NumSeguridadSocial || '', L + 6, yy); yy += 11;
  lab('Tipo salario:', 'Mixto', L + 6, yy); yy += 11;
  lab('Domicilio Fiscal:', rc.DomicilioFiscalReceptor || '', L + 6, yy);
  const X2 = L + 300; yy = y + 5;
  const per = PERIODICIDAD[nr.PeriodicidadPago] || nr.PeriodicidadPago || '';
  const ext = nn.TipoNomina === 'E';   // 0392 아기날도 등 Nómina extraordinaria — CONTPAQi 「Periodo 1 · Extraordinario」
  const wk = ext ? '1' : nn.FechaInicialPago ? String(isoWeek(nn.FechaInicialPago)).padStart(2, '0') : '';
  t('Ejercicio:', X2, yy, { bold: true, size: 8.5 }); t((nn.FechaPago || ymd).slice(0, 4), X2 + 70, yy, { bold: true, size: 8.5 }); yy += 12;
  t('Periodo:', X2, yy, { bold: true, size: 8.5 }); t(`${wk} ${nr.PeriodicidadPago || ''} ${ext ? 'Extraordinario' : per}`, X2 + 70, yy, { bold: true, size: 8.5 });
  t(`${dMonY(nn.FechaInicialPago)} - ${dMonY(nn.FechaFinalPago)}`, X2 + 130, yy, { bold: true, size: 8.5, width: R - X2 - 136, align: 'right' }); yy += 13;
  const lab2 = (k, v) => { t(k, X2, yy, { size: 8 }); t(v, X2 + 70, yy, { size: 8, width: R - X2 - 76 }); yy += 11; };
  lab2('Días de Pago:', Number(nn.NumDiasPagados || 0).toFixed(3));
  lab2('Fecha Pago:', dMonY(nn.FechaPago));
  lab2('Puesto:', nr.Puesto || '');
  lab2('Depto:', nr.Departamento || '');
  lab2('SBC: $', num(nr.SalarioBaseCotApor));
  t(`Régimen fiscal:  ${rc.RegimenFiscalReceptor || ''} ${rc.RegimenFiscalReceptor === '605' ? 'Sueldos y Salarios e Ingresos Asimilados a Salarios' : ''}`, X2, yy, { size: 7.5, width: R - X2 - 4 });

  // Percepciones | Deducciones
  y += 112;
  const half = W / 2, XD = L + half;
  box(L, y, half, 14, '#e6e6e6'); box(XD, y, half, 14, '#e6e6e6');
  t('Percepciones', L, y + 3, { bold: true, size: 9, width: half, align: 'center' }); t('Deducciones', XD, y + 3, { bold: true, size: 9, width: half, align: 'center' });
  y += 14;
  const H = 170;
  box(L, y, half, H); box(XD, y, half, H);
  // 열: Agrup(3) · No.(33) · Concepto(58~148) · Gravado(150~195) · Exento(197~228) · Total(230~267)
  const cG = [L + 148, 47], cE = [L + 196, 34], cT = [L + 231, 36];
  const colP = [L + 3, L + 33, L + 58];
  t('Agrup\nSAT', colP[0], y + 2, { bold: true, size: 6.5 }); t('No.', colP[1], y + 4, { bold: true, size: 7 }); t('Concepto', colP[2], y + 4, { bold: true, size: 7, width: 88, align: 'center' });
  t('Gravado', cG[0], y + 4, { bold: true, size: 7, width: cG[1], align: 'right' }); t('Exento', cE[0], y + 4, { bold: true, size: 7, width: cE[1], align: 'right' }); t('Total', cT[0], y + 4, { bold: true, size: 7, width: cT[1], align: 'right' });
  const colD = [XD + 3, XD + 33, XD + 58];
  t('Agrup\nSAT', colD[0], y + 2, { bold: true, size: 6.5 }); t('No.', colD[1], y + 4, { bold: true, size: 7 }); t('Concepto', colD[2], y + 4, { bold: true, size: 7, width: 150, align: 'center' });
  t('Total', R - 46, y + 4, { bold: true, size: 7, width: 42, align: 'right' });
  doc.moveTo(L, y + 18).lineTo(R, y + 18).lineWidth(0.4).strokeColor('#999').stroke();
  let py = y + 22;
  const pRow = (agr, tipo, clave, concepto, grav, exen, tot) => {
    const y0 = py;
    t(`${agr} ${tipo}`, colP[0], y0, { size: 7.2 }); t(clave, colP[1], y0, { size: 7.2 }); t(concepto, colP[2], y0, { size: 7.2, width: 88 }); const yEnd = doc.y;
    t(grav == null ? '' : num(grav), cG[0], y0, { size: 7.2, width: cG[1], align: 'right' }); t(exen == null ? '' : num(exen), cE[0], y0, { size: 7.2, width: cE[1], align: 'right' });
    t(num(tot), cT[0], y0, { size: 7.2, width: cT[1], align: 'right' }); py = Math.max(y0 + 10, yEnd + 1);
  };
  for (const p of N.perc) pRow('P', p.TipoPercepcion, p.Clave, p.Concepto, Number(p.ImporteGravado), Number(p.ImporteExento), Number(p.ImporteGravado) + Number(p.ImporteExento));
  for (const o of N.otros) pRow('OP', o.TipoOtroPago, o.Clave, o.Concepto, null, Number(o.Importe), Number(o.Importe));
  let dy = y + 22;
  for (const d of N.ded) { t(`${d.TipoDeduccion}`, colD[0], dy, { size: 7.5 }); t(d.Clave, colD[1], dy, { size: 7.5 }); t(d.Concepto, colD[2], dy, { size: 7.5, width: 160 }); t(num(d.Importe), R - 56, dy, { size: 7.5, width: 52, align: 'right' }); dy += 10; }

  // 합계
  y += H + 6;
  const totPerc = Number(N.percepciones.TotalGravado || 0) + Number(N.percepciones.TotalExento || 0) + N.otros.reduce((s, o) => s + Number(o.Importe || 0), 0);
  box(L, y, half, 16);
  t('Total Percep. más Otros Pagos  $', L + 4, y + 4, { bold: true, size: 7.5 });
  t(num(N.percepciones.TotalGravado), cG[0], y + 4, { size: 7.5, width: cG[1], align: 'right' });
  t(num(Number(N.percepciones.TotalExento || 0) + N.otros.reduce((s, o) => s + Number(o.Importe || 0), 0)), cE[0], y + 4, { size: 7.5, width: cE[1], align: 'right' });
  t(num(totPerc), cT[0] - 6, y + 4, { bold: true, size: 7.5, width: cT[1] + 6, align: 'right' });
  const retenciones = Number(N.deducciones.TotalImpuestosRetenidos || 0);
  const descuentos = Number(c.descuento || 0);
  const rows = [['Subtotal $', c.subTotal], ['Descuentos $', descuentos], ['Retenciones $', retenciones], ['Total $', c.total]];
  let ty = y + 2;
  for (const [k, v] of rows) { t(k, XD + 60, ty, { bold: true, size: 9, width: 120, align: 'right' }); t(num(v), R - 90, ty, { bold: true, size: 9, width: 86, align: 'right' }); ty += 12; }
  t('Neto del recibo $', XD + 60, ty, { bold: true, size: 10, color: '#1f5fbf', width: 120, align: 'right' }); t(num(c.total), R - 90, ty, { bold: true, size: 10, color: '#1f5fbf', width: 86, align: 'right' });
  ty += 18;
  box(XD + 60, ty, half - 60, 11, '#fde2c8'); t('Importe con letra', XD + 60, ty + 2, { size: 7.5, width: half - 60, align: 'center' });
  t(totalConLetra(c.total, 'MXN'), XD + 60, ty + 13, { size: 7.5, width: half - 60, align: 'center', color: '#444' });
  t('Se puso a mi disposición el archivo XML correspondiente y recibí de la empresa arriba mencionada la cantidad neta a que este documento se refiere estando conforme con las percepciones y deducciones que en él aparecen especificados.',
    L, y + 30, { size: 7.5, width: half - 10, color: '#666' });

  // QR · 인증 · 서명
  y = Math.max(ty + 36, y + 80);
  const qr = await QRCode.toBuffer(satQrUrl(c), { margin: 0, width: 220, errorCorrectionLevel: 'M' });
  doc.image(qr, L + 6, y, { width: 96 });
  doc.moveTo(XD + 60, y + 14).lineTo(R - 20, y + 14).lineWidth(0.6).strokeColor('#333').stroke();
  t('Firma del empleado', XD + 60, y + 17, { size: 9, width: half - 80, align: 'center' });
  const by = y + 34;
  box(L + 230, by, W - 230, 13, '#d9d9d9'); t('Este documento es una representación impresa de un CFDI', L + 230, by + 3, { bold: true, size: 8.5, width: W - 230, align: 'center' });
  box(L + 230, by + 13, W - 230, 12); t('PUE - Pago en una sola exhibición', L + 230, by + 16, { size: 7.5, width: W - 230, align: 'center' });
  box(L + 230, by + 25, W - 230, 12); t('Emitido desde:  Refatrix ERP  ·  Nóminas', L + 230, by + 28, { size: 7.5, width: W - 230, align: 'center' });
  const kv = [['Serie del Certificado del emisor:', c.noCertificado], ['Folio Fiscal UUID:', c.tfd.uuid], ['No. de serie del Certificado del SAT:', c.tfd.noCertSat], ['Fecha y hora de certificación:', c.tfd.fecha]];
  let ky = by + 41;
  for (const [k, v] of kv) { t(k, L + 230, ky, { size: 7, width: 150, align: 'right', color: '#444' }); box(L + 384, ky - 2, W - 384 + L - 36 + 36 - L, 10); t(v, L + 388, ky, { size: 7, width: W - 392 + L - L }); ky += 11; }

  // Sellos · Cadena
  let sy = Math.max(ky + 8, y + 108);
  const band = (title, body) => {
    box(L, sy, W, 10, '#fde2c8'); t(title, L + 3, sy + 1.5, { bold: true, size: 7.5 });
    sy += 11; t(body, L + 3, sy, { mono: true, size: 5.6, width: W - 6, color: '#7a1f00' }); sy = doc.y + 4;
  };
  band('Sello digital del CFDI', c.sello || '');
  band('Sello del SAT', c.tfd.selloSAT || '');
  band('Cadena original del complemento de certificación digital del SAT', tfdCadena(c.tfd));
  t(`Versión comprobante: ${c.version || '4.0'}     Versión complemento: ${N.nomina.Version || '1.2'}     Uso CFDI: ${rc.UsoCFDI || 'CN01'}     Objeto Impuesto: 01`, L, 772, { size: 7, color: '#555', width: W - 80 });
}

// one: { xml, line, env } · many: [{ xml, line, env }, …] → 한 PDF 에 한 사람씩 한 쪽
export async function buildNominaPdf({ xml, line, env, many } = {}) {
  const list = many || [{ xml, line, env }];
  const doc = new PDFDocument({ size: 'LETTER', margins: { top: 24, left: 36, right: 36, bottom: 10 }, bufferPages: true, autoFirstPage: false,
    info: { Title: 'Recibo de nómina CFDI', Author: 'Refatrix ERP' } });
  const chunks = []; doc.on('data', (b) => chunks.push(b));
  const done = new Promise((res, rej) => { doc.on('end', () => res(Buffer.concat(chunks))); doc.on('error', rej); });
  for (const it of list) { doc.addPage(); await drawOne(doc, it); }
  const range = doc.bufferedPageRange();
  for (let i = 0; i < range.count; i++) { doc.switchToPage(i); doc.font('Helvetica').fontSize(7).fillColor('#555').text(`Hoja  1  de  1`, 500, 772, { width: 76, align: 'right', lineBreak: false }); }
  doc.end();
  return done;
}
