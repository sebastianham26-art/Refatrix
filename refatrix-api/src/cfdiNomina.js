// =====================================================================
// Refatrix ERP · cfdiNomina.js — 주급 CFDI(Recibo de nómina) 발행 (2026-12-15 · 0386)
//
//   CONTPAQi Nóminas 대신 ERP 가 FiscalAPI 로 CFDI 4.0 + Complemento Nómina 1.2 를 타임브라도(= SAT 전송)한다.
//   절차(디렉터 2026-12-15):
//     급여 확정 → 지급승인 전자결재 디렉터 결재 → 매주 금요일(설정) 정해진 시각(몬테레이)에 자동 발행
//     → XML·PDF(CONTPAQi 「Comprobante Fiscal Digital por Internet」 양식) 자동 저장 → 인사 › 급여에서 내려받기.
//
//   금액은 확정된 급여 줄(hr_payroll_lines.nomina = calcNomina 결과)을 그대로 쓴다 — 새로 계산하지 않는다.
//   SAT 규칙: 음수 금액 금지 · 0 원 공제 줄 생략 · 지급(percepciones+otros pagos) − 공제 = 실수령(neto) 이 맞아야 함.
//   발행자 = CFDI 설정의 FiscalAPI 발행자(issuer_id) · 고용주 정보(Registro patronal)는 FiscalAPI 발행자에 등록(ensureEmployer).
//   직원(수령자) = 값으로 보냄(RFC · Constancia 이름 · CP fiscal · CURP · NSS …).
// =====================================================================
import { query, withTx } from './db.js';
import { fa, faConfig, faReady, faRequest } from './fiscalapi.js';
import { parseStamp, cdmxStamp } from './cfdi.js';
import { logEvent } from './audit.js';
import { docPhase } from './hr.js';
import { resolveCurrentDoc } from './commissionApproval.js';
import { buildNominaPdf } from './cfdiNominaPdf.js';

const r2 = (v) => Math.round((Number(v || 0) + Number.EPSILON) * 100) / 100;
const n = (v) => { const x = Number(v); return Number.isFinite(x) ? x : 0; };
const up = (s) => String(s || '').trim().replace(/\s+/g, ' ').toUpperCase();
const RFC_RE = /^[A-ZÑ&]{4}\d{6}[A-Z0-9]{3}$/;            // 사람(persona física) RFC 13자리
const CURP_RE = /^[A-Z][AEIOUX][A-Z]{2}\d{6}[HM][A-Z]{5}[0-9A-Z]\d$/;
const NSS_RE = /^\d{11}$/;
const CP_RE = /^\d{5}$/;

export const CONTRACT_SAT = { indeterminado: '01', determinado: '03', prueba: '05', capacitacion: '06', otro: '99' };
export const WORKDAY = { '01': 'Diurna', '02': 'Nocturna', '03': 'Mixta', '04': 'Por hora', '05': 'Reducida', '06': 'Continuada', '07': 'Partida', '08': 'Por turnos', '99': 'Otra' };
export const REGIME = { '02': 'Sueldos', '03': 'Jubilados', '04': 'Pensionados', '09': 'Asimilados honorarios', '13': 'Indemnización o separación', '99': 'Otro' };

// ── 설정 ───────────────────────────────────────────────────────────────
export async function loadNomSettings(q = query) {
  const r = (await q(`SELECT *, to_char(nom_from,'YYYY-MM-DD') AS nom_from_s FROM cfdi_settings WHERE id=1`).catch(() => ({ rows: [] }))).rows[0] || {};
  return {
    issuer_id: r.issuer_id || null, issuer_rfc: r.issuer_rfc || null, issuer_name: r.issuer_name || null,
    serie: r.serie_n || 'N', zip: r.nom_zip || r.expedition_zip || null, employer_reg: r.nom_employer_reg || null,
    state: r.nom_state || 'NLE', job_risk: r.nom_job_risk || '2',
    auto: r.nom_auto === true, dow: Number(r.nom_dow || 5), time: r.nom_time || '10:00', from: r.nom_from_s || null,
    last_auto: r.nom_last_auto || null, ready: 'serie_n' in r,
  };
}
export async function saveNomSettings(b, uid) {
  const f = {};
  if (b.serie != null) { f.serie_n = String(b.serie).trim().toUpperCase().slice(0, 10); if (!/^[A-Z]{1,10}$/.test(f.serie_n)) return { error: 'bad_serie', note: 'Serie 는 영문 대문자 1~10자' }; }
  if (b.zip != null) { f.nom_zip = String(b.zip).trim(); if (!CP_RE.test(f.nom_zip)) return { error: 'bad_zip', note: '발행지 CP 는 숫자 5자리' }; }
  if (b.employer_reg != null) { f.nom_employer_reg = String(b.employer_reg).trim().toUpperCase(); if (!/^[A-Z0-9]{1,20}$/.test(f.nom_employer_reg)) return { error: 'bad_reg', note: 'Registro patronal 형식이 맞지 않습니다' }; }
  if (b.state != null) { f.nom_state = String(b.state).trim().toUpperCase(); if (!/^[A-Z]{2,3}$/.test(f.nom_state)) return { error: 'bad_state', note: 'c_Estado(예: NLE)' }; }
  if (b.job_risk != null) { f.nom_job_risk = String(b.job_risk).trim(); if (!/^[1-5]$|^99$/.test(f.nom_job_risk)) return { error: 'bad_risk', note: 'Riesgo de puesto 1~5' }; }
  if (b.auto != null) f.nom_auto = b.auto === true;
  if (b.dow != null) { f.nom_dow = Number(b.dow); if (!(f.nom_dow >= 1 && f.nom_dow <= 7)) return { error: 'bad_dow' }; }
  if (b.time != null) { f.nom_time = String(b.time).trim(); if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(f.nom_time)) return { error: 'bad_time', note: '시각은 HH:MM' }; }
  if (b.from !== undefined) { f.nom_from = b.from ? String(b.from) : null; if (f.nom_from && !/^\d{4}-\d{2}-\d{2}$/.test(f.nom_from)) return { error: 'bad_from' }; }
  const keys = Object.keys(f);
  if (!keys.length) return { ok: true, settings: await loadNomSettings() };
  await query(`UPDATE cfdi_settings SET ${keys.map((k, i) => `${k}=$${i + 1}`).join(', ')} WHERE id=1`, keys.map((k) => f[k]));
  await logEvent({ userId: uid, action: 'update', target: 'cfdi_settings:nomina', detail: f }).catch(() => {});
  return { ok: true, settings: await loadNomSettings() };
}

