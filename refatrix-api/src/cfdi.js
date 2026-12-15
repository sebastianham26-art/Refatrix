// =====================================================================
// Refatrix ERP · cfdi.js — CFDI 4.0 본문 만들기 · 발행 전 점검 · REP 잔액 계산 (2026-12-08 · 0371)
//
//   DB·네트워크를 쓰지 않는 순수 함수만 모았다(단위 테스트 대상).
//   FiscalAPI 「Por valores」 필드명(Node SDK 4.0.482 models/invoice.d.ts 기준):
//     Invoice{ versionCode, series, number, date, paymentFormCode, paymentMethodCode, currencyCode, typeCode,
//              expeditionZipCode, exportCode, issuer{id}, recipient{tin,legalName,taxRegimeCode,cfdiUseCode,zipCode,email},
//              items[{itemCode,quantity,unitOfMeasurementCode,description,unitPrice,taxObjectCode,itemTaxes[]}],
//              relatedInvoices[{relationshipTypeCode,uuid}], complement.payment{…, paidInvoices[]} }
//   발행자는 ID(참조)로만 보낸다 — CSD 는 FiscalAPI 에만 있다.
// =====================================================================
import { round2 } from './permissions.js';

export const r2 = round2;
export const r6 = (n) => Math.round((Number(n) + Number.EPSILON) * 1e6) / 1e6;
export const IVA_RATE = 0.16;

// ── 카탈로그(화면 선택지) ─────────────────────────────────────────────
export const PAYMENT_FORMS = {
  '01': 'Efectivo', '02': 'Cheque nominativo', '03': 'Transferencia electrónica', '04': 'Tarjeta de crédito',
  '15': 'Condonación', '17': 'Compensación', '28': 'Tarjeta de débito', '99': 'Por definir',
};
export const CANCEL_REASONS = {
  '01': '오류 있음 · 대체 인보이스로 교체 (Comprobante emitido con errores con relación)',
  '02': '오류 있음 · 대체 없음 (Comprobante emitido con errores sin relación)',
  '03': '거래 미실행 (No se llevó a cabo la operación)',
  '04': '공시 인보이스 관련 (Operación nominativa relacionada en una factura global)',
};
export const TAX_REGIMES = {
  '601': 'General de Ley Personas Morales', '603': 'Personas Morales con Fines no Lucrativos',
  '605': 'Sueldos y Salarios e Ingresos Asimilados a Salarios', '606': 'Arrendamiento', '607': 'Régimen de Enajenación o Adquisición de Bienes',
  '608': 'Demás ingresos', '610': 'Residentes en el Extranjero sin Establecimiento Permanente en México', '611': 'Ingresos por Dividendos (socios y accionistas)',
  '612': 'Personas Físicas con Actividades Empresariales y Profesionales', '614': 'Ingresos por intereses', '615': 'Régimen de los ingresos por obtención de premios',
  '616': 'Sin obligaciones fiscales', '620': 'Sociedades Cooperativas de Producción que optan por diferir sus ingresos', '621': 'Incorporación Fiscal',
  '622': 'Actividades Agrícolas, Ganaderas, Silvícolas y Pesqueras', '623': 'Opcional para Grupos de Sociedades', '624': 'Coordinados',
  '625': 'Régimen de las Actividades Empresariales con ingresos a través de Plataformas Tecnológicas', '626': 'Régimen Simplificado de Confianza',
};
export const CFDI_USES = {
  G01: 'Adquisición de mercancías', G02: 'Devoluciones, descuentos o bonificaciones', G03: 'Gastos en general',
  I08: 'Otra maquinaria y equipo', S01: 'Sin efectos fiscales', CP01: 'Pagos',
};
// SAT 이 정한 Régimen ↔ Uso 조합 중 자주 걸리는 것만(전체 표는 PAC 이 최종 검사)
const USE_REGIMES = {
  G01: ['601', '603', '606', '612', '620', '621', '622', '623', '624', '625', '626'],
  G02: ['601', '603', '606', '612', '620', '621', '622', '623', '624', '625', '626'],
  G03: ['601', '603', '606', '612', '620', '621', '622', '623', '624', '625', '626'],
  S01: null, // 모든 régimen 허용
};
export const GENERIC_RFC = 'XAXX010101000';
export const DEFAULT_USE = 'G01';

