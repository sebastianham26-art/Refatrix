// ===== 월 마감 패키지 (Cierre mensual para el despacho contable) — 2026-12-15 =====
// 외부 세무회계사무소(CONTPAQi)에 매달 보내는 자료 묶음을 ERP 데이터로 만든다.
//
// 원칙(디렉터 결정 2026-12-15):
//   · 회계사무소는 Refatrix 만 기장 → ERP 자금 데이터만 담는다.
//   · **현금(금고) 계좌와 불공제 계좌는 통째로 뺀다.** 판정은 기존 규칙과 같다(permissions.isSecretAccount):
//       non_deductible 플래그 · 자금일보 제외(treasury_exclude) · 이름/유형에 금고·caja·efectivo·현금·cash·불공제·no deduc.
//     그 계좌의 거래·첨부·잔액은 어떤 시트에도, 어떤 파일에도 들어가지 않는다.
//     포함 계좌 ↔ 제외 계좌 이체는 은행 명세서에 찍히므로 은행 쪽 한 줄만 남기고,
//     상대편은 「Efectivo」/「Cuenta no incluida」로만 적는다(계좌 이름은 내보내지 않음).
//     제외 계좌 거래에 붙은 받은 CFDI 도 「CFDI recibidos」에서 뺀다.
//   · 실적(actual)·승인된 거래만. 예정·미승인은 「Pendientes」 목록에만(금액 미포함 안내).
//   · CONTPAQi 계정 번호는 제안값(2026 백업 분석) — 회계사무소가 확인 후 기장.
import { signedAccAmtSql } from './accAmount.js';
import { CASH_BOX_RE } from './treasuryDaily.js';
import { SAT_TAX_TYPES, LOAN_KINDS } from './txnMove.js';

const r2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const num = (v) => (v == null || v === '' ? null : Number(v));
export const YM_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

export function monthRange(ym) {
  if (!YM_RE.test(String(ym || ''))) return null;
  const [y, m] = ym.split('-').map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { from: `${ym}-01`, to: `${ym}-${String(last).padStart(2, '0')}` };
}

// ── 계좌 범위 ─────────────────────────────────────────────
const NON_DEDUC_RE = /불공제|no\s*deduc/i;
// → { included, reason: 'auto' | 'efectivo' | 'no_deducible' | 'excluida' }
export function closeScopeOf(a) {
  const label = `${a.name || ''} ${a.type || ''}`;
  if (a.non_deductible === true || NON_DEDUC_RE.test(label)) return { included: false, reason: 'no_deducible' };
  if (CASH_BOX_RE.test(label)) return { included: false, reason: 'efectivo' };
  if (a.treasury_exclude === true) return { included: false, reason: 'excluida' };
  return { included: true, reason: 'auto' };
}
export const EXCLUDE_KO = { efectivo: '현금(금고) 계좌', no_deducible: '불공제 계좌', excluida: '자금일보 제외 계좌(불공제 취급)' };

// ── 분류 ─────────────────────────────────────────────────
export const CAT_ES = {
  '4010': 'Venta de producto', '4020': 'Otros ingresos', '2030': 'Anticipo de cliente', '4030': 'Utilidad cambiaria',
  '5010': 'Compra de mercancía', '5020': 'Diferencia costo de importación', '5030': 'Gastos aduanales y de importación',
  '5040': 'Flete de importación', '6010': 'Nómina', '6011': 'Cuotas IMSS · INFONAVIT', '6020': 'Arrendamiento',
  '6030': 'Comisiones y servicios', '6031': 'Comisión bancaria', '6040': 'Impuestos y derechos', '6050': 'Consumibles',
  '6060': 'Mantenimiento', '6070': 'Publicidad / marketing', '6080': 'Software y TI', '6090': 'Viáticos y transporte',
  '6100': 'Honorarios profesionales', '6110': 'Prestaciones al personal', '6120': 'Equipo menor', '6130': 'Gastos varios',
  '6140': 'Atenciones a clientes', '6150': 'Investigación y desarrollo', '6160': 'Flete de ventas', '7010': 'Intereses pagados',
  '7020': 'Pérdida cambiaria', '7030': 'Recargos y actualizaciones', '2010': 'Préstamo recibido', '3010': 'Capital social',
  '1310': 'Préstamo otorgado', '2050': 'Pago de impuestos SAT', '1210': 'Mobiliario y equipo', '9010': 'Traspaso entre cuentas / divisas',
};
export const SAT_ES = {
  total: 'Impuestos SAT (total de la declaración)', iva: 'IVA por pagar', isr_ret_sal: 'ISR retenido por salarios',
  ret_hon: 'Retenciones ISR / IVA (honorarios y arrendamiento)', isr_prov: 'ISR pago provisional', other: 'Otros impuestos SAT',
  recargos: 'Recargos y actualizaciones',
};
export const SAT_CPQ = {
  total: '2061001 IVA por Pagar / 2091001 ISR por Pagar / 2021xxx (según declaración)', iva: '2061001 IVA por Pagar',
  isr_ret_sal: '2021005 ISR Retenciones por Salarios', ret_hon: '2021003 Retención ISR Honorarios / 2021006 IVA Retenido',
  isr_prov: '1101001 ISR Provisional', other: '', recargos: '6070014 Recargos y Actualizaciones',
};
export const LOAN_ES = {
  borrow: 'Préstamo recibido', repay: 'Pago de préstamo recibido', lend: 'Préstamo otorgado',
  collect: 'Cobro de préstamo otorgado', capital: 'Aportación de capital',
};
const EXCL_CONTRA = { efectivo: 'Efectivo (caja)', no_deducible: 'Cuenta no incluida', excluida: 'Cuenta no incluida' };

// 공제 증빙(CFDI)이 있어야 하는 지출 — 급여(Nómina CFDI 별도)·IMSS·은행수수료(명세서)·세금·이체·차입은 제외
export function needsCfdi(t) {
  if (t.direction !== 'out' || (t.move_type && t.move_type !== 'general')) return false;
  const c = String(t.category_code || '');
  if (['6010', '6011', '6031', '7020', '7030', '6040'].includes(c)) return false;
  return /^5/.test(c) || /^6/.test(c) || c === '7010' || c === '1210';
}