// FiscalAPI 발행자에 고용주 정보(Registro patronal) 등록 — 없으면 만들고 다르면 고친다
export async function ensureEmployer(set) {
  set = set || await loadNomSettings();
  if (!faReady()) return { ok: false, note: 'FiscalAPI 키가 없습니다 — 관리 › 외부 서비스 키' };
  if (!set.issuer_id) return { ok: false, note: 'CFDI 설정에서 FiscalAPI 발행자를 고르지 않았습니다' };
  if (!set.employer_reg) return { ok: false, note: 'Registro patronal 을 넣으세요' };
  const path = `api/v4/people/${encodeURIComponent(set.issuer_id)}/employer`;
  const g = await faRequest('GET', path);
  const cur = g.ok && g.data ? g.data : null;
  if (cur && String(cur.employerRegistration || '').toUpperCase() === set.employer_reg) return { ok: true, already: true, employer: cur };
  const body = { personId: set.issuer_id, employerRegistration: set.employer_reg };
  const r = cur ? await faRequest('PUT', path, body) : await faRequest('POST', path, body);
  return r.ok ? { ok: true, employer: r.data } : { ok: false, note: r.message, details: r.details };
}

// ── 급여 주 · 결재 상태 ──────────────────────────────────────────────────
async function runPhase(q, run) {
  if (!run || !run.document_id) return 'none';
  const cur = await resolveCurrentDoc(q, Number(run.document_id));
  const doc = (await q(`SELECT id, status, exec_status, deleted_at FROM approval_documents WHERE id=$1`, [cur])).rows[0] || null;
  const ph = docPhase(doc);
  // Sebastian 결정(2026-12-15): 디렉터 결재만 끝나면 발행 — 그 뒤 대표이사 사전승인·다른 단계가 남아 있어도 됨
  if (ph === 'progress') {
    const dir = (await q(`SELECT 1 FROM approval_lines WHERE document_id=$1 AND step_type='director' AND status='done' LIMIT 1`, [cur])).rows[0];
    if (dir) return 'director_ok';
  }
  return ph;
}
// 발행해도 되는 결재 상태: 디렉터 결재 완료(director_ok) · 결재 완료(approved) · 집행 완료(paid)
export const NOM_OK_PHASES = ['director_ok', 'approved', 'paid'];
async function loadRun(q, runId) {
  return (await q(`SELECT id, status, document_id, to_char(period_start,'YYYY-MM-DD') AS period_start, to_char(period_end,'YYYY-MM-DD') AS period_end,
                          to_char(pay_date,'YYYY-MM-DD') AS pay_date, deleted_at,
                          COALESCE(to_jsonb(r)->>'kind','weekly') AS kind, (to_jsonb(r)->>'agui_year') AS agui_year, (to_jsonb(r)->>'cfdi_external') = 'true' AS cfdi_external,
                          (to_jsonb(r)->>'cfdi_auto_date') AS cfdi_auto_date, (to_jsonb(r)->>'cfdi_auto_time') AS cfdi_auto_time
                     FROM hr_payroll_runs r WHERE id=$1`, [runId])).rows[0] || null;   // 0392 kind · cfdi_external
}
async function loadLines(q, runId) {
  return (await q(
    `SELECT l.*, e.name, e.staff_no, e.rfc, e.curp, e.nss, e.dept, e.position, to_char(e.hire_date,'YYYY-MM-DD') AS hire_date,
            (to_jsonb(e)->>'fiscal_name') AS fiscal_name, (to_jsonb(e)->>'cp_fiscal') AS cp_fiscal,
            COALESCE(to_jsonb(e)->>'sat_workday','01') AS sat_workday, COALESCE(to_jsonb(e)->>'sat_regime','02') AS sat_regime,
            (to_jsonb(e)->>'sat_bank') AS sat_bank, (to_jsonb(e)->>'bank_account') AS bank_account, (to_jsonb(e)->>'sat_state') AS sat_state,
            (SELECT c.contract_type FROM hr_contracts c WHERE c.employee_id=e.id AND c.start_date <= r.period_end
               AND (c.end_date IS NULL OR c.end_date >= r.period_start) ORDER BY c.start_date DESC, c.id DESC LIMIT 1) AS contract_type
       FROM hr_payroll_lines l JOIN hr_employees e ON e.id=l.employee_id JOIN hr_payroll_runs r ON r.id=l.run_id
      WHERE l.run_id=$1 ORDER BY e.staff_no NULLS LAST, e.name`, [runId])).rows;
}
async function lineDocs(q, runId) {
  const rows = (await q(`SELECT id, payroll_line_id, status, uuid, serie, folio, env, error_msg, total_mxn,
                                to_char(stamped_at AT TIME ZONE 'America/Mexico_City','YYYY-MM-DD HH24:MI') AS stamped,
                                to_char(created_at AT TIME ZONE 'America/Mexico_City','YYYY-MM-DD HH24:MI') AS created
                           FROM cfdi_documents WHERE kind='N' AND payroll_run_id=$1 ORDER BY id`, [runId])).rows;
  const by = new Map();
  for (const d of rows) { const k = Number(d.payroll_line_id); if (!by.has(k)) by.set(k, []); by.get(k).push(d); }
  return by;
}
const liveOf = (list) => (list || []).filter((d) => ['pending', 'stamped', 'cancel_requested'].includes(d.status)).pop() || null;