// ── 작은 도구 ─────────────────────────────────────────────────────────
export function normRfc(s) { return String(s || '').toUpperCase().replace(/[^A-Z0-9&Ñ]/g, ''); }
export function isValidRfc(s) { return /^[A-ZÑ&]{3,4}\d{6}[A-Z0-9]{3}$/.test(normRfc(s)); }
export function isZip(s) { return /^\d{5}$/.test(String(s || '').trim()); }
export function isSatCode(s) { return /^\d{8}$/.test(String(s || '').trim()); }
// PRO… = 마케팅 판촉물(판매 아님 · 정가 없이 0원으로 나감) — CFDI 품목·Clave SAT 대상에서 뺀다 (2026-12-08e)
export const isPromoCode = (code) => /^PRO/i.test(String(code == null ? '' : code).trim());
export function billableLines(lines) { return (lines || []).filter((l) => !isPromoCode(l.code)); }
// 제품코드 앞자리: 'alpha' = 첫 숫자·하이픈 앞 글자(CBKH-28 → CBKH) · 'p2' = 앞 2글자(CB)
export function codePrefix(code, mode = 'alpha') {
  const c = String(code || '').trim().toUpperCase();
  if (mode === 'p2') { const m = c.match(/^[A-Z0-9]{2}/); return m ? m[0] : ''; }
  const m = c.match(/^[A-Z]+/); return m ? m[0] : '';
}
// 붙여넣기(제품코드 또는 앞자리 → Clave SAT[, ClaveUnidad]) 적용 계획 (2026-12-08f)
//   rows: [{key, sat_code, unit?}] · products: [{id, code, sat_code, sat_unit}]
//   매칭: 제품코드 정확히 일치 > 가장 긴 앞자리(코드가 그 글자로 시작). PRO 판촉물은 제외.
//   overwrite=false 면 Clave SAT 가 이미 맞게(8자리) 들어 있는 제품은 건드리지 않는다.
export function isSatUnit(s) { return /^[A-Z0-9]{2,3}$/.test(String(s || '').trim().toUpperCase()); }
export function planSatPaste(rows, products, { overwrite = false } = {}) {
  const norm = (x) => String(x == null ? '' : x).trim().toUpperCase();
  const valid = [], invalid = [];
  const seen = new Map();
  for (const r of rows || []) {
    const key = norm(r.key); const code = String(r.sat_code == null ? '' : r.sat_code).replace(/\D/g, '');
    const unit = norm(r.unit);
    if (!key) continue;
    if (!isSatCode(code)) { invalid.push({ key, sat_code: r.sat_code, reason: 'Clave SAT 8자리 아님' }); continue; }
    if (unit && !isSatUnit(unit)) { invalid.push({ key, sat_code: code, reason: `ClaveUnidad 형식 오류: ${unit}` }); continue; }
    if (seen.has(key) && seen.get(key).sat_code !== code) { invalid.push({ key, sat_code: code, reason: `같은 코드가 다른 값(${seen.get(key).sat_code})으로 두 번 있음` }); continue; }
    const row = { key, sat_code: code, unit: unit || null, exact: 0, prefix: 0, change: 0, same: 0, kept: 0 };
    seen.set(key, row); if (valid.indexOf(row) < 0 && !valid.some((v) => v.key === key)) valid.push(row);
  }
  const byKey = new Map(valid.map((r) => [r.key, r]));
  const prefixes = [...valid].sort((a, b) => b.key.length - a.key.length);
  const changes = [];
  let promoSkipped = 0;
  for (const p of products || []) {
    const c = norm(p.code); if (!c) continue;
    let row = byKey.get(c), how = 'exact';
    if (!row) { row = prefixes.find((r) => c.startsWith(r.key)); how = 'prefix'; }
    if (!row) continue;
    if (isPromoCode(c)) { promoSkipped++; continue; }
    row[how]++;
    const cur = String(p.sat_code || '').trim();
    const curUnit = norm(p.sat_unit);
    const unitChange = row.unit && row.unit !== curUnit;
    if (cur === row.sat_code && !unitChange) { row.same++; continue; }
    if (isSatCode(cur) && cur !== row.sat_code && !overwrite) { row.kept++; continue; }
    row.change++;
    changes.push({ id: Number(p.id), code: p.code, from: cur || null, to: row.sat_code, unit: row.unit, by: row.key });
  }
  const unmatched = valid.filter((r) => r.exact + r.prefix === 0).map((r) => r.key);
  return { rows: valid, invalid, unmatched, changes, promoSkipped };
}