// t: 거래 행(+ctx 필드) → 패키지 한 줄에 필요한 분류 정보
export function classifyRow(t, ctx) {
  const meta = t.move_meta || {};
  const catCpq = (ctx.catCuenta && ctx.catCuenta.get(String(t.category_code))) || '';
  const out = { clas: '', poliza: t.direction === 'in' ? 'Ingresos' : 'Egresos', cuenta: catCpq, contra: '', tercero: t.tercero || '' };
  if (t.move_type === 'transfer') {
    const mate = t.mate || null;
    const mateAcc = mate ? ctx.accById.get(Number(mate.account_id)) : null;
    out.clas = meta.fx ? (t.currency === 'USD'
      ? (t.direction === 'out' ? 'Venta de divisas (USD → MXN)' : 'Compra de divisas (MXN → USD)')
      : (t.direction === 'out' ? 'Compra de divisas (MXN → USD)' : 'Venta de divisas (USD → MXN)'))
      : 'Traspaso entre cuentas';
    out.poliza = meta.fx ? 'Egresos' : 'Diario';
    if (mateAcc && !mateAcc.included) {
      out.contra = EXCL_CONTRA[mateAcc.reason] || 'Cuenta no incluida';
      out.clas = mateAcc.reason === 'efectivo' ? (t.direction === 'out' ? 'Retiro en efectivo' : 'Depósito en efectivo') : out.clas;
      out.cuenta = mateAcc.reason === 'efectivo' ? '1011001 Caja (por confirmar)' : '';
      out.excluded_mate = true;
    } else if (mateAcc) {
      out.contra = mateAcc.name;
      out.cuenta = mateAcc.contpaqi_cuenta || '';
    }
    if (meta.fx && meta.bank_rate) out.nota = `TC banco ${meta.bank_rate}` + (meta.erp_rate ? ` · TC ERP ${meta.erp_rate}` : '');
    return out;
  }
  if (t.move_type === 'sat') {
    const tt = meta.tax_type || 'total';
    out.clas = tt === 'recargos' ? 'Recargos SAT' : `Pago SAT — ${SAT_ES[tt] || SAT_ES.total}`;
    out.cuenta = SAT_CPQ[tt] != null && SAT_CPQ[tt] !== '' ? SAT_CPQ[tt] : catCpq;
    out.tercero = 'SAT';
    if (meta.period) out.nota = `Periodo ${meta.period}`;
    return out;
  }
  if (t.move_type === 'loan') {
    out.clas = LOAN_ES[meta.loan_kind] || 'Préstamo / capital';
    out.tercero = meta.counterparty || out.tercero;
    out.poliza = 'Diario';
    return out;
  }
  const c = String(t.category_code || '');
  if (!c) { out.clas = 'Sin clasificar'; return out; }
  if (c === '4010') out.clas = 'Cobro a cliente';
  else if (c === '2030') out.clas = 'Anticipo de cliente';
  else if (c === '6010') { out.clas = 'Pago de nómina'; if (meta.week) out.nota = `Semana ${meta.week}`; }
  else if (c === '6011') {
    out.clas = 'Pago IMSS · INFONAVIT';
    const p = [meta.period ? `Periodo ${meta.period}` : '', meta.imss != null ? `IMSS ${meta.imss}` : '', meta.rcv != null ? `RCV ${meta.rcv}` : '', meta.infonavit != null ? `INFONAVIT ${meta.infonavit}` : ''].filter(Boolean);
    if (p.length) out.nota = p.join(' · ');
  } else if (c === '6031') { out.clas = 'Comisión bancaria'; if (meta.iva != null) out.nota = `IVA ${meta.iva}`; }
  else if (c === '2010' || c === '3010' || c === '1310') { out.clas = CAT_ES[c]; out.poliza = 'Diario'; }
  else if (c === '2050') out.clas = 'Pago SAT';
  else if (/^5/.test(c)) out.clas = 'Compra / importación';
  else if (/^4/.test(c)) out.clas = 'Ingreso';
  else out.clas = 'Gasto';
  return out;
}