// ── 금액 → Complemento Nómina ─────────────────────────────────────────────
//   CONTPAQi 수령증과 같은 묶음·코드(No.)를 쓴다: Sueldo 001 · Séptimo 003 · IMSS 052 · ISR 045 · Seguro de vivienda 014 · Préstamo Infonavit 016
export function nominaParts(line) {
  const nm = typeof line.nomina === 'string' ? JSON.parse(line.nomina) : (line.nomina || null);
  if (!nm || !nm.perc || !nm.ded) return { error: 'no_nomina' };
  const P = nm.perc, D = nm.ded;
  if (nm.kind === 'aguinaldo') return aguiParts(line, nm);   // 0392
  const earnings = [], other = [], deductions = [];
  const earn = (type, code, concept, total, exempt = 0) => {
    const t = r2(total); if (!(t > 0)) return;
    const ex = r2(Math.min(t, Math.max(0, exempt)));
    earnings.push({ earningTypeCode: type, code, concept, taxedAmount: r2(t - ex), exemptAmount: ex });
  };
  const ded = (type, code, concept, amount) => { const a = r2(amount); if (a > 0) deductions.push({ deductionTypeCode: type, code, concept, amount: a }); };
  earn('001', '001', 'Sueldo', P.sueldo);
  earn('001', '003', 'Séptimo día', P.septimo);
  // 연장근무: Exento(LISR 93-I) · HorasExtra 노드(정수 시간)
  if (r2(P.horas_extra) > 0) {
    const otEx = P.horas_extra_ex != null ? n(P.horas_extra_ex) : 0;
    earn('019', '004', 'Horas extra', P.horas_extra, otEx);
    const hrs = Math.max(1, Math.round(n(line.ot_hours)));
    earnings[earnings.length - 1].overtime = [{ days: Math.max(1, Math.min(7, Math.ceil(hrs / 3))), hoursTypeCode: '01', extraHours: hrs, amountPaid: r2(P.horas_extra) }];
  }
  if (r2(P.prima_vac) > 0) earn('021', '020', 'Prima vacacional', P.prima_vac, P.prima_vac_ex != null ? n(P.prima_vac_ex) : 0);
  // 영업 지원금(주유·정비·전화) — 038 Otros ingresos por salarios · 설정의 ISR 과세 여부대로 Gravado/Exento
  for (const a of (Array.isArray(P.apoyos_det) ? P.apoyos_det : [])) {
    const code = { gasolina: '061', mantenimiento: '062', telefono: '063' }[a.key] || '060';
    earn('038', code, String(a.label || 'Apoyo').slice(0, 100), a.amount, a.taxable === false ? a.amount : 0);
  }
  // 기타 지급: 양수 = 038 · 음수(그 주 조정) = SAT 는 음수 금지 → 공제 004 로
  const otras = r2(P.otras);
  if (otras > 0) earn('038', '099', String(line.other_earn_memo || 'Otras percepciones').slice(0, 100), otras);
  if (otras < 0) ded('004', '098', String(line.other_earn_memo || 'Ajuste de percepciones').slice(0, 100), -otras);
  // Otros pagos: 002 Subsidio para el empleo(현금 지급 없음 · 0 원, SubsidioCausado 기록) · 999 Ajuste al neto(+)
  other.push({ otherPaymentTypeCode: '002', code: '035', concept: 'Subsidio para el empleo', amount: 0, subsidyCaused: r2(D.subsidio_causado) });
  const aj = r2(D.ajuste_neto);              // 양수 = 실수령에서 뺌 · 음수 = 더 줌
  if (aj < 0) other.push({ otherPaymentTypeCode: '999', code: '099', concept: 'Ajuste al neto', amount: -aj });
  // 공제
  ded('001', '052', 'I.M.S.S.', D.imss);
  ded('002', '045', 'I.S.R. mes', D.isr);
  ded('004', '014', 'Seguro de vivienda', D.infonavit_seguro);
  ded('009', '016', 'Préstamo infonavit CF', D.infonavit_credito);   // CONTPAQi 와 같게 009(Préstamos del Infonavit)
  ded('004', '097', String(line.other_ded_memo || 'Otras deducciones').slice(0, 100), D.otras);
  if (aj > 0) ded('004', '099', 'Ajuste al neto', aj);
  const tPerc = r2(earnings.reduce((s, e) => s + e.taxedAmount + e.exemptAmount, 0));
  const tOther = r2(other.reduce((s, o) => s + o.amount, 0));
  const tDed = r2(deductions.reduce((s, d) => s + d.amount, 0));
  const net = r2(tPerc + tOther - tDed);
  // 지급 일수(NumDiasPagados): Sueldo+Séptimo ÷ 일급 — 결근은 하루 + Séptimo 1/6 씩 줄어듦
  const sd = n(nm.sd || line.daily_rate);
  const daysPaid = sd > 0 ? Math.round(((n(P.sueldo) + n(P.septimo)) / sd) * 1000) / 1000 : n(nm.cot_days);
  return { nm, earnings, other, deductions, totals: { perc: tPerc, other: tOther, ded: tDed, net }, daysPaid: Math.max(0.001, Math.min(31, daysPaid)), sbc: r2(nm.sbc || line.sbc), sd: r2(sd) };
}