// 같은 앞자리 제품의 Clave SAT 로 빈 칸 채우기 계획 — 먼저 'alpha' 앞자리, 없으면 앞 2글자
//   products: [{id, code, name, sat_code}] (PRO 포함돼 있어도 여기서 뺀다)
export function planSatCodes(products) {
  const list = (products || []).filter((p) => !isPromoCode(p.code));
  const src = { alpha: new Map(), p2: new Map() };
  for (const p of list) {
    if (!isSatCode(p.sat_code)) continue;
    for (const mode of ['alpha', 'p2']) {
      const k = codePrefix(p.code, mode); if (!k) continue;
      const m = src[mode].get(k) || new Map();
      m.set(p.sat_code.trim(), (m.get(p.sat_code.trim()) || 0) + 1);
      src[mode].set(k, m);
    }
  }
  const dist = (m) => [...m.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([sat_code, n]) => ({ sat_code, n }));
  const groups = new Map();
  for (const p of list) {
    if (isSatCode(p.sat_code)) continue;
    let basis = 'none', prefix = codePrefix(p.code, 'alpha') || codePrefix(p.code, 'p2') || '(기타)', d = [];
    const a = codePrefix(p.code, 'alpha'), b = codePrefix(p.code, 'p2');
    if (a && src.alpha.has(a)) { basis = 'alpha'; prefix = a; d = dist(src.alpha.get(a)); }
    else if (b && src.p2.has(b)) { basis = 'p2'; prefix = b; d = dist(src.p2.get(b)); }
    const key = `${basis}:${prefix}`;
    const g = groups.get(key) || { key, basis, prefix, sources: d, suggested: d.length ? d[0].sat_code : '', conflict: d.length > 1, products: [] };
    g.products.push({ id: Number(p.id), code: p.code, name: p.name || '' });
    groups.set(key, g);
  }
  return [...groups.values()].sort((x, y) => (x.basis === 'none') - (y.basis === 'none') || y.products.length - x.products.length || x.prefix.localeCompare(y.prefix));
}
export function cleanName(s) { return String(s || '').toUpperCase().replace(/\s+/g, ' ').trim(); }
// 회사 형태(S.A. DE C.V. 등)가 붙어 있으면 SAT 등록명과 달라 타임브라도가 거부된다 — 점검에서 경고
export function hasCompanySuffix(name) {
  return /(\bS\.?\s*A\.?(\s*P\.?\s*I\.?)?\s*(DE\s*C\.?\s*V\.?)?|\bS\.?\s*DE\s*R\.?\s*L\.?(\s*DE\s*C\.?\s*V\.?)?|\bS\.?\s*A\.?\s*S\.?)\s*$/i.test(String(name || '').trim());
}
// 멕시코시티 현지 시각 'YYYY-MM-DDTHH:mm:ss' (CFDI Fecha)
export function cdmxStamp(d = new Date()) {
  const p = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Mexico_City', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  }).formatToParts(d).reduce((a, x) => { a[x.type] = x.value; return a; }, {});
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}`;
}
export function ymdOf(v) {
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  return String(v || '').slice(0, 10);
}
// REP 마감 = 입금 다음 달 5일
export function repDeadline(payDate) {
  const s = ymdOf(payDate); if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  let y = Number(s.slice(0, 4)), m = Number(s.slice(5, 7)) + 1;
  if (m > 12) { m = 1; y += 1; }
  return `${y}-${String(m).padStart(2, '0')}-05`;
}
export function daysBetween(fromYmd, toYmd) {
  const a = Date.parse(fromYmd + 'T00:00:00Z'), b = Date.parse(toYmd + 'T00:00:00Z');
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.round((b - a) / 86400000);
}

// ── 금액: CFDI 계산 방식(줄 Importe = 수량×단가, IVA = 줄별 Base×0.16 합계) ──────────
//   ERP 라인 금액(line_amount_mxn)을 정확히 재현하는 단가: 반올림 단가×수량이 라인금액과 다르면 6자리 단가로.
export function lineUnitPrice(line) {
  const qty = Number(line.qty), amt = r2(Number(line.line_amount_mxn));
  const unit = Number(line.unit_price);
  if (qty > 0 && r2(unit * qty) === amt) return r2(unit);
  return qty > 0 ? r6(amt / qty) : 0;
}
export function cfdiTotalsFromAmounts(amounts) {
  const subtotal = r2(amounts.reduce((s, a) => s + r2(a), 0));
  const iva = r2(amounts.reduce((s, a) => s + r2(a) * IVA_RATE, 0));
  return { subtotal, iva, total: r2(subtotal + iva) };
}

// ── 수신자 ────────────────────────────────────────────────────────────
//   RFC 없는 고객: XAXX010101000 · 616 · S01 · CP = 발행지. 이름은 고객명(「PUBLICO EN GENERAL」이면 글로벌 인보이스 규칙이 붙음).
export function recipientFor(customer, settings, opts = {}) {
  const rfc = normRfc(customer.rfc);
  const generic = !rfc || rfc === GENERIC_RFC;
  if (generic) {
    let name = cleanName(customer.fiscal_name || customer.name);
    if (!name || name === 'PUBLICO EN GENERAL') name = cleanName(customer.name) || 'CLIENTE';
    return {
      generic: true,
      recipient: { tin: GENERIC_RFC, legalName: name, taxRegimeCode: '616', cfdiUseCode: opts.use === 'CP01' ? 'CP01' : 'S01', zipCode: String(settings.expedition_zip || '').trim(), email: customer.cfdi_email || undefined },
    };
  }
  return {
    generic: false,
    recipient: {
      tin: rfc,
      legalName: cleanName(customer.fiscal_name),
      taxRegimeCode: String(customer.tax_regime || '').trim(),
      cfdiUseCode: opts.use || String(customer.cfdi_use || DEFAULT_USE).trim() || DEFAULT_USE,
      zipCode: String(customer.fiscal_zip || '').trim(),
      email: customer.cfdi_email || undefined,
    },
  };
}

// 수신자 세무정보 점검(공통) — 반환: 점검 목록
export function recipientChecks(customer, settings, use) {
  const out = [];
  const { generic, recipient } = recipientFor(customer, settings, { use });
  if (generic) {
    out.push({ key: 'rfc', ok: true, level: 'warn', msg: `고객 RFC 없음 → ${GENERIC_RFC} · 616 · S01 (일반 대중용) 로 발행` });
    out.push({ key: 'zip', ok: isZip(recipient.zipCode), level: 'error', msg: isZip(recipient.zipCode) ? `CP = 발행지 ${recipient.zipCode}` : 'CFDI 설정에 발행지 CP 가 없습니다' });
    return out;
  }
  out.push({ key: 'rfc', ok: isValidRfc(recipient.tin), level: 'error', msg: isValidRfc(recipient.tin) ? `RFC ${recipient.tin}` : `RFC 형식이 올바르지 않습니다: ${customer.rfc || '(없음)'}` });
  out.push({ key: 'name', ok: !!recipient.legalName, level: 'error', msg: recipient.legalName ? `Razón social ${recipient.legalName}` : 'Razón social(SAT 등록명)이 비어 있습니다 — 고객 세무정보에서 입력' });
  if (recipient.legalName && hasCompanySuffix(recipient.legalName)) {
    out.push({ key: 'name_suffix', ok: true, level: 'warn', msg: 'Razón social 끝에 회사 형태(S.A. DE C.V. 등)가 붙어 있습니다 — Constancia 의 이름과 다르면 SAT 가 거부합니다' });
  }
  out.push({ key: 'regime', ok: !!TAX_REGIMES[recipient.taxRegimeCode] || /^\d{3}$/.test(recipient.taxRegimeCode), level: 'error', msg: recipient.taxRegimeCode ? `Régimen ${recipient.taxRegimeCode} ${TAX_REGIMES[recipient.taxRegimeCode] || ''}`.trim() : 'Régimen fiscal 이 비어 있습니다' });
  out.push({ key: 'zip', ok: isZip(recipient.zipCode), level: 'error', msg: isZip(recipient.zipCode) ? `CP fiscal ${recipient.zipCode}` : 'CP fiscal(5자리)이 비어 있거나 형식이 틀렸습니다' });
  const allowed = USE_REGIMES[recipient.cfdiUseCode];
  if (recipient.cfdiUseCode !== 'CP01' && allowed && recipient.taxRegimeCode && !allowed.includes(recipient.taxRegimeCode)) {
    out.push({ key: 'use', ok: false, level: 'error', msg: `Uso ${recipient.cfdiUseCode} 는 Régimen ${recipient.taxRegimeCode} 에 쓸 수 없습니다` });
  } else {
    out.push({ key: 'use', ok: true, level: 'info', msg: `Uso CFDI ${recipient.cfdiUseCode} ${CFDI_USES[recipient.cfdiUseCode] || ''}`.trim() });
  }
  return out;
}

export function settingsChecks(settings, env) {
  const out = [];
  out.push({ key: 'issuer', ok: !!settings.issuer_id, level: 'error', msg: settings.issuer_id ? `발행자 ${settings.issuer_name || ''} ${settings.issuer_rfc || ''}`.trim() : 'CFDI 설정에서 FiscalAPI 발행자를 고르지 않았습니다' });
  out.push({ key: 'expzip', ok: isZip(settings.expedition_zip), level: 'error', msg: isZip(settings.expedition_zip) ? `발행지 CP ${settings.expedition_zip}` : 'CFDI 설정에 발행지 CP(몬테레이 본사)가 없습니다' });
  out.push({ key: 'env', ok: true, level: env === 'live' ? 'warn' : 'info', msg: env === 'live' ? '운영 환경 — SAT 에 실제로 신고됩니다' : '테스트 환경 — SAT 에 신고되지 않는 연습 발행' });
  return out;
}

export function summarize(checks) {
  const blocking = checks.filter((c) => !c.ok && c.level === 'error');
  return { checks, blocking: blocking.length > 0, errors: blocking.map((c) => c.msg) };
}

// ── Ingreso(판매) ──────────────────────────────────────────────────────
//   method: 'PPD'|'PUE' · form: c_FormaPago (PPD 면 99 강제)
export function ingresoChecks({ invoice, lines, customer, settings, env, method, form, use, active }) {
  const checks = [...settingsChecks(settings, env)];
  if (active) checks.push({ key: 'active', ok: false, level: 'error', msg: `이미 발행된 CFDI 가 있습니다 (${active.serie || ''}-${active.folio || ''} · ${active.status})` });
  if (invoice.status !== 'posted') checks.push({ key: 'status', ok: false, level: 'error', msg: `매출 상태가 「${invoice.status}」입니다 — 정상(posted) 매출만 발행` });
  checks.push(...recipientChecks(customer, settings, use));
  const promo = (lines || []).filter((l) => isPromoCode(l.code));
  const promoPaid = promo.filter((l) => r2(Number(l.line_amount_mxn)) !== 0);
  if (promoPaid.length) checks.push({ key: 'promo_paid', ok: false, level: 'error', msg: `판촉물(PRO) 줄에 금액이 있습니다: ${promoPaid.map((l) => l.code).join(', ')} — PRO 는 0원이어야 CFDI 에서 뺄 수 있습니다` });
  else if (promo.length) checks.push({ key: 'promo', ok: true, level: 'info', msg: `판촉물(PRO) ${promo.length}줄은 판매가 아니라 CFDI 품목에서 뺍니다` });
  lines = billableLines(lines);
  if (!lines.length) checks.push({ key: 'lines', ok: false, level: 'error', msg: '판매 품목이 없습니다(PRO 판촉물만 있는 매출은 발행 대상 아님)' });
  const noCode = lines.filter((l) => !isSatCode(l.sat_code));
  checks.push({ key: 'satcode', ok: noCode.length === 0, level: 'error',
    msg: noCode.length ? `Clave SAT(8자리) 없는 제품 ${noCode.length}개: ${noCode.slice(0, 6).map((l) => l.code).join(', ')}${noCode.length > 6 ? '…' : ''} — 제품마스터에서 입력` : `품목 ${lines.length}줄 모두 Clave SAT 있음` });
  const amounts = lines.map((l) => Number(l.line_amount_mxn));
  const t = cfdiTotalsFromAmounts(amounts);
  const erpSub = r2(Number(invoice.subtotal_mxn)), erpIva = r2(Number(invoice.iva_mxn)), erpTot = r2(Number(invoice.total_mxn));
  const same = t.subtotal === erpSub && t.iva === erpIva && t.total === erpTot;
  checks.push({ key: 'amount', ok: same, level: 'error',
    msg: same ? `금액 Subtotal ${t.subtotal.toFixed(2)} · IVA ${t.iva.toFixed(2)} · Total ${t.total.toFixed(2)} = ERP 총액`
      : `CFDI 계산(Subtotal ${t.subtotal.toFixed(2)} · IVA ${t.iva.toFixed(2)} · Total ${t.total.toFixed(2)}) ≠ ERP(Subtotal ${erpSub.toFixed(2)} · IVA ${erpIva.toFixed(2)} · Total ${erpTot.toFixed(2)}) — IVA 를 16%로 맞춰야 합니다(디렉터 총액 수정)` });
  if (method === 'PUE' && (!form || form === '99')) checks.push({ key: 'form', ok: false, level: 'error', msg: 'PUE(즉시결제)는 실제 결제수단(01·03·04…)을 골라야 합니다' });
  checks.push({ key: 'method', ok: true, level: 'info', msg: method === 'PPD' ? 'PPD · Forma 99 — 입금 받으면 REP 발행 필요' : `PUE · Forma ${form} ${PAYMENT_FORMS[form] || ''}` });
  return { ...summarize(checks), totals: t };
}

export function buildIngreso({ invoice, lines, customer, settings, folio, method, form, use, date, replacesUuid }) {
  const { recipient } = recipientFor(customer, settings, { use });
  const unitDefault = settings.default_unit || 'H87';
  const inv = {
    versionCode: '4.0',
    series: settings.serie_i || 'R',
    number: String(folio),
    date: date || cdmxStamp(),
    paymentFormCode: method === 'PPD' ? '99' : form,
    paymentMethodCode: method,
    currencyCode: 'MXN',
    typeCode: 'I',
    expeditionZipCode: String(settings.expedition_zip),
    exportCode: '01',
    issuer: { id: settings.issuer_id },
    recipient,
    items: billableLines(lines).map((l) => ({
      itemCode: String(l.sat_code).trim(),
      itemSku: String(l.code || '').slice(0, 100) || undefined,
      quantity: Number(l.qty),
      unitOfMeasurementCode: String(l.sat_unit || unitDefault).trim(),
      description: `${l.code || ''} ${l.name || ''}`.replace(/\s+/g, ' ').trim().slice(0, 1000) || 'Refacción automotriz',
      unitPrice: lineUnitPrice(l),
      taxObjectCode: '02',
      itemTaxes: [{ taxCode: '002', taxTypeCode: 'Tasa', taxRate: '0.160000', taxFlagCode: 'T' }],
    })),
  };
  if (method === 'PPD' && invoice.credit_days) inv.paymentConditions = `Crédito ${Number(invoice.credit_days)} días`;
  if (replacesUuid) inv.relatedInvoices = [{ relationshipTypeCode: '04', uuid: replacesUuid }];
  return JSON.parse(JSON.stringify(inv));   // undefined 제거
}

// ── Egreso(Nota de crédito) ────────────────────────────────────────────
export function egresoChecks({ nc, related, customer, settings, env, form, active }) {
  const checks = [...settingsChecks(settings, env)];
  if (active) checks.push({ key: 'active', ok: false, level: 'error', msg: `이미 발행된 Egreso 가 있습니다 (${active.serie || ''}-${active.folio || ''} · ${active.status})` });
  if (!['approved', 'applied'].includes(nc.status)) checks.push({ key: 'nc_status', ok: false, level: 'error', msg: `NC 상태 「${nc.status}」 — 디렉터 승인(approved/applied)된 NC 만 발행` });
  if (!related) checks.push({ key: 'related', ok: false, level: 'error', msg: '원 인보이스가 ERP 에서 SAT 발행(Vigente)되지 않았습니다 — Contpaqi 발행분의 NC 는 Contpaqi 에서' });
  else checks.push({ key: 'related', ok: true, level: 'info', msg: `관련 CFDI ${related.serie || ''}-${related.folio || ''} (01 Nota de crédito)` });
  checks.push(...recipientChecks(customer, settings, 'G02'));
  const base = r2(Number(nc.base_mxn)), iva = r2(Number(nc.iva_mxn)), tot = r2(Number(nc.total_mxn));
  const t = cfdiTotalsFromAmounts([base]);
  const same = t.iva === iva && t.total === tot;
  checks.push({ key: 'amount', ok: same, level: 'error', msg: same ? `금액 Base ${base.toFixed(2)} · IVA ${iva.toFixed(2)} · Total ${tot.toFixed(2)}` : `NC IVA/총액(${iva.toFixed(2)}/${tot.toFixed(2)})이 Base×16%(${t.iva.toFixed(2)}/${t.total.toFixed(2)})와 다릅니다` });
  if (related && tot > r2(Number(related.total_mxn)) + 0.001) checks.push({ key: 'over', ok: false, level: 'error', msg: 'NC 금액이 원 인보이스 총액보다 큽니다' });
  if (!form || form === '99') checks.push({ key: 'form', ok: false, level: 'error', msg: 'Egreso(PUE)는 Forma 99 를 쓸 수 없습니다' });
  return { ...summarize(checks), totals: t };
}

export function buildEgreso({ nc, related, customer, settings, folio, form, date }) {
  const { recipient } = recipientFor(customer, settings, { use: 'G02' });
  const inv = {
    versionCode: '4.0',
    series: settings.serie_e || 'NC',
    number: String(folio),
    date: date || cdmxStamp(),
    paymentFormCode: form,
    paymentMethodCode: 'PUE',
    currencyCode: 'MXN',
    typeCode: 'E',
    expeditionZipCode: String(settings.expedition_zip),
    exportCode: '01',
    issuer: { id: settings.issuer_id },
    recipient,
    relatedInvoices: [{ relationshipTypeCode: '01', uuid: related.uuid }],
    items: [{
      itemCode: settings.nc_item_code || '84111506',
      quantity: 1,
      unitOfMeasurementCode: 'ACT',
      description: String(nc.concepto || 'Descuento').replace(/\s+/g, ' ').trim().slice(0, 1000),
      unitPrice: r2(Number(nc.base_mxn)),
      taxObjectCode: '02',
      itemTaxes: [{ taxCode: '002', taxTypeCode: 'Tasa', taxRate: '0.160000', taxFlagCode: 'T' }],
    }],
  };
  return JSON.parse(JSON.stringify(inv));
}

// ── REP (Pago 2.0) ─────────────────────────────────────────────────────
//   allocations: [{ id, invoice_id, amount }]  (kind='cash' 만, 이 입금의 아직 REP 안 된 것)
//   invoiceCfdis: Map(invoice_id → { id, uuid, serie, folio, total_mxn, subtotal_mxn, payment_method, status })
//   prior: Map(invoice_cfdi_id → { count, paid })   — 유효 REP(대기·발행·취소요청) 의 이전 회차·금액
//   egresos: Map(invoice_cfdi_id → 유효 Egreso 총액)
//   반환: { docs:[…], excluded:[…], amount }
export function planRep({ allocations, invoiceCfdis, prior, egresos, skip = new Map() }) {
  const byInv = new Map();
  for (const a of allocations) {
    const k = Number(a.invoice_id);
    const g = byInv.get(k) || { invoice_id: k, amount: 0, allocation_ids: [] };
    g.amount = r2(g.amount + Number(a.amount));
    g.allocation_ids.push(Number(a.id));
    byInv.set(k, g);
  }
  const docs = [], excluded = [];
  for (const g of byInv.values()) {
    if (skip.has(g.invoice_id)) { excluded.push({ ...g, reason: skip.get(g.invoice_id) }); continue; }
    const ic = invoiceCfdis.get(g.invoice_id);
    if (!ic) { excluded.push({ ...g, reason: 'CFDI 가 연결되지 않은 매출 — 인보이스 내역 (SAT) › 발행분 연결에서 연결한 뒤 REP' }); continue; }
    if (ic.status !== 'stamped') { excluded.push({ ...g, reason: `인보이스 CFDI 상태 ${ic.status}` }); continue; }
    if (ic.payment_method !== 'PPD') { excluded.push({ ...g, reason: 'PUE 인보이스 — REP 불필요' }); continue; }
    const pr = prior.get(Number(ic.id)) || { count: 0, paid: 0 };
    const eg = r2(Number(egresos.get(Number(ic.id)) || 0));
    // Contpaqi 발행분: 그쪽 마지막 REP 의 잔액(ImpSaldoInsoluto)에서 ERP REP 만큼 뺌
    const prev = pr.base != null ? r2(Number(pr.base) - Number(pr.paid) - eg) : r2(Number(ic.total_mxn) - Number(pr.paid) - eg);
    let amount = g.amount;
    let note = null;
    if (amount > prev) {
      if (r2(amount - prev) <= 0.02) { note = `ERP 반제 ${amount.toFixed(2)} → CFDI 잔액 ${prev.toFixed(2)} 로 맞춤(반올림 차이)`; amount = prev; }
      else { excluded.push({ ...g, reason: `반제 금액 ${amount.toFixed(2)} 이 CFDI 잔액 ${prev.toFixed(2)} 보다 큽니다` }); continue; }
    }
    if (!(amount > 0)) { excluded.push({ ...g, reason: '금액 0' }); continue; }
    docs.push({
      invoice_id: g.invoice_id, invoice_cfdi_id: Number(ic.id), uuid: ic.uuid, serie: ic.serie, folio: ic.folio,
      subtotal: r2(Number(ic.subtotal_mxn)), allocation_ids: g.allocation_ids,
      partiality: Number(pr.count) + 1, prev_balance: prev, amount, remaining: r2(prev - amount), note,
    });
  }
  return { docs, excluded, amount: r2(docs.reduce((s, d) => s + d.amount, 0)) };
}

// ── REP 은행 정보 (2026-12-15) ─────────────────────────────────────────
// CLABE 앞 3자리 → 은행 (이름 · RFC) — RFC 는 SAT 「RfcEmisorCta…」 에 쓰는 은행 RFC
export const BANKS = {
  '002': ['Banamex', 'BNM840515VB1'], '012': ['BBVA México', 'BBA830831LJ2'], '014': ['Santander', 'BSM970519DU8'],
  '021': ['HSBC', 'HMI950125KG8'], '036': ['Inbursa', 'BII931004P61'], '044': ['Scotiabank', 'SIN9412025I4'],
  '058': ['Banregio', 'BRM940216EQ6'], '072': ['Banorte', 'BMN930209927'], '127': ['Banco Azteca', 'BAI0205236Y8'],
};
export function bankFromAccount(acc) {
  const d = String(acc || '').replace(/\D/g, '');
  if (d.length !== 18) return null;
  const b = BANKS[d.slice(0, 3)];
  return b ? { code: d.slice(0, 3), name: b[0], rfc: b[1] } : { code: d.slice(0, 3), name: null, rfc: null };
}
// SAT Pagos 2.0: 은행 정보가 허용되는 결제수단 · 계좌 자릿수 (c_FormaPago 패턴)
const ORD_LEN = { '02': [11, 18], '03': [10, 16, 18], '04': [16], '05': [10, 11, 15, 16, 18], '06': [10], '28': [16], '29': [15, 16] };
const BEN_LEN = { '02': [10, 11, 15, 16, 18], '03': [10, 18], '04': [10, 11, 15, 16, 18], '05': [10, 11, 15, 16, 18], '28': [10, 11, 15, 16, 18], '29': [10, 11, 15, 16, 18] };
const RFC_RE = /^[A-ZÑ&]{3}[0-9]{6}[A-Z0-9]{3}$/;
export const BANK_FORMS = Object.keys(ORD_LEN);
// 보낼 은행 필드만 고른다 — 규칙에 안 맞는 값은 빼고(발행 실패 대신) 경고로 알린다
export function repBankFields(form, bank = {}) {
  const out = {}, warns = [];
  if (!ORD_LEN[form]) return { fields: out, warns, allowed: false };
  const digits = (v) => String(v || '').replace(/[\s-]/g, '');
  const sa = digits(bank.src_account), sr = String(bank.src_bank_rfc || '').trim().toUpperCase();
  if (sa) {
    if (/^\d+$/.test(sa) && ORD_LEN[form].includes(sa.length)) out.sourceBankAccount = sa;
    else warns.push(`보낸 계좌 ${sa} — 결제수단 ${form} 은 숫자 ${ORD_LEN[form].join('·')}자리여야 해서 빼고 보냅니다`);
  }
  if (sr) {
    if (RFC_RE.test(sr) || sr === 'XEXX010101000') out.sourceBankTin = sr;
    else warns.push(`보낸 은행 RFC ${sr} 형식이 맞지 않아 빼고 보냅니다`);
  }
  if (out.sourceBankTin === 'XEXX010101000' && bank.foreign_bank) out.foreignBankName = String(bank.foreign_bank).slice(0, 300);
  if (BEN_LEN[form]) {
    const ta = digits(bank.dst_account), tr = String(bank.dst_bank_rfc || '').trim().toUpperCase();
    if (ta) {
      if (/^\d+$/.test(ta) && BEN_LEN[form].includes(ta.length)) out.targetBankAccount = ta;
      else warns.push(`받은 계좌 ${ta} — 결제수단 ${form} 은 숫자 ${BEN_LEN[form].join('·')}자리여야 해서 빼고 보냅니다`);
    }
    if (tr) { if (RFC_RE.test(tr)) out.targetBankTin = tr; else warns.push(`받은 은행 RFC ${tr} 형식이 맞지 않아 빼고 보냅니다`); }
  }
  const op = String(bank.operation_no || '').trim();
  if (op) out.operationNumber = op.slice(0, 100);
  return { fields: out, warns, allowed: true };
}

export function repChecks({ plan, customer, settings, env, form, payDate, bank }) {
  const checks = [...settingsChecks(settings, env)];
  checks.push(...recipientChecks(customer, settings, 'CP01'));
  checks.push({ key: 'docs', ok: plan.docs.length > 0, level: 'error', msg: plan.docs.length ? `REP 에 넣을 인보이스 ${plan.docs.length}건 · 합계 ${plan.amount.toFixed(2)}` : 'REP 에 넣을 PPD 인보이스가 없습니다' });
  for (const x of plan.excluded) checks.push({ key: 'excl', ok: true, level: 'warn', msg: `제외: 인보이스 #${x.invoice_id} ${x.amount.toFixed(2)} — ${x.reason}` });
  for (const d of plan.docs) if (d.note) checks.push({ key: 'round', ok: true, level: 'warn', msg: `${d.serie}-${d.folio}: ${d.note}` });
  if (!form || form === '99') checks.push({ key: 'form', ok: false, level: 'error', msg: 'REP 결제수단(FormaDePagoP)을 골라야 합니다 (99 불가)' });
  const dl = repDeadline(payDate);
  if (dl) checks.push({ key: 'deadline', ok: true, level: 'info', msg: `마감 ${dl} (입금 다음 달 5일)` });
  // 은행 정보(선택 항목) — 넣을 수 있는 결제수단인데 비어 있으면 안내, 형식이 틀리면 경고
  if (bank) {
    const bf = repBankFields(form, bank);
    for (const w of bf.warns) checks.push({ key: 'bank', ok: true, level: 'warn', msg: w });
    if (bf.allowed) {
      const f = bf.fields;
      checks.push({ key: 'bank', ok: true, level: f.sourceBankAccount && f.targetBankAccount ? 'error' : 'info',
        msg: `은행 정보: 보낸 ${f.sourceBankTin || '—'} ${f.sourceBankAccount || '—'} → 받은 ${f.targetBankTin || '—'} ${f.targetBankAccount || '—'}${f.operationNumber ? ' · 운영번호 ' + f.operationNumber : ''}${!f.sourceBankAccount || !f.targetBankAccount ? ' (빈 칸은 빼고 발행 · SAT 선택 항목)' : ''}` });
    } else if (bank.src_account || bank.operation_no) {
      checks.push({ key: 'bank', ok: true, level: 'info', msg: `결제수단 ${form} 은 은행 정보를 넣지 않습니다 (SAT 규칙)` });
    }
  }
  return summarize(checks);
}