// ── 데이터 모으기 ─────────────────────────────────────────
// q(sql,args) → {rows}. opts.rateOn(dateStr) → {rate,date,source} | null (월말 USD 재평가용)
export async function collectMonth(q, ym, opts = {}) {
  const rg = monthRange(ym);
  if (!rg) throw Object.assign(new Error('bad_month'), { code: 'bad_month' });
  const { from, to } = rg;

  const accRows = (await q(
    `SELECT a.id, a.name, a.type, a.currency, a.non_deductible, a.treasury_exclude, a.disabled, a.contpaqi_cuenta,
            a.open_balance
              + COALESCE(SUM(${signedAccAmtSql('t', 'a')}) FILTER (WHERE t.txn_date < $1::date), 0) AS bal_open,
            a.open_balance
              + COALESCE(SUM(${signedAccAmtSql('t', 'a')}) FILTER (WHERE t.txn_date <= $2::date), 0) AS bal_close,
            COUNT(t.id) FILTER (WHERE t.txn_date BETWEEN $1::date AND $2::date) AS n_month
       FROM accounts a
       LEFT JOIN transactions t ON t.account_id=a.id AND t.status='actual' AND t.approved=true AND t.deleted_at IS NULL
      WHERE a.deleted_at IS NULL
      GROUP BY a.id ORDER BY a.id`, [from, to])).rows;
  const accounts = accRows.map((a) => ({
    id: Number(a.id), name: a.name, type: a.type || null, currency: a.currency || 'MXN',
    disabled: a.disabled === true, contpaqi_cuenta: a.contpaqi_cuenta || '',
    open: r2(a.bal_open), close: r2(a.bal_close), n_month: Number(a.n_month || 0),
    ...closeScopeOf(a),
  }));
  const accById = new Map(accounts.map((a) => [a.id, a]));
  const incIds = accounts.filter((a) => a.included).map((a) => a.id);
  const excIds = accounts.filter((a) => !a.included).map((a) => a.id);

  const cats = (await q(`SELECT code, name, group_name, contpaqi_cuenta FROM categories ORDER BY sort_order, code`)).rows;
  const catCuenta = new Map(cats.map((c) => [String(c.code), c.contpaqi_cuenta || '']));

  const TXN_COLS = `t.id, t.account_id, to_char(t.txn_date,'YYYY-MM-DD') AS txn_date, t.direction, t.amount, t.currency,
              t.fx_rate, t.amount_mxn, t.category_code, t.status, t.approved, t.memo, t.receipt_no, t.sales_invoice_id,
              t.customer_id, t.move_type, t.move_group_id, t.move_meta, t.plan_amount,
              COALESCE(c.name, fc.name, rr.name) AS tercero, si.sat_no, si.folio_no`;
  const TXN_JOINS = `LEFT JOIN sales_invoices si ON si.id=t.sales_invoice_id
         LEFT JOIN customers c ON c.id=si.customer_id
         LEFT JOIN customers fc ON fc.id=t.customer_id
         LEFT JOIN recurring_rules rr ON rr.id=t.recurring_rule_id`;
  const txns = incIds.length ? (await q(
    `SELECT ${TXN_COLS} FROM transactions t ${TXN_JOINS}
      WHERE t.deleted_at IS NULL AND t.status='actual' AND t.approved=true
        AND t.account_id = ANY($1::bigint[]) AND t.txn_date BETWEEN $2::date AND $3::date
      ORDER BY t.txn_date, t.account_id, t.id`, [incIds, from, to])).rows : [];
  // 예정·미승인(포함 계좌 · 계좌 미지정 예정 포함) — 안내용
  const pend = (await q(
    `SELECT ${TXN_COLS} FROM transactions t ${TXN_JOINS}
      WHERE t.deleted_at IS NULL
        AND (t.account_id IS NULL OR t.account_id = ANY($1::bigint[]))
        AND ((t.status='plan' AND COALESCE(t.plan_date, t.txn_date) BETWEEN $2::date AND $3::date)
          OR (t.status='actual' AND t.approved IS NOT TRUE AND t.txn_date BETWEEN $2::date AND $3::date))
      ORDER BY t.txn_date, t.id`, [incIds, from, to])).rows;

  const ids = txns.map((t) => Number(t.id));
  // 이체 짝
  const groups = [...new Set(txns.filter((t) => t.move_group_id != null).map((t) => Number(t.move_group_id)))];
  const mates = groups.length ? (await q(
    `SELECT id, account_id, move_group_id FROM transactions WHERE deleted_at IS NULL AND move_group_id = ANY($1::bigint[])`,
    [groups])).rows : [];
  // 증빙: 거래 첨부 · 전자결재(지급 연결) 첨부 · 매출 인보이스/REP CFDI
  const tFiles = ids.length ? (await q(
    `SELECT id, transaction_id, file_name, mime_type FROM transaction_files WHERE transaction_id = ANY($1::bigint[]) ORDER BY id`, [ids])).rows : [];
  const apLinks = ids.length ? (await q(
    `SELECT p.txn_id, d.id AS doc_id, d.doc_no, d.vendor, d.title
       FROM approval_payments p JOIN approval_documents d ON d.id=p.document_id
      WHERE p.txn_id = ANY($1::bigint[]) AND d.deleted_at IS NULL`, [ids])).rows : [];
  const docIds = [...new Set(apLinks.map((l) => Number(l.doc_id)))];
  const aFiles = docIds.length ? (await q(
    `SELECT id, document_id, file_name, mime_type, kind, cfdi_uuid, cfdi_rfc, cfdi_total
       FROM approval_files WHERE document_id = ANY($1::bigint[]) AND voided_at IS NULL ORDER BY id`, [docIds])).rows : [];
  const allocs = ids.length ? (await q(
    `SELECT txn_id, invoice_id, payment_id FROM sales_payment_allocations WHERE txn_id = ANY($1::bigint[])`, [ids])).rows : [];
  const invIds = [...new Set([...txns.filter((t) => t.sales_invoice_id).map((t) => Number(t.sales_invoice_id)),
    ...allocs.filter((a) => a.invoice_id).map((a) => Number(a.invoice_id))])];
  const payIds = [...new Set(allocs.filter((a) => a.payment_id).map((a) => Number(a.payment_id)))];
  const salesCfdi = (invIds.length || payIds.length) ? (await q(
    `SELECT kind, uuid, serie, folio, sales_invoice_id, payment_id FROM cfdi_documents
      WHERE env='live' AND status IN ('stamped','cancel_requested') AND uuid IS NOT NULL
        AND ((kind='I' AND sales_invoice_id = ANY($1::bigint[])) OR (kind='P' AND payment_id = ANY($2::bigint[])))`,
    [invIds, payIds])).rows : [];
  const invNo = invIds.length ? new Map((await q(`SELECT id, sat_no, folio_no FROM sales_invoices WHERE id = ANY($1::bigint[])`, [invIds])).rows
    .map((r) => [Number(r.id), r.folio_no || r.sat_no || ''])) : new Map();

  const ctx = { accById, catCuenta };
  const exclNames = accounts.filter((a) => !a.included).map((a) => a.name).filter((n) => n && n.trim().length >= 2);
  const fileName = (prefix, date, id, name) => `${prefix}/${date}_T${id}_${safeName(name || 'archivo')}`;
  const files = [];         // 패키지에 넣을 첨부 { kind:'tf'|'af', id, path }
  const usedPath = new Set();
  const uniq = (p) => { let x = p, k = 2; while (usedPath.has(x.toLowerCase())) { x = p.replace(/(\.[^.\/]*)?$/, (m) => `_${k}${m || ''}`); k++; } usedPath.add(x.toLowerCase()); return x; };

  const rows = txns.map((t) => {
    const id = Number(t.id);
    const row = {
      id, account_id: Number(t.account_id), txn_date: t.txn_date, direction: t.direction,
      amount: r2(t.amount), currency: t.currency || 'MXN', fx_rate: num(t.fx_rate), amount_mxn: r2(t.amount_mxn),
      category_code: t.category_code || null, memo: t.memo || '', receipt_no: t.receipt_no || '',
      move_type: t.move_type || 'general', move_group_id: t.move_group_id == null ? null : Number(t.move_group_id),
      move_meta: t.move_meta || null, tercero: t.tercero || '',
    };
    if (row.move_group_id != null) row.mate = mates.find((m) => Number(m.move_group_id) === row.move_group_id && Number(m.id) !== id) || null;
    const links = apLinks.filter((l) => Number(l.txn_id) === id);
    if (!row.tercero && links.length) row.tercero = links.map((l) => l.vendor).filter(Boolean)[0] || '';
    row.doc_nos = links.map((l) => l.doc_no).filter(Boolean);
    const uuids = new Set(); const folios = new Set(); const fl = [];
    for (const f of tFiles.filter((f) => Number(f.transaction_id) === id)) {
      const p = uniq(fileName('Comprobantes', row.txn_date, id, f.file_name)); files.push({ kind: 'tf', id: Number(f.id), path: p }); fl.push(p.split('/').pop());
    }
    for (const l of links) for (const f of aFiles.filter((f) => Number(f.document_id) === Number(l.doc_id))) {
      if (f.cfdi_uuid) uuids.add(String(f.cfdi_uuid).toUpperCase());
      const p = uniq(fileName('Comprobantes', row.txn_date, id, f.file_name)); files.push({ kind: 'af', id: Number(f.id), path: p }); fl.push(p.split('/').pop());
    }
    const myInv = new Set([t.sales_invoice_id ? Number(t.sales_invoice_id) : null, ...allocs.filter((a) => Number(a.txn_id) === id).map((a) => Number(a.invoice_id))].filter(Boolean));
    const myPay = new Set(allocs.filter((a) => Number(a.txn_id) === id && a.payment_id).map((a) => Number(a.payment_id)));
    for (const iv of myInv) if (invNo.get(iv)) folios.add(String(invNo.get(iv)));
    for (const c of salesCfdi) {
      if ((c.kind === 'I' && myInv.has(Number(c.sales_invoice_id))) || (c.kind === 'P' && myPay.has(Number(c.payment_id)))) {
        uuids.add(String(c.uuid).toUpperCase());
        if (c.kind === 'P') folios.add(`REP ${c.serie || ''}${c.folio || ''}`.trim());
      }
    }
    row.uuids = [...uuids]; row.folios = [...folios]; row.files = fl;
    row.has_customer = !!(t.sales_invoice_id || t.customer_id || myInv.size);
    Object.assign(row, { cls: classifyRow(row, ctx) });
    // 제외 계좌 이름이 적요에 남지 않게 — 그 계좌와의 이체는 적요를 분류명으로 바꾸고, 나머지는 이름만 가린다
    if (row.cls.excluded_mate) row.memo = row.cls.clas;
    else row.memo = redactNames(row.memo, exclNames);
    return row;
  });

  // CFDI 발행(ERP) · SAT 내려받은 발행분(ERP 밖 발행)
  const emitDocs = (await q(
    `SELECT d.id, d.kind, d.uuid, d.serie, d.folio, d.recipient_rfc, d.recipient_name, d.subtotal_mxn, d.iva_mxn, d.total_mxn,
            d.payment_method, d.payment_form, d.status,
            to_char(d.stamped_at AT TIME ZONE 'America/Monterrey','YYYY-MM-DD') AS fecha,
            (SELECT f.id FROM cfdi_files f WHERE f.cfdi_id=d.id AND f.file_kind='xml' ORDER BY f.id DESC LIMIT 1) AS xml_file_id
       FROM cfdi_documents d
      WHERE d.env='live' AND d.uuid IS NOT NULL AND d.status IN ('stamped','cancel_requested','cancelled','cancel_rejected')
        AND (d.stamped_at AT TIME ZONE 'America/Monterrey')::date BETWEEN $1::date AND $2::date
      ORDER BY d.stamped_at, d.id`, [from, to])).rows;
  const emitUuids = new Set(emitDocs.map((d) => String(d.uuid).toUpperCase()));
  const extEmit = (await q(
    `SELECT id, tipo AS kind, uuid, serie, folio, receiver_rfc AS recipient_rfc, receiver_name AS recipient_name,
            subtotal AS subtotal_mxn, traslados AS iva_mxn, total AS total_mxn, metodo_pago AS payment_method, forma_pago AS payment_form,
            sat_status, moneda, to_char(fecha,'YYYY-MM-DD') AS fecha, (xml IS NOT NULL) AS has_xml
       FROM cfdi_received WHERE direction='issued' AND fecha::date BETWEEN $1::date AND $2::date ORDER BY fecha, id`, [from, to])).rows
    .filter((d) => !emitUuids.has(String(d.uuid).toUpperCase()));
  const emitidos = [
    ...emitDocs.map((d) => ({ src: 'erp', id: Number(d.id), kind: d.kind, uuid: String(d.uuid).toUpperCase(), serie: d.serie || '', folio: d.folio == null ? '' : String(d.folio),
      fecha: d.fecha, rfc: d.recipient_rfc || '', nombre: d.recipient_name || '', subtotal: num(d.subtotal_mxn), iva: num(d.iva_mxn), total: num(d.total_mxn),
      metodo: d.payment_method || '', forma: d.payment_form || '', moneda: 'MXN',
      estado: d.status === 'cancelled' ? 'Cancelado' : (d.status === 'cancel_requested' ? 'Cancelación solicitada' : 'Vigente'),
      xml_id: d.xml_file_id == null ? null : Number(d.xml_file_id) })),
    ...extEmit.map((d) => ({ src: 'sat', id: Number(d.id), kind: d.kind || '', uuid: String(d.uuid).toUpperCase(), serie: d.serie || '', folio: d.folio || '',
      fecha: d.fecha, rfc: d.recipient_rfc || '', nombre: d.recipient_name || '', subtotal: num(d.subtotal_mxn), iva: num(d.iva_mxn), total: num(d.total_mxn),
      metodo: d.payment_method || '', forma: d.payment_form || '', moneda: d.moneda || 'MXN',
      estado: d.sat_status === 'cancelado' ? 'Cancelado' : 'Vigente', xml_id: d.has_xml ? Number(d.id) : null })),
  ];
  // 받은 CFDI — 제외 계좌 거래에 연결된 UUID 는 뺀다
  const exclUuids = excIds.length ? new Set((await q(
    `SELECT DISTINCT upper(f.cfdi_uuid) AS u
       FROM approval_files f JOIN approval_payments p ON p.document_id=f.document_id
       JOIN transactions t ON t.id=p.txn_id
      WHERE f.cfdi_uuid IS NOT NULL AND f.voided_at IS NULL AND t.deleted_at IS NULL AND t.account_id = ANY($1::bigint[])`,
    [excIds])).rows.map((r) => r.u)) : new Set();
  const incUuids = new Set(rows.flatMap((r) => r.uuids));
  const recAll = (await q(
    `SELECT id, uuid, issuer_rfc, issuer_name, tipo, serie, folio, to_char(fecha,'YYYY-MM-DD') AS fecha, moneda, tipo_cambio,
            subtotal, traslados, retenciones, total, metodo_pago, forma_pago, uso_cfdi, concept_summary, sat_status, (xml IS NOT NULL) AS has_xml
       FROM cfdi_received WHERE COALESCE(direction,'received')='received' AND fecha::date BETWEEN $1::date AND $2::date
      ORDER BY fecha, id`, [from, to])).rows;
  let recExcluded = 0;
  const recibidos = [];
  for (const d of recAll) {
    const u = String(d.uuid).toUpperCase();
    if (exclUuids.has(u) && !incUuids.has(u)) { recExcluded++; continue; }
    recibidos.push({ id: Number(d.id), uuid: u, rfc: d.issuer_rfc || '', nombre: d.issuer_name || '', tipo: d.tipo || '', serie: d.serie || '', folio: d.folio || '',
      fecha: d.fecha, moneda: d.moneda || 'MXN', tc: num(d.tipo_cambio), subtotal: num(d.subtotal), iva: num(d.traslados), ret: num(d.retenciones), total: num(d.total),
      metodo: d.metodo_pago || '', forma: d.forma_pago || '', uso: d.uso_cfdi || '', concepto: d.concept_summary || '',
      estado: d.sat_status === 'cancelado' ? 'Cancelado' : 'Vigente', ligado: incUuids.has(u), has_xml: d.has_xml === true });
  }
  // CFDI 파일 경로
  for (const e of emitidos) {
    if (e.xml_id == null) continue;
    const p = uniq(`CFDI_emitidos/${e.kind || 'X'}_${safeName(`${e.serie}${e.folio}`) || 'sf'}_${e.uuid}.xml`);
    files.push({ kind: e.src === 'erp' ? 'cf' : 'cr', id: e.xml_id, path: p }); e.file = p.split('/').pop();
  }
  for (const d of recibidos) {
    if (!d.has_xml) continue;
    const p = uniq(`CFDI_recibidos/${safeName(d.rfc) || 'RFC'}_${d.uuid}.xml`);
    files.push({ kind: 'cr', id: d.id, path: p }); d.file = p.split('/').pop();
  }

  // 월말 USD 재평가(참고)
  let rateEnd = null;
  if (accounts.some((a) => a.included && a.currency === 'USD') && typeof opts.rateOn === 'function') {
    try { rateEnd = await opts.rateOn(to); } catch (e) { rateEnd = null; }
  }

  for (const t of pend) t.memo = redactNames(t.memo, exclNames);
  const checks = buildChecks({ rows, pend, accounts, cats, catCuenta, emitidos });
  return { ym, from, to, accounts, cats, rows, pend, emitidos, recibidos, recExcluded, files, rateEnd, checks };
}