// 0392 아기날도(Nómina extraordinaria) — CONTPAQi Aguinaldo 수령증과 같은 코드
//   Percepción 002/024 Aguinaldo(Gravado·Exento 30 UMA) · ISR 002/043 「I.S.R. Art174」 · Subsidio 002/035 0원 · Ajuste 999/099 또는 004/099
function aguiParts(line, nm) {
  const P = nm.perc, D = nm.ded;
  const earnings = [], other = [], deductions = [];
  const ag = r2(P.aguinaldo), ex = r2(Math.min(ag, Math.max(0, n(P.aguinaldo_ex))));
  if (ag > 0) earnings.push({ earningTypeCode: '002', code: '024', concept: 'Aguinaldo', taxedAmount: r2(ag - ex), exemptAmount: ex });
  if (r2(P.otras) > 0) earnings.push({ earningTypeCode: '038', code: '099', concept: String(line.other_earn_memo || 'Otras percepciones').slice(0, 100), taxedAmount: r2(P.otras), exemptAmount: 0 });
  other.push({ otherPaymentTypeCode: '002', code: '035', concept: 'Subsidio para el empleo', amount: 0, subsidyCaused: 0 });
  const aj = r2(D.ajuste_neto);
  if (aj < 0) other.push({ otherPaymentTypeCode: '999', code: '099', concept: 'Ajuste al neto', amount: -aj });
  const ded = (type, code, concept, amount) => { const a = r2(amount); if (a > 0) deductions.push({ deductionTypeCode: type, code, concept, amount: a }); };
  ded('002', '043', 'I.S.R. Art174', D.isr);
  ded('004', '097', String(line.other_ded_memo || 'Otras deducciones').slice(0, 100), D.otras);
  if (aj > 0) ded('004', '099', 'Ajuste al neto', aj);
  const tPerc = r2(earnings.reduce((s, e) => s + e.taxedAmount + e.exemptAmount, 0));
  const tOther = r2(other.reduce((s, o) => s + o.amount, 0));
  const tDed = r2(deductions.reduce((s, d) => s + d.amount, 0));
  return { nm, earnings, other, deductions, totals: { perc: tPerc, other: tOther, ded: tDed, net: r2(tPerc + tOther - tDed) },
    daysPaid: 1, sbc: r2(nm.sbc || line.sbc), sd: r2(nm.sd || line.daily_rate), kind: 'aguinaldo' };
}

// 근속(Antigüedad) — SAT 형식 P{주}W (입사일 ~ 기간 마지막 날, 다 채운 주)
export function seniorityWeeks(hire, end) {
  const ms = (d) => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10));
  const days = Math.floor((ms(end) - ms(hire)) / 86400000) + 1;
  return `P${Math.max(0, Math.floor(days / 7))}W`;
}

export function nominaChecks({ line, run, set, parts, env }) {
  const errs = [], warns = [];
  const rfc = up(line.rfc), curp = up(line.curp), nss = String(line.nss || '').replace(/\D/g, ''), cp = String(line.cp_fiscal || '').trim();
  if (!set.issuer_id) errs.push('CFDI 설정에서 FiscalAPI 발행자를 고르지 않았습니다');
  if (!set.employer_reg) errs.push('Registro patronal 이 없습니다(인사 › 설정 › CFDI)');
  if (!set.zip || !CP_RE.test(set.zip)) errs.push('발행지 CP 가 없습니다(인사 › 설정 › CFDI)');
  if (!RFC_RE.test(rfc)) errs.push('RFC 가 없거나 형식이 틀립니다(13자리)');
  if (!CURP_RE.test(curp)) errs.push('CURP 가 없거나 형식이 틀립니다(18자리)');
  if (!NSS_RE.test(nss)) errs.push('NSS 가 없거나 11자리가 아닙니다');
  if (!CP_RE.test(cp)) errs.push('직원 CP fiscal(Domicilio fiscal) 이 없습니다 — Constancia 의 CP');
  if (!line.fiscal_name) warns.push('Constancia 이름이 비어 직원 이름(대문자)으로 보냅니다 — SAT 등록명과 다르면 거절됩니다');
  if (!line.contract_type) warns.push('근로계약이 없어 계약 종류를 01(기간 정함 없음)로 보냅니다');
  if (parts.error) errs.push('이 주 급여 계산(nómina)이 없습니다 — 「재계산」 후 다시');
  else {
    if (Math.abs(parts.totals.net - r2(line.net)) > 0.01) errs.push(`CFDI 실수령 ${parts.totals.net.toFixed(2)} ≠ 급여 실수령 ${r2(line.net).toFixed(2)} — 재계산 후 다시`);
    if (!(parts.totals.perc > 0)) errs.push('지급(Percepciones) 금액이 없습니다');
    if (!(parts.sbc > 0)) errs.push('SBC 가 없습니다');
  }
  if (run.status !== 'confirmed') errs.push('급여가 확정되지 않았습니다');
  if (env === 'test') warns.push('FiscalAPI 시험(test) 환경 — SAT 에 실제로 보내지지 않습니다');
  return { errors: errs, warnings: warns, ok: !errs.length };
}

export function buildNomina({ line, run, set, parts, folio, date }) {
  const hire = line.hire_date;
  return {
    versionCode: '4.0',
    series: set.serie,
    number: String(folio),
    date,
    paymentMethodCode: 'PUE',
    currencyCode: 'MXN',
    typeCode: 'N',
    expeditionZipCode: String(set.zip),
    exportCode: '01',
    issuer: { id: set.issuer_id },
    recipient: {
      tin: up(line.rfc),
      legalName: up(line.fiscal_name || line.name),
      zipCode: String(line.cp_fiscal).trim(),
      taxRegimeCode: '605',
      cfdiUseCode: 'CN01',
      employeeData: {
        curp: up(line.curp),
        socialSecurityNumber: String(line.nss || '').replace(/\D/g, ''),
        laborRelationStartDate: hire,
        seniority: seniorityWeeks(hire, parts.kind === 'aguinaldo' ? run.pay_date : run.period_end),
        satContractTypeId: CONTRACT_SAT[line.contract_type] || '01',
        satUnionizedStatusId: 'No',
        satWorkdayTypeId: line.sat_workday || '01',
        satTaxRegimeTypeId: line.sat_regime || '02',
        employeeNumber: String(line.staff_no || line.employee_id),
        ...(line.dept ? { department: String(line.dept).slice(0, 100) } : {}),
        ...(line.position ? { position: String(line.position).slice(0, 100) } : {}),
        satJobRiskId: String(set.job_risk || '2'),
        satPaymentPeriodicityId: parts.kind === 'aguinaldo' ? '99' : '02',   // 0392 아기날도 = 99 Otra periodicidad
        ...(line.sat_bank ? { satBankId: line.sat_bank } : {}),
        ...(line.bank_account ? { bankAccount: String(line.bank_account).replace(/\D/g, '') } : {}),
        baseSalaryForContributions: parts.sbc,
        // CONTPAQi 와 같게: SalarioBaseCotApor = SBC · SalarioDiarioIntegrado = 일급 SD
        integratedDailySalary: parts.sd > 0 ? parts.sd : parts.sbc,
        satPayrollStateId: line.sat_state || set.state || 'NLE',   // 직원 근무 주(c_Estado) · 비면 설정값
      },
    },
    complement: {
      payroll: {
        version: '1.2',
        payrollTypeCode: parts.kind === 'aguinaldo' ? 'E' : 'O',   // 0392 Extraordinaria
        paymentDate: run.pay_date,
        initialPaymentDate: parts.kind === 'aguinaldo' ? run.pay_date : run.period_start,
        finalPaymentDate: parts.kind === 'aguinaldo' ? run.pay_date : run.period_end,
        daysPaid: parts.daysPaid,
        earnings: { earnings: parts.earnings, otherPayments: parts.other },
        ...(parts.deductions.length ? { deductions: parts.deductions } : {}),
      },
    },
  };
}