export function buildPago({ plan, customer, settings, folio, form, payDate, date, bank }) {
  const { recipient } = recipientFor(customer, settings, { use: 'CP01' });
  recipient.cfdiUseCode = 'CP01';
  const inv = {
    versionCode: '4.0',
    series: settings.serie_p || 'P',
    number: String(folio),
    date: date || cdmxStamp(),
    currencyCode: 'XXX',
    typeCode: 'P',
    expeditionZipCode: String(settings.expedition_zip),
    exportCode: '01',
    issuer: { id: settings.issuer_id },
    recipient,
    items: [{ itemCode: '84111506', quantity: 1, unitOfMeasurementCode: 'ACT', description: 'Pago', unitPrice: 0, taxObjectCode: '01' }],
    // 2026-12-11 · FiscalAPI v4 는 최상위 payments 를 폐기 — 결제 정보는 complement.payment(객체 1개)에 넣는다
    //   (최상위 payments 로 보내면 「tipo P requiere complement.paid y no admite otro complemento」 400)
    complement: { payment: {
      paymentDate: `${ymdOf(payDate)}T12:00:00`,
      paymentFormCode: form,
      currencyCode: 'MXN',
      exchangeRate: 1,
      amount: plan.amount,
      ...repBankFields(form, bank || {}).fields,
      // 2026-12-11 · Contpaqi 인보이스는 Serie 가 없을 수 있다 — 빈 값("")은 SAT 규칙 위반이라 아예 빼고 보낸다(Serie·Folio 는 선택 항목)
      paidInvoices: plan.docs.map((d) => ({
        uuid: d.uuid,
        ...(String(d.serie || '').trim() ? { series: String(d.serie).trim() } : {}),
        ...(String(d.folio || '').trim() ? { number: String(d.folio).trim() } : {}),
        currencyCode: 'MXN',
        equivalence: 1,
        partialityNumber: d.partiality,
        subTotal: d.subtotal,
        previousBalance: d.prev_balance,
        paymentAmount: d.amount,
        remainingBalance: d.remaining,
        taxObjectCode: '02',
        paidInvoiceTaxes: [{ taxCode: '002', taxTypeCode: 'Tasa', taxRate: '0.160000', taxFlagCode: 'T' }],
      })),
    } },
  };
  return JSON.parse(JSON.stringify(inv));
}