export function redactNames(text, names) {
  let s = String(text || '');
  for (const n of [...names].sort((a, b) => b.length - a.length)) {
    const esc = n.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    s = s.replace(new RegExp(esc, 'gi'), '(cuenta no incluida)');
  }
  return s;
}

export function safeName(s) {
  return String(s || '').normalize('NFC').replace(/[\u0000-\u001F\\\/:*?"<>|]+/g, '_').replace(/\s+/g, ' ').trim().slice(0, 90);
}

// ── 점검 목록(Pendientes) ────────────────────────────────
export function buildChecks({ rows, pend, accounts, cats, catCuenta, emitidos }) {
  const out = [];
  const add = (code, level, ko, es, items) => { if (items.length) out.push({ code, level, ko, es, count: items.length, items }); };
  const it = (t, extra) => ({ id: t.id, fecha: t.txn_date, account_id: t.account_id, direction: t.direction,
    amount: t.amount, currency: t.currency, memo: t.memo || '', extra: extra || '' });
  add('sin_cfdi', 'warn', '지출인데 CFDI·첨부가 없음', 'Egreso sin CFDI ni comprobante adjunto',
    rows.filter((t) => needsCfdi(t) && !t.uuids.length && !t.files.length).map((t) => it(t, t.cls.tercero)));
  add('sin_cliente', 'warn', '입금인데 고객이 연결 안 됨', 'Depósito de venta sin cliente identificado',
    rows.filter((t) => t.direction === 'in' && ['4010', '2030'].includes(String(t.category_code)) && !t.has_customer).map((t) => it(t)));
  add('sin_categoria', 'warn', '계정과목이 없음', 'Movimiento sin categoría',
    rows.filter((t) => !t.category_code && t.move_type === 'general').map((t) => it(t)));
  add('contra_excluida', 'info', '현금·불공제 계좌와의 이체(은행 쪽만 포함, 상대편은 「Efectivo / Cuenta no incluida」로 표시)',
    'Traspaso con efectivo o cuenta no incluida — confirmar tratamiento contable',
    rows.filter((t) => t.cls.excluded_mate).map((t) => it(t, t.cls.contra)));
  add('sin_tc', 'warn', 'USD 거래에 환율이 없음', 'Movimiento en USD sin tipo de cambio',
    rows.filter((t) => t.currency === 'USD' && !(t.fx_rate > 0)).map((t) => it(t)));
  add('no_aprobado', 'info', '미승인 실적 — 패키지에 안 들어감', 'Movimiento pendiente de aprobación (no incluido)',
    pend.filter((t) => t.status === 'actual').map((t) => it({ ...t, id: Number(t.id), amount: r2(t.amount) })));
  add('programado', 'info', '이달 예정인데 아직 실적 확정 안 됨 — 패키지에 안 들어감', 'Pago/cobro programado sin confirmar (no incluido)',
    pend.filter((t) => t.status === 'plan').map((t) => it({ ...t, id: Number(t.id), amount: r2(t.plan_amount != null ? t.plan_amount : t.amount) })));
  add('banco_sin_cuenta', 'warn', '포함 계좌에 CONTPAQi 은행 계정이 비어 있음', 'Cuenta bancaria sin cuenta CONTPAQi asignada',
    accounts.filter((a) => a.included && (a.n_month > 0 || Math.abs(a.close) > 0.005) && !a.contpaqi_cuenta)
      .map((a) => ({ id: a.id, account_id: a.id, memo: a.name, currency: a.currency, amount: a.close })));
  const usedCats = [...new Set(rows.filter((t) => t.move_type === 'general' && t.category_code).map((t) => String(t.category_code)))];
  add('cat_sin_cuenta', 'info', '쓰인 계정과목에 CONTPAQi 계정 제안값이 없음', 'Categoría sin cuenta CONTPAQi sugerida',
    usedCats.filter((c) => !catCuenta.get(c)).map((c) => ({ id: c, memo: `${c} ${CAT_ES[c] || (cats.find((x) => String(x.code) === c) || {}).name || ''}` })));
  add('emitido_sin_xml', 'warn', '발행 CFDI 인데 XML 이 ERP 에 없음', 'CFDI emitido sin XML guardado en el ERP',
    emitidos.filter((e) => e.xml_id == null).map((e) => ({ id: e.uuid, fecha: e.fecha, memo: `${e.kind} ${e.serie}${e.folio} ${e.nombre}`, amount: e.total, currency: 'MXN' })));
  return out;
}

// ── 엑셀 시트 ─────────────────────────────────────────────
const H = (v) => ({ v, s: 'h' });
const M = (v) => (v == null ? null : { v: r2(v), s: 'money' });
const MB = (v) => (v == null ? null : { v: r2(v), s: 'mb' });
const RT = (v) => (v == null || !(Number(v) > 0) ? null : { v: Number(v), s: 'rate' });
const W = (v) => ({ v, s: 'warn' });

export function buildSheets(d, meta = {}) {
  const acc = new Map(d.accounts.map((a) => [a.id, a]));
  const inc = d.accounts.filter((a) => a.included && (a.n_month > 0 || Math.abs(a.open) > 0.005 || Math.abs(a.close) > 0.005));
  const sign = (t) => (t.direction === 'in' ? 1 : -1);
  const catEs = (c) => (c ? `${c} ${CAT_ES[c] || (d.cats.find((x) => String(x.code) === String(c)) || {}).name || ''}`.trim() : '');
  const cuentaBanco = (id) => (acc.get(id) || {}).contpaqi_cuenta || '';
  const movRow = (t) => [
    t.txn_date, (acc.get(t.account_id) || {}).name || '', cuentaBanco(t.account_id),
    t.direction === 'in' ? 'Depósito' : 'Retiro', t.cls.clas, t.cls.poliza, catEs(t.category_code), t.cls.cuenta || '',
    t.cls.contra || '', t.cls.tercero || '', t.memo, t.cls.nota || '', t.currency, M(t.amount * sign(t)), RT(t.fx_rate),
    M(t.amount_mxn * sign(t)), t.uuids.join(' | '), t.folios.join(' | ') || t.receipt_no || '', t.doc_nos.join(' | '),
    t.files.join(' | '), t.move_group_id == null ? '' : `G${t.move_group_id}`, t.id,
  ];
  const MOV_H = ['Fecha', 'Cuenta bancaria (ERP)', 'Cuenta CONTPAQi banco', 'Tipo', 'Clasificación', 'Póliza sugerida', 'Categoría ERP',
    'Contrapartida CONTPAQi sugerida', 'Cuenta contraria', 'Tercero', 'Concepto (ERP)', 'Detalle', 'Moneda', 'Importe', 'TC', 'Importe MXN',
    'UUID CFDI', 'Folio / Serie', 'Aprobación (ERP)', 'Comprobantes (carpeta Comprobantes)', 'Grupo', 'ID ERP'];
  const MOV_W = [11, 24, 24, 9, 30, 10, 28, 34, 22, 26, 36, 22, 7, 14, 9, 14, 40, 16, 14, 40, 8, 8];

  const sum = (arr, f) => r2(arr.reduce((s, x) => s + f(x), 0));
  const byClas = new Map();
  for (const t of d.rows) {
    const k = `${t.cls.clas}`; const o = byClas.get(k) || { n: 0, inMxn: 0, outMxn: 0 };
    o.n++; if (t.direction === 'in') o.inMxn += t.amount_mxn; else o.outMxn += t.amount_mxn; byClas.set(k, o);
  }

  const resumen = {
    name: 'Resumen', cols: [38, 18, 18, 18, 18, 14], freeze: false, rows: [
      [{ v: `Refatrix — Cierre mensual ${d.ym}`, s: 'title' }],
      [`Periodo: ${d.from} a ${d.to}`],
      [`Generado: ${meta.generated_at || new Date().toISOString().slice(0, 16).replace('T', ' ')}${meta.by ? ' · ' + meta.by : ''}`],
      ['Fuente: ERP Refatrix. Solo movimientos reales y aprobados. Cuentas CONTPAQi = sugerencia, confirmar antes de contabilizar.'],
      ['No incluye cuentas de efectivo ni cuentas no deducibles.'],
      [],
      [H('Cuenta bancaria'), H('Cuenta CONTPAQi'), H('Moneda'), H('Saldo inicial'), H('Saldo final'), H('Movimientos')],
      ...inc.map((a) => [a.name, a.contpaqi_cuenta || W('(asignar)'), a.currency, MB(a.open), MB(a.close), { v: a.n_month, s: 'int' }]),
      [],
      [H('Clasificación'), H('Movimientos'), H('Depósitos MXN'), H('Retiros MXN')],
      ...[...byClas.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([k, o]) => [k, { v: o.n, s: 'int' }, M(o.inMxn), M(o.outMxn)]),
      [{ v: 'Total', s: 'b' }, { v: d.rows.length, s: 'int' }, MB(sum(d.rows.filter((t) => t.direction === 'in'), (t) => t.amount_mxn)),
        MB(sum(d.rows.filter((t) => t.direction === 'out'), (t) => t.amount_mxn))],
      [],
      [H('Archivos incluidos'), H('Cantidad')],
      ['CFDI emitidos (XML)', { v: d.emitidos.filter((e) => e.file).length, s: 'int' }],
      ['CFDI recibidos (XML)', { v: d.recibidos.filter((e) => e.file).length, s: 'int' }],
      ['Comprobantes de movimientos', { v: d.files.filter((f) => f.kind === 'tf' || f.kind === 'af').length, s: 'int' }],
      [],
      [H('Pendientes por revisar'), H('Cantidad')],
      ...d.checks.map((c) => [c.es, { v: c.count, s: 'int' }]),
      [],
      ['Hojas: Movimientos (todos) · Traspasos y divisas · Nómina IMSS SAT · Préstamos y capital · CFDI emitidos · CFDI recibidos · Saldos y revaluación · Pendientes · Catálogo sugerido'],
    ],
  };
  const movimientos = { name: 'Movimientos', cols: MOV_W, filter: true, rows: [MOV_H.map(H), ...d.rows.map(movRow)] };
  const traspasos = { name: 'Traspasos y divisas', cols: MOV_W, filter: true,
    rows: [MOV_H.map(H), ...d.rows.filter((t) => t.move_type === 'transfer').map(movRow)] };
  const nomina = { name: 'Nómina IMSS SAT', cols: MOV_W, filter: true,
    rows: [MOV_H.map(H), ...d.rows.filter((t) => t.move_type === 'sat' || ['6010', '6011', '2050', '7030'].includes(String(t.category_code))).map(movRow)] };
  const prestamos = { name: 'Préstamos y capital', cols: MOV_W, filter: true,
    rows: [MOV_H.map(H), ...d.rows.filter((t) => t.move_type === 'loan' || ['2010', '3010', '1310'].includes(String(t.category_code))).map(movRow)] };
  const KIND_ES = { I: 'Ingreso', E: 'Egreso', P: 'Pago (REP)', N: 'Nómina', T: 'Traslado' };
  const emit = { name: 'CFDI emitidos', cols: [11, 12, 12, 38, 14, 34, 14, 12, 14, 8, 8, 8, 20, 10, 40], filter: true, rows: [
    ['Fecha', 'Tipo', 'Serie-Folio', 'UUID', 'RFC receptor', 'Receptor', 'Subtotal', 'IVA', 'Total', 'Moneda', 'Método', 'Forma', 'Estado', 'Origen', 'Archivo XML'].map(H),
    ...d.emitidos.map((e) => [e.fecha, KIND_ES[e.kind] || e.kind, `${e.serie}${e.folio}`, e.uuid, e.rfc, e.nombre, M(e.subtotal), M(e.iva), M(e.total),
      e.moneda, e.metodo, e.forma, e.estado, e.src === 'erp' ? 'ERP' : 'SAT (fuera del ERP)', e.file || W('sin XML')]),
  ] };
  const rec = { name: 'CFDI recibidos', cols: [11, 14, 34, 8, 12, 38, 8, 9, 14, 12, 12, 14, 8, 8, 8, 36, 12, 18, 40], filter: true, rows: [
    ['Fecha', 'RFC emisor', 'Emisor', 'Tipo', 'Serie-Folio', 'UUID', 'Moneda', 'TC', 'Subtotal', 'IVA', 'Retenciones', 'Total', 'Método', 'Forma', 'Uso', 'Concepto', 'Estado', 'Pagado en ERP', 'Archivo XML'].map(H),
    ...d.recibidos.map((e) => [e.fecha, e.rfc, e.nombre, e.tipo, `${e.serie}${e.folio}`, e.uuid, e.moneda, RT(e.tc), M(e.subtotal), M(e.iva), M(e.ret), M(e.total),
      e.metodo, e.forma, e.uso, e.concepto, e.estado, e.ligado ? 'Sí (ver Movimientos)' : '', e.file || '']),
  ] };
  const rate = d.rateEnd && d.rateEnd.rate > 0 ? Number(d.rateEnd.rate) : null;
  const saldos = { name: 'Saldos y revaluación', cols: [26, 24, 8, 16, 16, 12, 16], freeze: false, rows: [
    [H('Cuenta bancaria'), H('Cuenta CONTPAQi'), H('Moneda'), H('Saldo inicial'), H('Saldo final'), H('TC cierre'), H('Saldo final MXN')],
    ...inc.map((a) => [a.name, a.contpaqi_cuenta || '', a.currency, MB(a.open), MB(a.close), a.currency === 'USD' ? RT(rate) : null,
      MB(a.currency === 'USD' ? (rate ? a.close * rate : null) : a.close)]),
    [],
    [rate ? `TC de cierre ${d.to}: ${rate} (${d.rateEnd.source || ''}${d.rateEnd.date ? ', ' + d.rateEnd.date : ''}). Referencia para la revaluación de saldos en USD — el despacho calcula la utilidad/pérdida cambiaria.`
      : 'TC de cierre no disponible en el ERP.'],
  ] };
  const pendientes = { name: 'Pendientes', cols: [44, 11, 24, 9, 14, 8, 36, 22, 10], filter: true, rows: [
    ['Revisión', 'Fecha', 'Cuenta', 'Tipo', 'Importe', 'Moneda', 'Concepto', 'Detalle', 'ID ERP'].map(H),
    ...d.checks.flatMap((c) => c.items.map((x) => [c.es, x.fecha || '', (acc.get(Number(x.account_id)) || {}).name || '',
      x.direction ? (x.direction === 'in' ? 'Depósito' : 'Retiro') : '', M(x.amount), x.currency || '', x.memo || '', x.extra || '', x.id])),
  ] };
  const catalogo = { name: 'Catálogo sugerido', cols: [10, 34, 18, 60], filter: true, rows: [
    ['Categoría ERP', 'Nombre', 'Grupo ERP', 'Cuenta CONTPAQi sugerida (contrapartida)'].map(H),
    ...d.cats.map((c) => [String(c.code), CAT_ES[c.code] || c.name, c.group_name || '', c.contpaqi_cuenta || '']),
    [],
    [H('SAT (tipo de impuesto)'), H('Nombre'), H(''), H('Cuenta CONTPAQi sugerida')],
    ...Object.keys(SAT_TAX_TYPES).map((k) => [k, SAT_ES[k] || k, '', SAT_CPQ[k] || '']),
    [],
    [H('Préstamos (tipo)'), H('Nombre'), H('Categoría ERP'), H('')],
    ...Object.entries(LOAN_KINDS).map(([k, v]) => [k, LOAN_ES[k] || k, v.cat, '']),
  ] };
  return [resumen, movimientos, traspasos, nomina, prestamos, emit, rec, saldos, pendientes, catalogo];
}

export function leemeText(d, meta = {}) {
  return [
    `REFATRIX — CIERRE MENSUAL ${d.ym}`,
    `Periodo: ${d.from} a ${d.to}`,
    `Generado desde el ERP: ${meta.generated_at || ''}`,
    '',
    'Contenido:',
    `  Refatrix_Cierre_${d.ym}.xlsx   Movimientos bancarios clasificados, CFDI, saldos y pendientes.`,
    '  CFDI_emitidos/                 XML de los CFDI emitidos en el mes (ingreso, pago/REP, egreso, nómina).',
    '  CFDI_recibidos/                XML de los CFDI recibidos (descargados del SAT).',
    '  Comprobantes/                  Archivos adjuntos a los movimientos (facturas, recibos, transferencias).',
    '                                 Nombre: fecha_T<ID ERP>_archivo — el ID coincide con la columna "ID ERP".',
    '',
    'Notas:',
    '  - Solo movimientos reales y aprobados en el ERP. Los programados/no aprobados aparecen en "Pendientes".',
    '  - La columna "Contrapartida CONTPAQi sugerida" es una propuesta basada en la contabilidad 2026; favor de confirmar.',
    '  - Traspasos y compra/venta de divisas aparecen en ambas cuentas bancarias con el mismo "Grupo".',
    '  - No incluye cuentas de efectivo ni cuentas no deducibles.',
    '  - Estados de cuenta bancarios, acuses SAT, SUA/IMSS y pedimentos se envían por separado si no están adjuntos.',
    '',
  ].join('\r\n');
}

// data URL(base64) · 순수 base64 · Buffer → Buffer
export function dataToBuffer(v) {
  if (v == null) return null;
  if (Buffer.isBuffer(v)) return v;
  const s = String(v);
  const m = /^data:[^,]*?(;base64)?,(.*)$/s.exec(s);
  if (m) return m[1] ? Buffer.from(m[2], 'base64') : Buffer.from(decodeURIComponent(m[2]), 'utf8');
  if (/^\s*</.test(s)) return Buffer.from(s, 'utf8');
  return Buffer.from(s, 'base64');
}

// 패키지 zip 안 파일들 — 첨부는 한 건씩 읽어 메모리를 아낀다.
export async function* packageEntries(q, d, xlsxBuf, meta = {}) {
  const now = new Date();
  yield { name: `Refatrix_Cierre_${d.ym}/Refatrix_Cierre_${d.ym}.xlsx`, data: xlsxBuf, date: now };
  yield { name: `Refatrix_Cierre_${d.ym}/LEEME.txt`, data: Buffer.from(leemeText(d, meta), 'utf8'), date: now };
  for (const f of d.files) {
    let row = null;
    if (f.kind === 'tf') row = (await q(`SELECT file_data AS d FROM transaction_files WHERE id=$1`, [f.id])).rows[0];
    else if (f.kind === 'af') row = (await q(`SELECT file_data AS d FROM approval_files WHERE id=$1 AND voided_at IS NULL`, [f.id])).rows[0];
    else if (f.kind === 'cf') row = (await q(`SELECT file_data AS d FROM cfdi_files WHERE id=$1`, [f.id])).rows[0];
    else if (f.kind === 'cr') row = (await q(`SELECT xml AS d FROM cfdi_received WHERE id=$1`, [f.id])).rows[0];
    const buf = row ? dataToBuffer(row.d) : null;
    if (!buf || !buf.length) continue;
    yield { name: `Refatrix_Cierre_${d.ym}/${f.path}`, data: buf, date: now };
  }
}

// 화면 미리보기(한국어) — 금액 합계·계좌 범위·점검 목록
export function previewOf(d) {
  const inRows = d.rows.filter((t) => t.direction === 'in'); const outRows = d.rows.filter((t) => t.direction === 'out');
  return {
    ym: d.ym, from: d.from, to: d.to,
    accounts: d.accounts.map((a) => ({ id: a.id, name: a.name, currency: a.currency, included: a.included, reason: a.reason,
      reason_ko: a.included ? '' : EXCLUDE_KO[a.reason], contpaqi_cuenta: a.contpaqi_cuenta, open: a.open, close: a.close,
      n_month: a.n_month, disabled: a.disabled })),
    counts: {
      movimientos: d.rows.length, in_mxn: r2(inRows.reduce((s, t) => s + t.amount_mxn, 0)), out_mxn: r2(outRows.reduce((s, t) => s + t.amount_mxn, 0)),
      transfer: d.rows.filter((t) => t.move_type === 'transfer').length, sat: d.rows.filter((t) => t.move_type === 'sat').length,
      loan: d.rows.filter((t) => t.move_type === 'loan').length,
      emitidos: d.emitidos.length, emitidos_xml: d.emitidos.filter((e) => e.file).length,
      recibidos: d.recibidos.length, recibidos_xml: d.recibidos.filter((e) => e.file).length, recibidos_excluidos: d.recExcluded,
      comprobantes: d.files.filter((f) => f.kind === 'tf' || f.kind === 'af').length,
      excluded_accounts: d.accounts.filter((a) => !a.included).length,
    },
    rate_end: d.rateEnd || null,
    checks: d.checks.map((c) => ({ ...c, items: c.items.slice(0, 60) })),
    cats: d.cats.map((c) => ({ code: String(c.code), name: c.name, group_name: c.group_name, contpaqi_cuenta: c.contpaqi_cuenta || '' })),
  };
}