// ── 화면: 주 단위 상태 ────────────────────────────────────────────────────
export async function runCfdiState(runId) {
  const run = await loadRun(query, runId);
  if (!run || run.deleted_at) return { error: 'not_found' };
  const set = await loadNomSettings();
  const phase = await runPhase(query, run);
  const env = faConfig().env;
  const docs = await lineDocs(query, runId);
  const lines = (await loadLines(query, runId)).filter((l) => !(l.payroll_exclude === true));
  const rows = lines.map((l) => {
    const parts = nominaParts(l);
    const ck = nominaChecks({ line: l, run, set, parts, env });
    const list = docs.get(Number(l.id)) || [];
    const live = liveOf(list), last = list[list.length - 1] || null;
    return { line_id: Number(l.id), employee_id: Number(l.employee_id), staff_no: l.staff_no, name: l.name, rfc: l.rfc, net: r2(l.net),
      cfdi_net: parts.error ? null : parts.totals.net, doc: live || last, checks: ck };
  });
  const eligible = run.status === 'confirmed' && NOM_OK_PHASES.includes(phase) && (!set.from || run.period_start >= set.from) && !run.cfdi_external;
  return { run, phase, env, ready: faReady(), settings: set, eligible,
    why_not: run.cfdi_external ? 'CONTPAQi 에서 이미 발행한 회차로 표시되어 ERP 는 발행하지 않습니다'
      : run.status !== 'confirmed' ? '급여가 확정되지 않았습니다' : !NOM_OK_PHASES.includes(phase) ? '지급승인 전자결재에서 디렉터가 아직 결재하지 않았습니다'
      : set.from && run.period_start < set.from ? `ERP 발행 시작 주(${set.from}) 이전 — CONTPAQi 발행분` : null,
    rows, next_auto: runAutoSlot(run, set) };
}
// 0411 회차별 자동 발행 날짜 — 지정했으면 그 날짜·시각(설정의 자동 발행 켜짐 여부와 상관없이), 아니면 매주 요일·시각
export function runAutoSlot(run, set, now = new Date()) {
  if (run && run.cfdi_auto_date) {
    const t = mtyNow(now), time = run.cfdi_auto_time || (set && set.time) || '10:00';
    return { date: run.cfdi_auto_date, time, custom: true, today: run.cfdi_auto_date === t.ymd, due: run.cfdi_auto_date < t.ymd || (run.cfdi_auto_date === t.ymd && t.hm >= time) };
  }
  const s = nextAutoSlot(set, now);
  return s ? { ...s, custom: false } : null;
}

// ── 발행 ────────────────────────────────────────────────────────────────
async function nextFolio(c) {
  const r = (await c.query(`UPDATE cfdi_settings SET next_folio_n = next_folio_n + 1 WHERE id=1 RETURNING next_folio_n - 1 AS folio`)).rows[0];
  return Number(r.folio);
}

export async function stampLine(lineId, user, { auto = false } = {}) {
  if (!faReady()) return { error: 'not_configured', note: 'FiscalAPI 키가 없습니다 — 관리 › 외부 서비스 키' };
  const env = faConfig().env;
  const prep = await withTx(async (c) => {
    const q = c.query.bind(c);
    const l0 = (await q(`SELECT run_id FROM hr_payroll_lines WHERE id=$1 FOR UPDATE`, [lineId])).rows[0];
    if (!l0) return { error: 'not_found' };
    const run = await loadRun(q, l0.run_id);
    if (!run || run.deleted_at) return { error: 'not_found' };
    const phase = await runPhase(q, run);
    if (run.status !== 'confirmed' || !NOM_OK_PHASES.includes(phase)) return { error: 'not_ready', note: '급여 확정 + 지급승인 전자결재 디렉터 결재 후에 발행합니다' };
    if (run.cfdi_external) return { error: 'not_ready', note: 'CONTPAQi 에서 이미 발행한 회차입니다(ERP 발행 안 함)' };   // 0392
    const set = await loadNomSettings(q);
    const line = (await loadLines(q, run.id)).find((x) => Number(x.id) === Number(lineId));
    if (!line) return { error: 'not_found' };
    const exist = (await q(`SELECT * FROM cfdi_documents WHERE kind='N' AND payroll_line_id=$1 AND status IN ('pending','stamped','cancel_requested') ORDER BY id DESC LIMIT 1`, [lineId])).rows[0];
    if (exist && exist.status === 'stamped') return { already: true, doc: exist };
    if (exist && exist.status === 'pending') return { doc: exist, resend: true };
    if (exist) return { error: 'in_cancel', note: '취소 요청 중인 CFDI 가 있습니다' };
    const parts = nominaParts(line);
    const ck = nominaChecks({ line, run, set, parts, env });
    if (!ck.ok) return { error: 'checks_failed', errors: ck.errors, warnings: ck.warnings, name: line.name };
    const folio = await nextFolio(c);
    const payload = buildNomina({ line, run, set, parts, folio, date: cdmxStamp() });
    const idem = `rfx-${env}-N-${lineId}-${set.serie}${folio}`;
    const doc = (await q(
      `INSERT INTO cfdi_documents (kind, payroll_run_id, payroll_line_id, employee_id, env, status, idem_key, serie, folio,
                                   subtotal_mxn, iva_mxn, total_mxn, payment_method, payment_form, cfdi_use, recipient_rfc, recipient_name, request_json, created_by)
       VALUES ('N',$1,$2,$3,$4,'pending',$5,$6,$7,$8,0,$9,'PUE',NULL,'CN01',$10,$11,$12,$13) RETURNING *`,
      [run.id, lineId, line.employee_id, env, idem, set.serie, String(folio), r2(parts.totals.perc + parts.totals.other), parts.totals.net,
        payload.recipient.tin, payload.recipient.legalName, JSON.stringify(payload), user.userId || null])).rows[0];
    return { doc, net: parts.totals.net };
  });
  if (prep.error || prep.already) return prep.already ? { ok: true, already: true, cfdi_id: Number(prep.doc.id) } : prep;
  return sendNomina(prep.doc, user, { auto });
}