// ── FiscalAPI 응답 해석 ─────────────────────────────────────────────────
export function parseStamp(data) {
  const d = data || {};
  const resp = Array.isArray(d.responses) && d.responses.length ? d.responses[d.responses.length - 1] : {};
  return {
    fiscalapiId: d.id || resp.invoiceId || null,
    uuid: (d.uuid || resp.invoiceUuid || null) && String(d.uuid || resp.invoiceUuid).toUpperCase(),
    serie: d.series || null,
    folio: d.number != null ? String(d.number) : (d.consecutive != null ? String(d.consecutive) : null),
    subtotal: d.subtotal != null ? r2(Number(d.subtotal)) : null,
    total: d.total != null ? r2(Number(d.total)) : null,
    xmlBase64: resp.invoiceBase64 || null,
  };
}

// SAT/PAC 오류 → 한국어 안내 (코드·키워드 기준, 원문은 그대로 같이 보여준다)
export function explainError(text) {
  const s = String(text || '');
  const hints = [];
  if (/CFDI40145|Nombre.*Receptor|nombre del receptor/i.test(s)) hints.push('고객 Razón social 이 SAT 등록명과 다릅니다 — Constancia 와 똑같이(회사 형태 제외)');
  if (/CFDI40147|DomicilioFiscalReceptor|domicilio fiscal/i.test(s)) hints.push('고객 CP fiscal 이 SAT 등록 주소 CP 와 다릅니다');
  if (/CFDI40157|CFDI40158|RegimenFiscalReceptor|r[ée]gimen fiscal/i.test(s)) hints.push('고객 Régimen fiscal 이 SAT 등록과 다릅니다');
  if (/CFDI40161|UsoCFDI|uso del cfdi/i.test(s)) hints.push('Uso CFDI 가 고객 Régimen 과 맞지 않습니다');
  if (/CFDI40144|RFC.*no.*lista|no se encuentra en la lista|LRFC/i.test(s)) hints.push('고객 RFC 가 SAT 명단(LRFC)에 없습니다 — RFC 확인');
  if (/ClaveProdServ|CFDI40[01]\d\d.*Clave/i.test(s)) hints.push('제품 Clave SAT(ClaveProdServ)가 SAT 카탈로그에 없습니다');
  if (/ClaveUnidad/i.test(s)) hints.push('ClaveUnidad 가 SAT 카탈로그에 없습니다');
  if (/certificad|CSD|sello/i.test(s)) hints.push('발행자 CSD 문제 — FiscalAPI 대시보드에서 인증서·비밀번호·유효기간 확인');
  if (/saldo|timbres|cr[ée]ditos|balance/i.test(s)) hints.push('FiscalAPI 타임브레 잔액 부족일 수 있습니다');
  if (/401|unauthori|api ?key|tenant/i.test(s)) hints.push('FiscalAPI 키·Tenant 를 확인하세요(관리 › 외부 서비스 키)');
  return hints;
}

// 취소 상태 해석 — POST /invoices/status 응답 { status, cancellationStatus, cancelableStatus }
export function interpretSatStatus(st) {
  const s = `${(st && st.status) || ''} ${(st && st.cancellationStatus) || ''}`.toLowerCase();
  if (/cancelad/.test(String((st && st.status) || '').toLowerCase())) return 'cancelled';
  if (/rechaz/.test(s)) return 'cancel_rejected';
  if (/proceso|pendiente|solicitud/.test(s)) return 'cancel_requested';
  if (/vigente/.test(s)) return 'stamped';
  return null;
}