async function sendNomina(doc, user, { auto = false } = {}) {
  const payload = typeof doc.request_json === 'string' ? JSON.parse(doc.request_json) : doc.request_json;
  const resp = await fa.createInvoice(payload, doc.idem_key);
  if (!resp.ok) {
    const text = [resp.message, resp.details].filter(Boolean).join(' · ').slice(0, 3000);
    if (resp.network) {
      await query(`UPDATE cfdi_documents SET error_msg=$1 WHERE id=$2`, [text, doc.id]);
      return { error: 'unknown_result', retry: true, cfdi_id: Number(doc.id), note: `${text} — 발행됐는지 확인되지 않았습니다. 자동으로 같은 요청으로 다시 확인합니다(두 번 발행되지 않음).` };
    }
    await query(`UPDATE cfdi_documents SET status='error', error_code=$1, error_msg=$2, response_json=$3 WHERE id=$4`,
      [String(resp.status || ''), text, JSON.stringify(resp.data == null ? null : resp.data), doc.id]);
    await logEvent({ userId: user.userId || null, action: 'create', target: `cfdi:${doc.id}`, result: 'denied', detail: { kind: 'N', auto, failed: true, error: text.slice(0, 500) } }).catch(() => {});
    return { error: 'stamp_failed', cfdi_id: Number(doc.id), note: text, hints: nominaHints(text) };
  }
  const p = parseStamp(resp.data);
  if (!p.uuid) {
    await query(`UPDATE cfdi_documents SET error_msg=$1, response_json=$2 WHERE id=$3`, ['응답에 UUID 가 없습니다 — 다시 확인', JSON.stringify(resp.data), doc.id]);
    return { error: 'unknown_result', retry: true, cfdi_id: Number(doc.id), note: 'FiscalAPI 응답에 UUID 가 없습니다 — 다시 확인합니다.' };
  }
  const mismatch = p.total != null && Math.abs(p.total - r2(doc.total_mxn)) > 0.005;
  const slim = { ...resp.data }; if (Array.isArray(slim.responses)) slim.responses = slim.responses.map((x) => ({ ...x, invoiceBase64: undefined, invoiceBase64QrCode: undefined }));
  const upd = (await query(
    `UPDATE cfdi_documents SET status='stamped', fiscalapi_id=$1, uuid=$2, serie=COALESCE($3,serie), folio=COALESCE($4,folio), total_mismatch=$5,
            response_json=$6, error_code=NULL, error_msg=NULL, stamped_at=now(), stamped_by=$7 WHERE id=$8 AND status='pending' RETURNING *`,
    [p.fiscalapiId, p.uuid, p.serie, p.folio, mismatch, JSON.stringify(slim), user.userId || null, doc.id])).rows[0];
  if (!upd) return { ok: true, already: true, cfdi_id: Number(doc.id) };
  await logEvent({ userId: user.userId || null, action: 'create', target: `cfdi:${upd.id}`, detail: { kind: 'N', auto, uuid: upd.uuid, serie: upd.serie, folio: upd.folio, env: upd.env, run: upd.payroll_run_id } }).catch(() => {});
  const files = await storeNominaFiles(upd, p.xmlBase64).catch((e) => ({ error: String(e && e.message || e) }));
  return { ok: true, cfdi_id: Number(upd.id), uuid: upd.uuid, serie: upd.serie, folio: upd.folio, total_mismatch: mismatch, files };
}

function nominaHints(text) {
  const s = String(text || ''), h = [];
  if (/Nombre|CFDI40145/i.test(s)) h.push('직원 이름이 SAT Constancia 와 다릅니다 — 직원 정보 「Constancia 이름」을 똑같이');
  if (/DomicilioFiscal|CFDI40147|CodigoPostal/i.test(s)) h.push('직원 CP fiscal 이 SAT 등록과 다릅니다');
  if (/RFC|LRFC|CFDI40144/i.test(s)) h.push('직원 RFC 를 확인하세요(SAT 명단에 없음)');
  if (/Curp/i.test(s)) h.push('CURP 를 확인하세요');
  if (/RegistroPatronal|employer/i.test(s)) h.push('Registro patronal — 인사 › 설정 › CFDI 에서 「FiscalAPI 고용주 등록」을 누르세요');
  if (/NumSeguridadSocial|socialSecurity/i.test(s)) h.push('NSS 를 확인하세요(11자리)');
  if (/Antig|seniority/i.test(s)) h.push('입사일·근속 계산을 확인하세요');
  if (/certificad|CSD|sello/i.test(s)) h.push('발행자 CSD 문제 — FiscalAPI 대시보드에서 인증서 확인');
  return h;
}

// XML · PDF 저장
export function fileBase(doc, line) {
  const who = String((line && (line.staff_no || line.name)) || doc.employee_id || '').replace(/[^\w\-]+/g, '_');
  return `NOMINA_${doc.serie || 'N'}-${doc.folio || doc.id}_${who}_${doc.uuid || doc.id}`.replace(/[^\w\-]+/g, '_');
}
async function putFile(doc, kind, buf, name) {
  const mime = kind === 'pdf' ? 'application/pdf' : 'application/xml';
  const b64 = Buffer.isBuffer(buf) ? buf.toString('base64') : String(buf);
  await query(`DELETE FROM cfdi_files WHERE cfdi_id=$1 AND file_kind=$2`, [doc.id, kind]);
  const r = (await query(`INSERT INTO cfdi_files (cfdi_id, file_kind, file_name, mime_type, file_data, file_size) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
    [doc.id, kind, name, mime, `data:${mime};base64,${b64}`, Math.floor(b64.length * 3 / 4)])).rows[0];
  return Number(r.id);
}
async function xmlText(doc) {
  const f = (await query(`SELECT file_data FROM cfdi_files WHERE cfdi_id=$1 AND file_kind='xml' ORDER BY id DESC LIMIT 1`, [doc.id])).rows[0];
  if (f) { const s = String(f.file_data); const i = s.indexOf('base64,'); return Buffer.from(i >= 0 ? s.slice(i + 7) : s, 'base64').toString('utf8'); }
  return null;
}
async function pdfExtra(doc) {
  const l = (await query(
    `SELECT l.*, e.name, e.staff_no, e.rfc, e.curp, e.nss, e.dept, e.position, to_char(e.hire_date,'YYYY-MM-DD') AS hire_date, (to_jsonb(e)->>'sat_workday') AS sat_workday,
            to_char(r.period_start,'YYYY-MM-DD') AS period_start, to_char(r.period_end,'YYYY-MM-DD') AS period_end, to_char(r.pay_date,'YYYY-MM-DD') AS pay_date
       FROM hr_payroll_lines l JOIN hr_employees e ON e.id=l.employee_id JOIN hr_payroll_runs r ON r.id=l.run_id WHERE l.id=$1`, [doc.payroll_line_id])).rows[0] || {};
  return { line: l, env: doc.env };
}
async function storeNominaFiles(doc, xmlB64) {
  let xml = xmlB64 ? Buffer.from(xmlB64, 'base64').toString('utf8') : null;
  if (!xml && doc.fiscalapi_id) { const x = await fa.xml(doc.fiscalapi_id); if (x.ok && x.data && x.data.base64File) xml = Buffer.from(x.data.base64File, 'base64').toString('utf8'); }
  const ex = await pdfExtra(doc);
  const out = {};
  if (xml) out.xml = await putFile(doc, 'xml', Buffer.from(xml, 'utf8'), fileBase(doc, ex.line) + '.xml');
  if (xml) {
    try { const pdf = await buildNominaPdf({ xml, ...ex }); out.pdf = await putFile(doc, 'pdf', pdf, fileBase(doc, ex.line) + '.pdf'); }
    catch (e) {
      out.pdf_error = String(e && e.message || e);
      if (doc.fiscalapi_id) { const p = await fa.pdf(doc.fiscalapi_id); if (p.ok && p.data && p.data.base64File) out.pdf = await putFile(doc, 'pdf', p.data.base64File, fileBase(doc, ex.line) + '.pdf'); }
    }
  }
  return out;
}

export async function nominaFile(docId, kind) {
  const doc = (await query(`SELECT * FROM cfdi_documents WHERE id=$1 AND kind='N'`, [docId])).rows[0];
  if (!doc) return { error: 'not_found' };
  let f = (await query(`SELECT file_name, mime_type, file_data FROM cfdi_files WHERE cfdi_id=$1 AND file_kind=$2 ORDER BY id DESC LIMIT 1`, [docId, kind])).rows[0];
  if (!f && doc.status === 'stamped') {
    await storeNominaFiles(doc, null).catch(() => {});
    f = (await query(`SELECT file_name, mime_type, file_data FROM cfdi_files WHERE cfdi_id=$1 AND file_kind=$2 ORDER BY id DESC LIMIT 1`, [docId, kind])).rows[0];
  }
  return f ? { ok: true, file_name: f.file_name, mime_type: f.mime_type, data: f.file_data } : { error: 'no_file', note: '파일이 없습니다' };
}
// 한 주 전체 수령증을 PDF 한 파일로(인쇄·보관용)
export async function runPdfAll(runId) {
  const docs = (await query(`SELECT * FROM cfdi_documents WHERE kind='N' AND payroll_run_id=$1 AND status IN ('stamped','cancel_requested') ORDER BY folio::bigint NULLS LAST, id`, [runId]).catch(() => ({ rows: [] }))).rows;
  const items = [];
  for (const d of docs) { const xml = await xmlText(d); if (xml) items.push({ xml, ...(await pdfExtra(d)) }); }
  if (!items.length) return { error: 'no_file', note: '발행된 수령증이 없습니다' };
  const run = await loadRun(query, runId);
  return { ok: true, data: await buildNominaPdf({ many: items }), file_name: `NOMINA_${run ? run.period_start : runId}_${items.length}.pdf` };
}

export async function retryNomina(docId, user) {
  const d = (await query(`SELECT * FROM cfdi_documents WHERE id=$1 AND kind='N'`, [docId])).rows[0];
  if (!d) return { error: 'not_found' };
  if (d.status === 'pending') return sendNomina(d, user);
  if (d.status === 'error') return stampLine(Number(d.payroll_line_id), user);   // 오류는 새 Folio 로 다시(직원 정보 고친 뒤)
  return { ok: true, already: true, cfdi_id: Number(d.id) };
}

// 한 주(run) 전체 — 이미 발행된 직원은 건너뜀
export async function stampRun(runId, user, { auto = false, lineIds = null } = {}) {
  const st = await runCfdiState(runId);
  if (st.error) return st;
  if (!st.eligible) return { error: 'not_ready', note: st.why_not };
  if (!faReady()) return { error: 'not_configured', note: 'FiscalAPI 키가 없습니다' };
  const emp = await ensureEmployer(st.settings).catch((e) => ({ ok: false, note: String(e && e.message || e) }));
  if (!emp.ok) return { error: 'employer', note: `FiscalAPI 고용주(Registro patronal) 등록 실패: ${emp.note || ''}` };
  const out = [];
  for (const r of st.rows) {
    if (lineIds && !lineIds.includes(r.line_id)) continue;
    if (r.doc && r.doc.status === 'stamped') continue;
    if (auto && r.doc && r.doc.status === 'error') continue;   // 자동 발행은 오류 건을 다시 보내지 않음(직원 정보 고친 뒤 화면에서)
    const res = r.doc && r.doc.status === 'pending' ? await retryNomina(r.doc.id, user) : await stampLine(r.line_id, user, { auto });
    out.push({ line_id: r.line_id, name: r.name, ...res });
  }
  return { ok: true, results: out, stamped: out.filter((x) => x.ok && !x.already).length, failed: out.filter((x) => x.error).length };
}

// ── 자동 발행: 매주 (설정 요일) 정해진 시각 이후 — 몬테레이 시각 ─────────────────
//   그 요일·시각이 지나면 그날 안에서 대상 주(확정 + 지급승인 완료 + 미발행)를 모두 발행.
//   그날 뒤늦게 결재가 끝난 주도 같은 날 다음 순번에 잡힌다. 다른 요일에는 발행하지 않는다.
export function mtyNow(d = new Date()) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'America/Monterrey', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false, weekday: 'short' })
    .formatToParts(d).map((x) => [x.type, x.value]));
  const dow = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 }[parts.weekday];
  return { ymd: `${parts.year}-${parts.month}-${parts.day}`, hm: `${parts.hour === '24' ? '00' : parts.hour}:${parts.minute}`, dow };
}
export function nextAutoSlot(set, now = new Date()) {
  if (!set || !set.auto) return null;
  const t = mtyNow(now);
  let add = (set.dow - t.dow + 7) % 7;
  if (add === 0 && t.hm >= set.time) return { date: t.ymd, time: set.time, today: true };
  const d = new Date(Date.UTC(+t.ymd.slice(0, 4), +t.ymd.slice(5, 7) - 1, +t.ymd.slice(8, 10)) + add * 86400000).toISOString().slice(0, 10);
  return { date: d, time: set.time, today: add === 0 };
}
export async function autoTick(log = null, now = new Date()) {
  const set = await loadNomSettings().catch(() => null);
  if (!set || !set.ready || !faReady()) return { skipped: 'off' };
  // 결과 모름(pending) 재확인은 요일과 상관없이
  const pend = (await query(`SELECT * FROM cfdi_documents WHERE kind='N' AND status='pending' AND created_at < now() - interval '3 minutes' AND created_at > now() - interval '3 days' ORDER BY id LIMIT 20`)).rows;
  for (const d of pend) { if (d.env !== faConfig().env) continue; await sendNomina(d, { userId: d.created_by }).catch(() => {}); }
  const t = mtyNow(now);
  const weeklyDue = set.auto && t.dow === set.dow && t.hm >= set.time;
  // 0411 날짜를 지정한 회차는 그 날짜·시각부터만(매주 요일 규칙은 안 씀), 지정 안 한 회차는 매주 요일·시각
  const hasDate = (await query(`SELECT 1 FROM information_schema.columns WHERE table_name='hr_payroll_runs' AND column_name='cfdi_auto_date'`)).rows.length > 0;
  const dateCond = hasDate
    ? `AND ((r.cfdi_auto_date IS NULL AND $2::boolean) OR (r.cfdi_auto_date IS NOT NULL AND (r.cfdi_auto_date < $3::date OR (r.cfdi_auto_date = $3::date AND $4 >= COALESCE(r.cfdi_auto_time, $5)))))`
    : `AND $2::boolean AND $3::text IS NOT NULL AND $4::text IS NOT NULL AND $5::text IS NOT NULL`;
  if (!weeklyDue && !hasDate) return { skipped: set.auto ? 'not_time' : 'auto_off' };
  const runs = (await query(
    `SELECT r.id FROM hr_payroll_runs r
      WHERE r.deleted_at IS NULL AND r.status='confirmed' AND r.document_id IS NOT NULL AND COALESCE(to_jsonb(r)->>'cfdi_external','false') <> 'true'
        AND ($1::date IS NULL OR r.period_start >= $1::date)
        AND r.period_end >= now()::date - 60
        AND EXISTS (SELECT 1 FROM hr_payroll_lines l WHERE l.run_id=r.id AND NOT EXISTS (
              SELECT 1 FROM cfdi_documents d WHERE d.kind='N' AND d.payroll_line_id=l.id AND d.status IN ('stamped','pending','error','cancel_requested')))
        ${dateCond}
      ORDER BY r.period_start`, [set.from, weeklyDue, t.ymd, t.hm, set.time])).rows;
  if (!runs.length) return { skipped: weeklyDue ? 'none' : set.auto ? 'not_time' : 'auto_off', ran: [] };
  const done = [];
  for (const r of runs) {
    const res = await stampRun(Number(r.id), { userId: null }, { auto: true }).catch((e) => ({ error: String(e && e.message || e) }));
    if (res && res.error === 'not_ready') continue;   // 결재 미완료 — 다음 순번에
    done.push({ run: Number(r.id), ...res });
    if (log && res && res.error) log.warn({ run: r.id, err: res.note || res.error }, 'cfdi nomina auto');
  }
  await query(`UPDATE cfdi_settings SET nom_last_auto=now() WHERE id=1`).catch(() => {});
  return { ran: done };
}
export function startNominaWorker(app) {
  const tick = () => autoTick(app.log).catch((e) => { if (!/does not exist|column .* does not exist/i.test(String(e && e.message))) app.log.warn({ err: String(e && e.message || e) }, 'cfdi nomina worker'); });
  const t1 = setTimeout(tick, 60000); t1.unref?.();
  const t2 = setInterval(tick, 5 * 60 * 1000); t2.unref?.();
}
