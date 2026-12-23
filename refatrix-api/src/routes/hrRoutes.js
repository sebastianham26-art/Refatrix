// Refatrix ERP · 인사모듈 API (0348 · 2026-11-30)
//   /api/hr/*  — 담당: hr_admin(Mauricio) · 디렉터 (역할로만 판단 — 화면 권한 부여로 넓어지지 않게)
//   /api/hr/me/* — 로그인한 직원 본인(ERP 계정이 직원 마스터에 연결된 경우). 급여는 RFC 재입력 후 10분.
import { createHmac, timingSafeEqual } from 'node:crypto';
import { query, withTx } from '../db.js';
import { authGuard, requireDirector } from '../middleware/authGuard.js';
import { logEvent } from '../audit.js';
import { config } from '../config.js';
import { decodeApprovalFile, sha256Hex, APPROVAL_FILE_BODY_LIMIT, APPROVAL_FILE_MAX_BYTES } from '../approval.js';
import { createApprovalDraft, splitPaymentsByPerson, Stop as ApprovalStop } from './approvalRoutes.js';
import { syncApprovalDoc } from '../approvalFinance.js';
import { resolveCurrentDoc } from '../commissionApproval.js';
import { hrLinkForDoc } from '../hrApprovalLink.js';
import { runCfdiState, stampRun, retryNomina, nominaFile, runPdfAll, loadNomSettings, saveNomSettings, ensureEmployer, nextAutoSlot } from '../cfdiNomina.js';   // 0386 주급 CFDI
import { calcAguinaldo } from '../aguinaldo.js';
import { execCompAccess } from './execCompRoutes.js';   // 0398 🔒 임원 보수 탭   // 0392 WEEK AGUINALDO
import { calcNomina, normParams, NOM_DEFAULTS, TABLE_YEAR, weekPreview, grossSdFromNetWeek, salaryMatrix, simCost, infonavitCredit, apoyosFor } from '../nomina.js';
import {
  forcedPresentApplies, weekHoursOf, scheduleSpanHours,
  n, round2, isYmd, isHm, addDays, dateRange, isoDow, weekOf, parseSchedule, workdaysPerWeek,
  vacationBalance, leaveWorkdays, evaluateDay, rateOn, anniversary, dailyFromBasis, calcWeek, docPhase, leavePhase,
  normPunch, normRfc, RFC_RE, LEAVE_LABEL, CONTRACT_LABEL, fm,
} from '../hr.js';

export const HR_ROLES = ['director', 'hr_admin'];
export const isHr = (perm) => !!perm && HR_ROLES.includes(perm.role);
const LEAVE_CATEGORY = '휴가신청';
const OUTING_CATEGORY = '외출신청';
// 외출 사유 구분 — comida·ventas·entrega 는 공제 없음, personal·aprobado 는 판단(전자결재 승인 시 신청서의 공제 선택을 따름)
export const OUT_CATS = { comida: 'Comida · 점심', ventas: 'Visita de ventas · 영업 방문', entrega: 'Entrega · 배송', personal: 'Personal · 개인', aprobado: 'Permiso aprobado · 전자결재' };
const OUT_NO_DED = new Set(['comida', 'ventas', 'entrega']);
const PAYROLL_CATEGORY = '급여';
const UNLOCK_TTL_MS = 10 * 60 * 1000;
const UNLOCK_MAX_FAILS = 5;
const UNLOCK_WINDOW_MS = 30 * 60 * 1000;
const OVERRIDE_KINDS = ['times', 'present', 'absent', 'rest', 'permiso_con_goce', 'permiso_sin_goce', 'incapacidad'];
const CONTRACT_TYPES = ['indeterminado', 'determinado', 'prueba', 'capacitacion', 'otro'];

// 감사 로그 — audit_log.action 은 정해진 목록(create·update·delete·export·page_view·login·login_fail…)만 받는다.
//   인사 세부 종류는 detail.hr 에 남긴다.
const HR_LOG_ACTION = {
  hr_employee_create: 'create', hr_contract_add: 'create', hr_punch_upload: 'create', hr_leave_request: 'create', hr_payroll_create: 'create', hr_payroll_approval_doc: 'create',
  hr_employee_update: 'update', hr_salary_set: 'update', hr_contract_file: 'update', hr_settings: 'update', hr_attendance_override: 'update',
  hr_payroll_deductions: 'update', hr_payroll_confirm: 'update', hr_payroll_reopen: 'update',
  hr_punch_note: 'update', hr_punch_delete: 'delete', hr_outing_request: 'create', hr_outing_cancel: 'delete', hr_deduct_decision: 'update',
  hr_employee_delete: 'delete', hr_salary_delete: 'delete', hr_contract_delete: 'delete', hr_attendance_override_delete: 'delete', hr_leave_cancel: 'delete', hr_payroll_delete: 'delete',
  hr_contract_view: 'export', hr_payroll_view_self: 'page_view', hr_payroll_unlock: 'login',
};
export function hrLog({ userId, kind, target = null, detail = null, result = 'success' }) {
  const fail = result === 'fail';
  const action = kind === 'hr_payroll_unlock' && fail ? 'login_fail' : (HR_LOG_ACTION[kind] || 'update');
  return logEvent({ userId, action, target, detail: { hr: kind, ...(detail || {}) }, result: fail ? 'denied' : 'success' });
}

export function mxToday() { return new Date(Date.now() - 6 * 3600 * 1000).toISOString().slice(0, 10); }
const clean = (s, max = 500) => (s == null ? null : (String(s).replace(/\u0000/g, '').trim().slice(0, max) || null));
const numOrNull = (v) => (v == null || v === '' ? null : (Number.isFinite(Number(v)) ? Number(v) : NaN));
const ymd = (v) => (v == null ? null : (v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10)));

class HrStop extends Error { constructor(status, body) { super(body && body.error); this.status = status; this.body = body; } }
const VAC_ADVANCE_MAX = 10;   // 휴가 선사용(다음 발생분에서 빌려 쓰기) 누적 한도(일) — 2026-12-09 디렉터 결정
// 휴가 신청 계획: 남은 휴가 · 신청 일수 · 모자라는 일수(선사용) · 다음 발생에서 차감 후
function vacPlan(bal, days) {
  const r1 = (v) => Math.round(v * 10) / 10;
  const after = r1(bal.available - days);
  const shortage = days > bal.available ? r1(days - Math.max(0, bal.available)) : 0;
  const ng = bal.next_grant || null;
  return { available: bal.available, balance: bal.balance, granted: r1(bal.opening + bal.granted), used: bal.used, pending: bal.pending,
    days, after, shortage, advance: shortage, advance_max: VAC_ADVANCE_MAX, over_limit: after < -VAC_ADVANCE_MAX,
    next_grant: ng, after_grant: ng ? r1(after + ng.days) : null,
    borrowed_before: bal.available < 0 ? r1(-bal.available) : 0 };
}
const stop = (status, error, extra) => { throw new HrStop(status, { error, ...(extra || {}) }); };
async function run(reply, fn) {
  try { return await fn(); } catch (e) {
    if (e instanceof HrStop) return reply.code(e.status).send(e.body);
    if (e instanceof ApprovalStop) return reply.code(400).send({ error: e.code, ...(e.extra || {}) });
    throw e;
  }
}
async function requireHr(req, reply) {
  if (!isHr(req.ctx && req.ctx.perm)) return reply.code(403).send({ error: 'hr_only' });
}

// ── 본인 급여 열람 토큰(HMAC) ─────────────────────────────────────────────
const unlockKey = () => String(config.jwtSecret || 'dev') + '|hr-unlock';
export function signUnlock(uid, now = Date.now()) {
  const exp = now + UNLOCK_TTL_MS;
  const sig = createHmac('sha256', unlockKey()).update(`${Number(uid)}.${exp}`).digest('hex');
  return { token: `${Number(uid)}.${exp}.${sig}`, exp };
}
export function verifyUnlock(token, uid, now = Date.now()) {
  const p = String(token || '').split('.');
  if (p.length !== 3) return false;
  const [u, exp, sig] = p;
  if (Number(u) !== Number(uid) || !(Number(exp) > now)) return false;
  const want = createHmac('sha256', unlockKey()).update(`${Number(u)}.${Number(exp)}`).digest('hex');
  const a = Buffer.from(sig, 'utf8'), b = Buffer.from(want, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

// ── 읽기 헬퍼 ──────────────────────────────────────────────────────────────
export async function loadSettings(q) {
  let r;
  try {
    r = (await q(`SELECT schedule, late_grace_min, week_start_dow, pay_offset_days, prima_vac_pct, hours_per_day, ot_min_minutes,
                         to_char(auto_present_from,'YYYY-MM-DD') AS auto_present_from, to_char(auto_present_to,'YYYY-MM-DD') AS auto_present_to,
                         auto_present_in, auto_present_out, pay_trial,
                         to_char(updated_at,'YYYY-MM-DD HH24:MI') AS updated_at FROM hr_settings WHERE id=1`)).rows[0] || {};
  } catch (e) {
    if (!(e && e.code === '42703')) throw e;   // 0362 전
    r = (await q(`SELECT schedule, late_grace_min, week_start_dow, pay_offset_days, prima_vac_pct, hours_per_day, ot_min_minutes,
                         to_char(updated_at,'YYYY-MM-DD HH24:MI') AS updated_at FROM hr_settings WHERE id=1`)).rows[0] || {};
  }
  const schedule = parseSchedule(r.schedule) || { 1: ['08:30', '17:30'], 2: ['08:30', '17:30'], 3: ['08:30', '17:30'], 4: ['08:30', '17:30'], 5: ['08:30', '17:30'] };
  const out = {
    schedule, late_grace_min: n(r.late_grace_min ?? 10), week_start_dow: n(r.week_start_dow || 1), pay_offset_days: n(r.pay_offset_days),
    prima_vac_pct: n(r.prima_vac_pct ?? 25), hours_per_day: n(r.hours_per_day || 8), ot_min_minutes: n(r.ot_min_minutes || 60),
    auto_present_from: r.auto_present_from || null, auto_present_to: r.auto_present_to || null,
    auto_present_in: r.auto_present_in || null, auto_present_out: r.auto_present_out || null,
    pay_trial: r.pay_trial === true,
    ...(await loadNominaSettings(q)),
    updated_at: r.updated_at || null,
  };
  out.week_hours_span = scheduleSpanHours(out.schedule);
  out.week_hours_eff = weekHoursOf(out);   // 시급 = 주급 ÷ 이 값
  return out;
}
// 0363 nómina 자동 계산 설정(컬럼 없으면 꺼짐)
async function loadNominaSettings(q) {
  const j = ((await q(`SELECT to_jsonb(s) AS j FROM hr_settings s WHERE id=1`)).rows[0] || {}).j || {};
  const raw = j.nomina_params && typeof j.nomina_params === 'object' ? j.nomina_params : {};
  return { week_hours: j.week_hours == null ? null : n(j.week_hours), week_hours_ready: 'week_hours' in j,
    nomina_auto: j.nomina_auto === true, nomina_ready: 'nomina_auto' in j, nomina_params: normParams(raw), nomina_params_raw: raw,
    allowances: normAllow(j.allowances), allowances_ready: 'allowances' in j,
    nomina_defaults: NOM_DEFAULTS, nomina_table_year: TABLE_YEAR };
}
// 0369 영업 지원금 설정 정리
const ALLOW_DEFAULT = { items: [
  { key: 'gasolina', label: 'Ayuda gasolina', monthly: 3000, taxable: true, sbc: false },
  { key: 'mantenimiento', label: 'Mantenimiento vehicular', monthly: 1000, taxable: true, sbc: false },
  { key: 'telefono', label: 'Ayuda teléfono', monthly: 500, taxable: true, sbc: false }], employees: [] };
function normAllow(a) {
  const o = a && typeof a === 'object' ? a : ALLOW_DEFAULT;
  const items = (Array.isArray(o.items) ? o.items : []).slice(0, 10).map((i, k) => ({
    key: String(i.key || `item${k + 1}`).replace(/[^a-z0-9_]/gi, '').slice(0, 30) || `item${k + 1}`,
    label: String(i.label || '').trim().slice(0, 60) || `Apoyo ${k + 1}`,
    monthly: Math.max(0, Math.min(1000000, round2(n(i.monthly)))), taxable: i.taxable !== false, sbc: i.sbc === true }));
  // 대상 직원 + 지원금 시작일·종료일(없으면 제한 없음). 예전 형식(숫자)도 받음
  const isD = (d) => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : null;
  const seen = new Set(); const employees = [];
  for (const e of (Array.isArray(o.employees) ? o.employees : [])) {
    const x = (e && typeof e === 'object') ? e : { id: e };
    const id = Number(x.id);
    if (!Number.isInteger(id) || id <= 0 || seen.has(id)) continue;
    seen.add(id); employees.push({ id, from: isD(x.from), to: isD(x.to) });
  }
  return { items, employees };
}
async function loadHolidays(q, from, to) {
  const rows = (await q(`SELECT to_char(holiday_date,'YYYY-MM-DD') AS d, name FROM hr_holidays WHERE holiday_date BETWEEN $1 AND $2 ORDER BY holiday_date`, [from, to])).rows;
  return { set: new Set(rows.map((r) => r.d)), rows };
}
const EMP_COLS = `e.id, e.user_id, e.emp_no, e.staff_no, e.name, e.rfc, e.curp, e.nss, to_char(e.hire_date,'YYYY-MM-DD') AS hire_date,
  to_char(e.leave_date,'YYYY-MM-DD') AS leave_date, e.dept, e.position, e.attendance_exempt,
  to_char(e.vac_base_date,'YYYY-MM-DD') AS vac_base_date, e.vac_base_days, e.note, e.updated_at,
  (to_jsonb(e)->>'sbc_override') AS sbc_override, (to_jsonb(e)->>'infonavit_seguro') AS infonavit_seguro, (to_jsonb(e)->>'infonavit_credito') AS infonavit_credito,
  (to_jsonb(e)->>'ajuste_saldo_ini') AS ajuste_saldo_ini, (to_jsonb(e)->>'payroll_exclude') AS payroll_exclude,
  (to_jsonb(e)->>'fiscal_name') AS fiscal_name, (to_jsonb(e)->>'cp_fiscal') AS cp_fiscal, (to_jsonb(e)->>'sat_workday') AS sat_workday,
  (to_jsonb(e)->>'sat_regime') AS sat_regime, (to_jsonb(e)->>'sat_bank') AS sat_bank, (to_jsonb(e)->>'bank_account') AS bank_account, (to_jsonb(e)->>'sat_state') AS sat_state`;   // 0363 · 0386 · 0387(없으면 NULL)
function normEmp(r) {
  if (!r) return null;
  return {
    id: Number(r.id), user_id: r.user_id == null ? null : Number(r.user_id), emp_no: r.emp_no || null, staff_no: r.staff_no || null, name: r.name,
    rfc: r.rfc || null, curp: r.curp || null, nss: r.nss || null, hire_date: r.hire_date, leave_date: r.leave_date || null,
    dept: r.dept || null, position: r.position || null, attendance_exempt: r.attendance_exempt === true,
    vac_base_date: r.vac_base_date || null, vac_base_days: n(r.vac_base_days), note: r.note || null,
    user_name: r.user_name || null, user_login: r.user_login || null,
    sbc_override: r.sbc_override == null || !(n(r.sbc_override) > 0) ? null : n(r.sbc_override),
    infonavit_seguro: n(r.infonavit_seguro), infonavit_credito: n(r.infonavit_credito), ajuste_saldo_ini: n(r.ajuste_saldo_ini),
    payroll_exclude: r.payroll_exclude === 'true',
    // 0386 주급 CFDI(Recibo de nómina)용
    fiscal_name: r.fiscal_name || null, cp_fiscal: r.cp_fiscal || null, sat_workday: r.sat_workday || '01', sat_regime: r.sat_regime || '02',
    sat_bank: r.sat_bank || null, bank_account: r.bank_account || null, sat_state: r.sat_state || null,
  };
}
async function loadEmployees(q, { ids = null } = {}) {
  const rows = (await q(
    `SELECT ${EMP_COLS}, u.name AS user_name, u.login_id AS user_login
       FROM hr_employees e LEFT JOIN users u ON u.id = e.user_id
      WHERE e.deleted_at IS NULL ORDER BY e.staff_no NULLS LAST, e.name, e.id`)).rows.map(normEmp);
  const out = ids ? rows.filter((e) => ids.includes(e.id)) : rows;
  const av = await loadAvisos(q);
  for (const e of out) e.infonavit_avisos = av.get(e.id) || [];
  return out;
}
async function loadEmployee(q, id) {
  const e = normEmp((await q(`SELECT ${EMP_COLS}, u.name AS user_name, u.login_id AS user_login
      FROM hr_employees e LEFT JOIN users u ON u.id = e.user_id WHERE e.id=$1 AND e.deleted_at IS NULL`, [id])).rows[0]);
  if (e) e.infonavit_avisos = (await loadAvisos(q, id)).get(e.id) || [];
  return e;
}
// 0367 Infonavit 통지서(Aviso) — 표가 없으면(마이그레이션 전) 빈 목록
let avisoTable = false;
async function loadAvisos(q, employeeId = null) {
  if (!avisoTable) {
    const r = await q(`SELECT to_regclass('hr_infonavit_avisos') IS NOT NULL AS ok`);
    avisoTable = !!(r.rows[0] && r.rows[0].ok);
    if (!avisoTable) return new Map();
  }
  const rows = (await q(`SELECT id, employee_id, kind, to_char(effective_from,'YYYY-MM-DD') AS effective_from, cuota_mensual, credito, folio,
                                to_char(aviso_date,'YYYY-MM-DD') AS aviso_date, note
                           FROM hr_infonavit_avisos ${employeeId ? 'WHERE employee_id=$1' : ''} ORDER BY effective_from, id`, employeeId ? [employeeId] : [])).rows;
  const by = new Map();
  for (const r of rows) {
    const k = Number(r.employee_id);
    if (!by.has(k)) by.set(k, []);
    by.get(k).push({ id: Number(r.id), kind: r.kind, effective_from: r.effective_from, cuota_mensual: r.cuota_mensual == null ? null : n(r.cuota_mensual),
      credito: r.credito || null, folio: r.folio || null, aviso_date: r.aviso_date || null, note: r.note || null });
  }
  return by;
}
// 오늘이 든 주의 Infonavit(주택보험 + 대출) — 급여 요약표·미리보기용
function infWeekNow(emp, settings, ymd) {
  const wk = weekOf(ymd, settings.week_start_dow);
  const a = infonavitAuto(emp, wk.start, wk.end);
  return round2(a.seguro + a.credito);
}
// 직원의 이번 기간 Infonavit 자동 금액 — 통지서가 있으면 통지서대로(주택보험은 공제가 살아 있는 주에만), 없으면 직원 정보의 주당 금액 × 재직 비율
export function infonavitAuto(emp, start, end, prorate = 1) {
  const av = emp && Array.isArray(emp.infonavit_avisos) ? emp.infonavit_avisos : [];
  if (av.length) {
    const c = infonavitCredit(av, start, end, emp.hire_date || null, emp.leave_date || null);
    return { seguro: c.days > 0 ? round2(n(emp.infonavit_seguro)) : 0, credito: c.credito, days: c.days, monthly: c.monthly, from_aviso: true };
  }
  return { seguro: round2(n(emp.infonavit_seguro) * prorate), credito: round2(n(emp.infonavit_credito) * prorate), from_aviso: false };
}
async function employeeOfUser(q, uid) {
  return normEmp((await q(`SELECT ${EMP_COLS} FROM hr_employees e WHERE e.user_id=$1 AND e.deleted_at IS NULL ORDER BY e.id DESC LIMIT 1`, [uid])).rows[0]);
}
async function loadSalaries(q) {
  const rows = (await q(`SELECT id, employee_id, to_char(effective_from,'YYYY-MM-DD') AS effective_from, basis, amount, daily_rate, note,
                                to_char(created_at,'YYYY-MM-DD') AS created_at FROM hr_salaries ORDER BY effective_from`)).rows;
  const by = new Map();
  for (const r of rows) {
    const k = Number(r.employee_id);
    if (!by.has(k)) by.set(k, []);
    // 세전으로 넣은 월급·주급은 저장값 대신 현재 규칙(월 ÷30.4 · 주 ÷7, 센트 아래 버림)으로 다시 계산 — 마이그레이션 여부와 무관하게 CONTPAQi 와 같게
    const net = /세전 역산/.test(r.note || '');
    const daily = (r.basis === 'monthly' || r.basis === 'weekly') && !net ? dailyFromBasis(r.basis, r.amount) : n(r.daily_rate);
    by.get(k).push({ id: Number(r.id), effective_from: r.effective_from, basis: r.basis, amount: n(r.amount), daily_rate: daily, stored_daily: n(r.daily_rate), note: r.note || null, created_at: r.created_at });
  }
  return by;
}
async function loadContracts(q, employeeId = null) {
  const rows = (await q(
    `SELECT id, employee_id, contract_type, to_char(start_date,'YYYY-MM-DD') AS start_date, to_char(end_date,'YYYY-MM-DD') AS end_date,
            note, file_name, mime_type, file_size, to_char(created_at,'YYYY-MM-DD') AS created_at
       FROM hr_contracts WHERE deleted_at IS NULL ${employeeId ? 'AND employee_id=$1' : ''} ORDER BY start_date DESC, id DESC`,
    employeeId ? [employeeId] : [])).rows;
  return rows.map((r) => ({
    id: Number(r.id), employee_id: Number(r.employee_id), contract_type: r.contract_type, type_label: CONTRACT_LABEL[r.contract_type] || r.contract_type,
    start_date: r.start_date, end_date: r.end_date || null, note: r.note || null,
    file_name: r.file_name || null, mime_type: r.mime_type || null, file_size: r.file_size == null ? null : Number(r.file_size), created_at: r.created_at,
  }));
}
// 출퇴근 원본: Map emp_no → Map date → [{ id, t:'HH:MM:SS', s: 상태|null, note }]
//   s: 0=출근 1=퇴근 2=외출 3=복귀 4·5=연장 · null=파일 업로드(상태 모름)
async function loadPunches(q, from, to) {
  const rows = (await q(
    `SELECT id, emp_no, to_char(punched_at,'YYYY-MM-DD') AS d, to_char(punched_at,'HH24:MI:SS') AS t, punch_state AS s, note, out_cat, out_deduct,
            (to_jsonb(hr_punches)->>'punch_state_orig') AS s0, (to_jsonb(hr_punches)->>'state_fixed_at') AS fixed_at
       FROM hr_punches WHERE punched_at >= $1 AND punched_at < $2 ORDER BY punched_at`,
    [from + ' 00:00:00', addDays(to, 1) + ' 00:00:00'])).rows;
  const by = new Map();
  for (const r of rows) {
    if (!by.has(r.emp_no)) by.set(r.emp_no, new Map());
    const m = by.get(r.emp_no);
    if (!m.has(r.d)) m.set(r.d, []);
    m.get(r.d).push({ id: Number(r.id), t: r.t, s: r.s == null ? null : Number(r.s), note: r.note || null,
      s0: r.fixed_at ? (r.s0 == null ? null : Number(r.s0)) : undefined,   // 0408 구분을 바꾼 기록 — 원래 구분
      cat: r.out_cat || null, deduct: r.out_deduct == null ? null : r.out_deduct === true });
  }
  return by;
}
// 외출(2)·복귀(3) 짝짓기 → [{ out, in, min }] · 복귀 없으면 in=null
export function pairBreaks(list) {
  const hm = (t) => String(t).slice(0, 5);
  const secs = (t) => { const [h, m, x] = String(t).split(':').map(Number); return h * 3600 + m * 60 + (x || 0); };
  // 사유·구분은 외출(나가기) 기록에 붙는다 — 나가기가 없으면 복귀 기록에. 시간은 초 단위.
  // 복귀(3)를 안 찍고 다른 기록(퇴근 등)이 오면 그 시각에 외출을 자동 마감한다(auto) — 외근 후 바로 퇴근.
  const mk = (o, i, auto = false) => {
    const sec = o && i ? Math.max(0, secs(i.t) - secs(o.t)) : 0;
    const h = o || i;
    return { out: o ? hm(o.t) : null, in: i ? hm(i.t) : null, auto, sec, min: Math.floor(sec / 60),
      id: h.id ?? null, note: (o && o.note) || (i && i.note) || null, cat: h.cat || null, deduct: h.deduct ?? null };
  };
  const out = [];
  let open = null;
  for (const p of list) {
    if (p.s === 2) { if (open) out.push(mk(open, null)); open = p; }
    else if (p.s === 3) { out.push(mk(open, p)); open = null; }
    else if (open) { out.push(mk(open, p, true)); open = null; }
  }
  if (open) out.push(mk(open, null));
  return out;
}

async function loadOverrides(q, from, to) {
  const rows = (await q(
    `SELECT o.id, o.employee_id, to_char(o.work_date,'YYYY-MM-DD') AS d, o.kind, o.in_time, o.out_time, o.note,
            u.name AS by_name, to_char(o.updated_at,'YYYY-MM-DD HH24:MI') AS at
       FROM hr_day_overrides o LEFT JOIN users u ON u.id = COALESCE(o.updated_by, o.created_by)
      WHERE o.work_date BETWEEN $1 AND $2`, [from, to])).rows;
  const by = new Map();
  for (const r of rows) by.set(`${Number(r.employee_id)}|${r.d}`, { id: Number(r.id), kind: r.kind, in_time: r.in_time, out_time: r.out_time, note: r.note, by: r.by_name, at: r.at });
  return by;
}
// 0353 칸(본인 공제 희망·대체 방안·승인자 결정) — 마이그레이션 전이면 NULL 로 읽는다
let LEAVE_X = `l.deduct_pref, l.alt_plan, l.decided_deduct`;
let OUT_X = `o.alt_plan, o.decided_deduct`;
// 휴가 신청 + 결재 상태(재기안은 최신 버전으로 따라감)
async function loadLeaves(q, { employeeId = null, from = null, to = null } = {}) {
  const cond = [], args = [];
  if (employeeId) { args.push(employeeId); cond.push(`l.employee_id=$${args.length}`); }
  if (from) { args.push(from); cond.push(`l.end_date >= $${args.length}`); }
  if (to) { args.push(to); cond.push(`l.start_date <= $${args.length}`); }
  const rows = (await q(
    `SELECT l.id, l.employee_id, l.leave_type, to_char(l.start_date,'YYYY-MM-DD') AS start_date, to_char(l.end_date,'YYYY-MM-DD') AS end_date,
            l.days, l.reason, l.document_id, l.cancelled_at, to_char(l.created_at,'YYYY-MM-DD') AS created_at, e.name AS employee_name,
            ${LEAVE_X} FROM hr_leave_requests l JOIN hr_employees e ON e.id = l.employee_id
      ${cond.length ? 'WHERE ' + cond.join(' AND ') : ''} ORDER BY l.start_date DESC, l.id DESC`, args)).rows;
  const out = [];
  for (const r of rows) {
    let doc = null;
    if (r.document_id) {
      const cur = await resolveCurrentDoc(q, Number(r.document_id));
      doc = (await q(`SELECT id, doc_no, status, exec_status, deleted_at FROM approval_documents WHERE id=$1`, [cur])).rows[0] || null;
    }
    const dph = docPhase(doc);
    out.push({
      id: Number(r.id), employee_id: Number(r.employee_id), employee_name: r.employee_name, leave_type: r.leave_type,
      type_label: LEAVE_LABEL[r.leave_type] || r.leave_type, start_date: r.start_date, end_date: r.end_date, days: n(r.days),
      reason: r.reason || null, created_at: r.created_at, cancelled: !!r.cancelled_at,
      document_id: doc ? Number(doc.id) : (r.document_id ? Number(r.document_id) : null), doc_no: doc ? doc.doc_no : null,
      doc_phase: dph, phase: leavePhase(dph, !!r.cancelled_at),
      deduct_pref: r.deduct_pref || null, alt_plan: r.alt_plan || null, decided_deduct: r.decided_deduct == null ? null : r.decided_deduct === true,
      // 허가(permiso)는 승인자 결정이 유급/무급을 정한다(결정 전이면 신청 종류 그대로)
      effective_type: r.leave_type !== 'vacaciones' && r.decided_deduct != null ? (r.decided_deduct === true ? 'permiso_sin_goce' : 'permiso_con_goce') : r.leave_type,
    });
  }
  return out;
}

// 외출 신청 + 결재 상태(휴가와 같은 방식)
async function loadOutings(q, { employeeId = null, from = null, to = null } = {}) {
  const cond = [], args = [];
  if (employeeId) { args.push(employeeId); cond.push(`o.employee_id=$${args.length}`); }
  if (from) { args.push(from); cond.push(`o.work_date >= $${args.length}`); }
  if (to) { args.push(to); cond.push(`o.work_date <= $${args.length}`); }
  let rows = [];
  try {
    rows = (await q(
      `SELECT o.id, o.employee_id, to_char(o.work_date,'YYYY-MM-DD') AS work_date, to_char(o.time_from,'HH24:MI') AS time_from,
              to_char(o.time_to,'HH24:MI') AS time_to, o.reason, o.deduct_pref, o.document_id, o.cancelled_at,
              to_char(o.created_at,'YYYY-MM-DD') AS created_at, e.name AS employee_name, ${OUT_X}
         FROM hr_outing_requests o JOIN hr_employees e ON e.id = o.employee_id
        ${cond.length ? 'WHERE ' + cond.join(' AND ') : ''} ORDER BY o.work_date DESC, o.id DESC`, args)).rows;
  } catch (e) { if (e && e.code === '42P01') return []; throw e; }   // 0352 전
  const out = [];
  for (const r of rows) {
    let doc = null;
    if (r.document_id) {
      const cur = await resolveCurrentDoc(q, Number(r.document_id));
      doc = (await q(`SELECT id, doc_no, status, exec_status, deleted_at FROM approval_documents WHERE id=$1`, [cur])).rows[0] || null;
    }
    const dph = docPhase(doc);
    out.push({
      id: Number(r.id), employee_id: Number(r.employee_id), employee_name: r.employee_name, work_date: r.work_date,
      time_from: r.time_from, time_to: r.time_to || null, reason: r.reason || null, deduct_pref: r.deduct_pref, created_at: r.created_at,
      alt_plan: r.alt_plan || null, decided_deduct: r.decided_deduct == null ? null : r.decided_deduct === true,
      cancelled: !!r.cancelled_at, document_id: doc ? Number(doc.id) : (r.document_id ? Number(r.document_id) : null), doc_no: doc ? doc.doc_no : null,
      doc_phase: dph, phase: leavePhase(dph, !!r.cancelled_at),
    });
  }
  return out;
}
// 외출 1건 판정: 전자결재 외출신청(시각 일치) → 사유 구분 → 미정
//   ded: true=공제 · false=공제 없음 · null=미정(확인 필요)
function resolveBreak(b, reqs) {
  const mm = (hm) => { if (!hm) return null; const [h, m] = hm.split(':').map(Number); return h * 60 + m; };
  const t = mm(b.out || b.in);
  const req = t == null ? null : (reqs || []).find((r) => r.phase !== 'void' && t >= mm(r.time_from) - 30 && t <= (r.time_to ? mm(r.time_to) + 30 : 24 * 60));
  if (req) {
    b.cat = 'aprobado';
    b.req = { id: req.id, document_id: req.document_id, doc_no: req.doc_no, phase: req.phase, doc_phase: req.doc_phase, deduct_pref: req.deduct_pref, decided_deduct: req.decided_deduct };
    // 승인된 신청: 승인자 결정 → (결정 없는 옛 신청이면) 본인 희망
    b.ded = req.phase === 'approved' ? (req.decided_deduct != null ? req.decided_deduct : req.deduct_pref === 'deduct') : null;
    b.basis = req.phase === 'approved' ? 'request' : 'request_pending';
  } else if (b.cat && OUT_NO_DED.has(b.cat)) { b.ded = false; b.basis = 'category'; }
  else if (b.cat === 'personal' || b.cat === 'aprobado') { b.ded = b.deduct; b.basis = b.deduct == null ? 'undecided' : 'manual'; }
  else { b.ded = null; b.basis = 'no_category'; }
  return b;
}

// ── 근태 계산(직원 × 날짜) ────────────────────────────────────────────────
export async function attendance(q, from, to, employees, settings = null) {
  settings = settings || await loadSettings(q);
  const hol = await loadHolidays(q, from, to);
  const punches = await loadPunches(q, from, to);
  const outReqs = new Map();
  for (const r of await loadOutings(q, { from, to })) {
    if (r.phase === 'void') continue;
    const k = `${r.employee_id}|${r.work_date}`;
    if (!outReqs.has(k)) outReqs.set(k, []);
    outReqs.get(k).push(r);
  }
  const ovr = await loadOverrides(q, from, to);
  const leaves = (await loadLeaves(q, { from, to })).filter((l) => l.phase === 'approved');
  const leaveBy = new Map();
  for (const l of leaves) for (const d of dateRange(l.start_date, l.end_date)) leaveBy.set(`${l.employee_id}|${d}`, l.effective_type || l.leave_type);
  const days = dateRange(from, to);
  const todayMx = mxToday();
  return {
    settings, holidays: hol.rows,
    rows: employees.map((emp) => ({
      employee_id: emp.id, name: emp.name, emp_no: emp.emp_no, staff_no: emp.staff_no, attendance_exempt: emp.attendance_exempt,
      days: days.map((d) => {
        const all = (emp.emp_no && punches.get(emp.emp_no) ? (punches.get(emp.emp_no).get(d) || []) : []).slice();
        // 외출(2)을 찍고 그 뒤로 아무 기록이 없으면(외근 후 바로 퇴근) — 근무시간표 끝 시각에 자동 퇴근으로 본다.
        //   오늘은 그 시각이 지난 뒤에만. 원본 기록은 그대로이고 화면·계산에서만 쓰는 가상 기록이다.
        let autoOut = false;
        {
          const schD = settings.schedule[String(isoDow(d))] || null;
          const lastP = all[all.length - 1];
          const nowMx = new Date(Date.now() - 6 * 3600 * 1000).toISOString();
          const past = d < nowMx.slice(0, 10) || (d === nowMx.slice(0, 10) && schD && nowMx.slice(11, 16) >= schD[1]);
          if (lastP && lastP.s === 2 && schD && past && lastP.t.slice(0, 5) < schD[1]) { all.push({ id: null, t: schD[1] + ':00', s: 1, synthetic: true }); autoOut = true; }
        }
        // 출근·퇴근 판정에는 외출(2)·복귀(3) 기록을 빼고 쓴다(그것뿐이면 전부 사용)
        const main = all.filter((x) => x.s !== 2 && x.s !== 3);
        const p = (main.length ? main : all).map((x) => x.t);
        const o = ovr.get(`${emp.id}|${d}`) || null;
        const ev = evaluateDay({ date: d, emp, schedule: settings.schedule, settings, holidays: hol.set, punches: p, override: o, leave: leaveBy.get(`${emp.id}|${d}`) || null });
        const real = all.filter((x) => !x.synthetic);
        ev.punches = real.map((x) => x.t.slice(0, 5));
        ev.punch_states = real.map((x) => x.s);
        ev.punch_ids = real.map((x) => x.id);
        ev.punch_fixed = real.map((x) => x.s0 !== undefined);              // 0408 구분을 바꾼 기록인가
        ev.punch_orig = real.map((x) => (x.s0 === undefined ? null : x.s0));   // 0408 바꾼 기록의 원래 구분
        ev.auto_out = autoOut;
        ev.breaks = pairBreaks(all).map((b) => resolveBreak(b, outReqs.get(`${emp.id}|${d}`)));
        ev.break_sec = ev.breaks.reduce((t, b) => t + b.sec, 0);
        ev.break_min = Math.floor(ev.break_sec / 60);
        ev.outing_ded_min = ev.breaks.filter((b) => b.ded === true).reduce((t, b) => t + b.min, 0);
        ev.outing_pending = ev.breaks.filter((b) => b.ded == null).length;
        // 확인 필요: 사유 미정 외출 · 조퇴(근무시간표 끝보다 일찍 퇴근) — 보정(override)·타각 제외 직원은 그대로
        ev.check = [];
        const sch = settings.schedule[String(isoDow(d))] || null;
        if (!o && !emp.attendance_exempt && ev.source === 'punch' && ['present', 'incomplete'].includes(ev.status)) {
          if (ev.outing_pending) ev.check.push(`외출 사유·공제 미정 ${ev.outing_pending}건`);
          if (sch && ev.out) {
            const [eh, em] = sch[1].split(':').map(Number), [oh, om] = ev.out.split(':').map(Number);
            const early = (eh * 60 + em) - (oh * 60 + om);
            if (early > n(settings.late_grace_min)) { ev.early_min = early; ev.check.push(`조퇴 ${early}분`); }
          }
          if (ev.check.length && ev.status === 'present') ev.status = 'incomplete';
        }
        // 0362 기본 출근 처리(지문기 시험 기간) — 보정·승인 휴가가 없는 근무일은 고정 시각 「출근」으로 표시. 원본 기록(punches)은 그대로 보여준다.
        if (!o && !leaveBy.get(`${emp.id}|${d}`) && forcedPresentApplies(settings, emp, d, todayMx, !!settings.schedule[String(isoDow(d))], hol.set.has(d))) {
          Object.assign(ev, { status: 'present', in: settings.auto_present_in, out: settings.auto_present_out, late_min: 0, ot_min: 0, worked_off: false,
            source: 'forced', breaks: [], break_sec: 0, break_min: 0, outing_ded_min: 0, outing_pending: 0, check: [], early_min: undefined, auto_out: false });
        }
        ev.override = o;
        return ev;
      }),
    })),
  };
}

// 그 기간 급여 대상: 재직 기간이 겹치는 직원
const inPeriod = (e, from, to) => e.hire_date <= to && (!e.leave_date || e.leave_date >= from);

// ── 급여 run 계산(임시 상태에서만) ────────────────────────────────────────
async function computeRun(q, runRow, uid) {
  if (runRow.kind === 'aguinaldo') return computeAguinaldoRun(q, runRow, uid);   // 0392
  const from = runRow.period_start, to = runRow.period_end;
  const settings = await loadSettings(q);
  const emps = (await loadEmployees(q)).filter((e) => inPeriod(e, from, to) && !e.payroll_exclude);   // 0368 주급 제외 직원은 계산 안 함
  const sal = await loadSalaries(q);
  const att = await attendance(q, from, to, emps, settings);
  const W = workdaysPerWeek(settings.schedule);
  const prev = new Map((await q(`SELECT * FROM hr_payroll_lines WHERE run_id=$1`, [runRow.id])).rows.map((r) => [Number(r.employee_id), r]));
  const skipped = [];
  const keep = new Set();
  for (const row of att.rows) {
    const s = sal.get(row.employee_id) || [];
    const emp0 = emps.find((e) => e.id === row.employee_id) || {};
    const firstAnniv = isYmd(emp0.hire_date) ? anniversary(emp0.hire_date, 1) : null;   // 입사 1년 되는 날 — 이전 휴가는 prima 없음
    const days = row.days.map((d) => ({ ...d, rate: d.status === 'na' ? 0 : rateOn(s, d.date), no_prima: d.status === 'vacation' && (!firstAnniv || d.date < firstAnniv) }));
    if (days.some((d) => d.status !== 'na' && !(d.rate > 0))) { skipped.push({ employee_id: row.employee_id, name: row.name, reason: 'no_salary' }); continue; }
    const p = prev.get(row.employee_id);
    const manual = p ? {
      ot_manual: p.ot_manual === true, ot_hours: p.ot_manual === true ? n(p.ot_hours) : null,
      other_earn: n(p.other_earn), isr: p.isr, imss: p.imss, other_ded: n(p.other_ded),
    } : {};
    const c = calcWeek(days, settings, W, manual);
    const emp = emps.find((e) => e.id === row.employee_id) || {};
    const nm = applyNomina({ ...c, ded_manual: !!(p && p.ded_manual === true),
      inf_seguro_manual: p && p.inf_seguro_manual != null ? n(p.inf_seguro_manual) : null, inf_credito_manual: p && p.inf_credito_manual != null ? n(p.inf_credito_manual) : null }, emp, settings, runRow,
      settings.nomina_auto ? await prevSaldo(q, emp, runRow.period_end, runRow.id) : 0);
    c.isr = nm.isr; c.imss = nm.imss; c.net = nm.net; c.gross = nm.gross;
    const detail = JSON.stringify(days.map((d) => ({ d: d.date, s: d.status, i: d.in, o: d.out, l: d.late_min, x: d.ot_min, r: d.rate, w: d.worked_off || undefined, om: d.outing_ded_min || undefined })));
    const vals = [c.daily_rate, c.days_employed, c.workdays, c.worked_days, c.absent_days, c.unpaid_days, c.vacation_days, c.paid_leave_days,
      c.holiday_days, c.late_count, c.late_minutes, c.incomplete_days, c.ot_auto_hours, c.ot_hours, c.base_pay, c.absence_ded, c.unpaid_ded,
      c.ot_pay, c.prima_vac, c.other_earn, c.gross, c.isr, c.imss, c.other_ded, c.net, detail, uid, c.outing_minutes, c.outing_ded];
    let lineId = p ? p.id : null;
    if (p) {
      await q(`UPDATE hr_payroll_lines SET daily_rate=$1, days_employed=$2, workdays=$3, worked_days=$4, absent_days=$5, unpaid_days=$6,
                 vacation_days=$7, paid_leave_days=$8, holiday_days=$9, late_count=$10, late_minutes=$11, incomplete_days=$12,
                 ot_auto_hours=$13, ot_hours=$14, base_pay=$15, absence_ded=$16, unpaid_ded=$17, ot_pay=$18, prima_vac=$19,
                 other_earn=$20, gross=$21, isr=$22, imss=$23, other_ded=$24, net=$25, detail=$26, updated_by=$27,
                 outing_minutes=$28, outing_ded=$29, updated_at=now()
               WHERE id=$30`, [...vals, p.id]);
    } else {
      lineId = (await q(`INSERT INTO hr_payroll_lines (daily_rate, days_employed, workdays, worked_days, absent_days, unpaid_days, vacation_days,
                 paid_leave_days, holiday_days, late_count, late_minutes, incomplete_days, ot_auto_hours, ot_hours, base_pay, absence_ded,
                 unpaid_ded, ot_pay, prima_vac, other_earn, gross, isr, imss, other_ded, net, detail, updated_by, outing_minutes, outing_ded, run_id, employee_id)
               VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30,$31) RETURNING id`,
        [...vals, runRow.id, row.employee_id])).rows[0].id;
    }
    await saveNomina(q, lineId, nm);
    keep.add(row.employee_id);
  }
  for (const [eid, p] of prev) if (!keep.has(eid)) await q(`DELETE FROM hr_payroll_lines WHERE id=$1`, [p.id]);
  if (await hasNominaCols(q)) await q(`UPDATE hr_payroll_runs SET nomina_auto=$2 WHERE id=$1`, [runRow.id, settings.nomina_auto === true]);
  try { await q(`UPDATE hr_payroll_runs SET updated_at=now(), pay_trial=$2 WHERE id=$1`, [runRow.id, settings.pay_trial === true]); }
  catch (e) { if (!(e && e.code === '42703')) throw e; await q(`UPDATE hr_payroll_runs SET updated_at=now() WHERE id=$1`, [runRow.id]); }
  return { skipped, pay_trial: settings.pay_trial === true };
}
// ── 0392 WEEK AGUINALDO ────────────────────────────────────────────────
//   대상 = 그 해 재직(입사 ≤ 12/31) · 지급일 전에 퇴사하지 않음 · 주급 제외 직원 아님 · 지급일 기준 일급이 있음
function aguiEligible(e, year, pay) {
  if (e.payroll_exclude) return false;
  if (!e.hire_date || e.hire_date > `${year}-12-31`) return false;
  if (e.leave_date && e.leave_date < pay) return false;   // 퇴사자는 Finiquito 로
  return true;
}
// 0397 급여·아기날도 지급승인 문서의 직원별 회차(미래자금계획에 사람별 예정)
async function payrollPerPerson(q, r, lines) {
  const tag = r.kind === 'aguinaldo' ? `Aguinaldo ${r.agui_year || String(r.pay_date).slice(0, 4)}` : `Nómina W${weekNoOf(r.period_start, (await loadSettings(q)).week_start_dow)}`;
  return lines.filter((l) => round2(l.net) > 0)
    .map((l) => ({ due_date: r.pay_date, amount: round2(l.net), label: `${tag} · ${l.staff_no ? '#' + l.staff_no + ' ' : ''}${l.name}` }));
}
// 서버 시작 때 한 번: 이미 만든 급여 지급승인 문서(한 줄)를 직원별 회차로 — 아직 집행·실적 연결이 없는 것만
async function splitOldPayrollDocs(log) {
  try {
    const runs = (await query(`SELECT r.id FROM hr_payroll_runs r JOIN approval_documents d ON d.id=r.document_id
                                WHERE r.deleted_at IS NULL AND r.status='confirmed' AND d.deleted_at IS NULL AND d.status IN ('draft','progress','approved')
                                  AND (SELECT count(*) FROM approval_payments p WHERE p.document_id=d.id) = 1`)).rows.map((x) => Number(x.id));
    let done = 0;
    for (const id of runs) {
      await withTx(async (c) => {
        const q = c.query.bind(c);
        const r = await loadRun(q, id);
        const per = await payrollPerPerson(q, r, await runLines(q, id));
        const x = await splitPaymentsByPerson(q, r.document_id, per);
        if (x.ok) done++;
      });
    }
    if (done && log) log.info({ done }, 'hr: 급여 지급승인 문서를 직원별 회차로 나눔');
  } catch (e) { if (log) log.warn({ err: e && e.message }, 'hr: 급여 문서 직원별 회차 나누기 실패'); }
}
// 0397 화면의 「Week 51」과 같은 주 번호(그 해 첫 주 = 1/1 이 든 주)
function weekNoOf(start, dow = 1) {
  const end = addDays(start, 6), fs = weekOf(end.slice(0, 4) + '-01-01', dow).start;
  return Math.round((Date.parse(start + 'T00:00:00Z') - Date.parse(fs + 'T00:00:00Z')) / 604800000) + 1;
}
const r2x = (v) => Math.round((Number(v) + Number.EPSILON) * 100) / 100;
export function aguiLineCalc(l, emp, settings, run, prev) {
  const x = calcAguinaldo({ sd: l.daily_rate, year: run.agui_year || Number(String(run.pay_date).slice(0, 4)), pay_date: run.pay_date,
    hire_date: emp.hire_date, leave_date: emp.leave_date, sbc_override: emp.sbc_override, params: settings.nomina_params,
    other_earn: l.other_earn, other_ded: l.other_ded, isr_manual: l.ded_manual === true ? l.isr : null, ajuste_prev: settings.nomina_auto ? prev : 0,
    days_override: l.agui_days_manual == null ? null : n(l.agui_days_manual) });
  if (!settings.nomina_auto) { x.ded = { ...x.ded, ajuste_neto: 0, ajuste_saldo: 0, total: r2x(x.ded.isr + x.ded.otras) }; x.net = r2x(x.perc.total - x.ded.isr - x.ded.otras); }
  return { gross: x.perc.total, net: x.net, isr: x.ded.isr, imss: 0, infonavit: 0, ajuste_neto: x.ded.ajuste_neto, ajuste_saldo: x.ded.ajuste_saldo,
    sbc: x.sbc, employer_total: 0, nomina: x, ded_manual: l.ded_manual === true, base_pay: x.perc.aguinaldo, days: x.agui.days };
}
async function computeAguinaldoRun(q, runRow, uid) {
  const settings = await loadSettings(q);
  const year = runRow.agui_year || Number(String(runRow.pay_date).slice(0, 4));
  const emps = (await loadEmployees(q)).filter((e) => aguiEligible(e, year, runRow.pay_date));
  const sal = await loadSalaries(q);
  const prev = new Map((await q(`SELECT * FROM hr_payroll_lines WHERE run_id=$1`, [runRow.id])).rows.map((r) => [Number(r.employee_id), r]));
  const skipped = [], keep = new Set();
  for (const emp of emps) {
    const sd = rateOn(sal.get(emp.id) || [], runRow.pay_date);
    if (!(sd > 0)) { skipped.push({ employee_id: emp.id, name: emp.name, reason: 'no_salary' }); continue; }
    const p = prev.get(emp.id);
    const l = { daily_rate: sd, other_earn: p ? n(p.other_earn) : 0, other_ded: p ? n(p.other_ded) : 0, isr: p ? p.isr : null,
      ded_manual: !!(p && p.ded_manual === true), agui_days_manual: p && p.agui_days_manual != null ? n(p.agui_days_manual) : null };
    const t = aguiLineCalc(l, emp, settings, runRow, await prevSaldo(q, emp, runRow.period_end, runRow.id));
    const vals = [sd, Math.round(t.days), t.base_pay, l.other_earn, t.gross, t.isr, 0, l.other_ded, t.net, uid];
    let lineId = p ? p.id : null;
    if (p) {
      await q(`UPDATE hr_payroll_lines SET daily_rate=$1, days_employed=$2, workdays=0, worked_days=0, absent_days=0, unpaid_days=0, vacation_days=0,
                 paid_leave_days=0, holiday_days=0, late_count=0, late_minutes=0, incomplete_days=0, ot_auto_hours=0, ot_hours=0,
                 base_pay=$3, absence_ded=0, unpaid_ded=0, ot_pay=0, prima_vac=0, other_earn=$4, gross=$5, isr=$6, imss=$7, other_ded=$8, net=$9,
                 detail='[]', updated_by=$10, outing_minutes=0, outing_ded=0, updated_at=now() WHERE id=$11`, [...vals, p.id]);
    } else {
      lineId = (await q(`INSERT INTO hr_payroll_lines (daily_rate, days_employed, base_pay, other_earn, gross, isr, imss, other_ded, net, updated_by, detail, run_id, employee_id)
                          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'[]',$11,$12) RETURNING id`, [...vals, runRow.id, emp.id])).rows[0].id;
    }
    await saveNomina(q, lineId, t);
    keep.add(emp.id);
  }
  for (const [eid, p] of prev) if (!keep.has(eid)) await q(`DELETE FROM hr_payroll_lines WHERE id=$1`, [p.id]);
  await q(`UPDATE hr_payroll_runs SET nomina_auto=$2, updated_at=now() WHERE id=$1`, [runRow.id, settings.nomina_auto === true]);
  return { skipped, pay_trial: false };
}
// 아기날도 줄 수동 입력: 기타 지급·기타 공제·ISR(수동/자동)·재직일(수동/자동)
async function saveAguiLine(q, l, run, b, uid) {
  const settings = await loadSettings(q);
  const emp = await loadEmployee(q, Number(l.employee_id)) || {};
  const oe = 'other_earn' in b ? n(b.other_earn) : n(l.other_earn), od = 'other_ded' in b ? n(b.other_ded) : n(l.other_ded);
  if (!(oe >= 0) || !(od >= 0)) stop(400, 'bad_amount');
  let manual = l.ded_manual === true, isr = l.isr == null ? null : n(l.isr);
  if (b.ded_auto === true) manual = false;
  else if (b.isr != null && b.isr !== '') { const v = Number(b.isr); if (!(v >= 0)) stop(400, 'bad_deduction'); if (manual || round2(v) !== round2(n(l.isr))) { manual = true; isr = round2(v); } }
  let days = l.agui_days_manual == null ? null : n(l.agui_days_manual);
  if ('agui_days' in b) {
    if (b.agui_days === null || b.agui_days === '') days = null;
    else { const v = Number(b.agui_days); if (!(v >= 0 && v <= 366)) stop(400, 'bad_days'); days = round2(v); }
  }
  const cur = { daily_rate: n(l.daily_rate), other_earn: round2(oe), other_ded: round2(od), isr, ded_manual: manual, agui_days_manual: days };
  const t = aguiLineCalc(cur, emp, settings, run, await prevSaldo(q, emp, run.period_end, run.id));
  const base = [l.id, cur.other_earn, t.isr, cur.other_ded, t.gross, t.net, t.base_pay, Math.round(t.days), uid];
  if (b.keep_memo) await q(`UPDATE hr_payroll_lines SET other_earn=$2, isr=$3, imss=0, other_ded=$4, gross=$5, net=$6, base_pay=$7, days_employed=$8, updated_by=$9, updated_at=now() WHERE id=$1`, base);
  else await q(`UPDATE hr_payroll_lines SET other_earn=$2, isr=$3, imss=0, other_ded=$4, gross=$5, net=$6, base_pay=$7, days_employed=$8, updated_by=$9, updated_at=now(),
                  other_earn_memo=$10, other_ded_memo=$11 WHERE id=$1`, [...base, clean(b.other_earn_memo, 200), clean(b.other_ded_memo, 200)]);
  if (await hasAguiCols(q)) await q(`UPDATE hr_payroll_lines SET agui_days_manual=$2 WHERE id=$1`, [l.id, days]);
  await saveNomina(q, l.id, t);
  return { ok: true, gross: t.gross, net: t.net, isr: t.isr, imss: 0, ded_manual: manual };
}
let aguiCols = false;
async function hasAguiCols(q) {
  if (aguiCols) return true;
  const r = await q(`SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name='hr_payroll_lines' AND column_name='agui_days_manual'`);
  aguiCols = r.rows.length > 0;
  return aguiCols;
}
// 수동 입력만 바뀐 줄 다시 합산(근태는 저장된 값 그대로)
function recalcLineTotals(l) {
  const gross = round2(n(l.base_pay) - n(l.absence_ded) - n(l.unpaid_ded) - n(l.outing_ded) + n(l.ot_pay) + n(l.prima_vac) + n(l.other_earn));
  const net = round2(gross - n(l.isr) - n(l.imss) - n(l.other_ded));
  return { gross, net };
}
// 0363 nómina — 줄(근태 결과 + 수동 입력) → ISR·IMSS·Infonavit·반올림·회사 부담·실수령
//   자동 계산이 꺼져 있으면 예전 방식(ISR·IMSS 는 입력값, Infonavit·반올림 없음)
export function applyNomina(l, emp, settings, run, prevSaldo = 0) {
  const t = recalcLineTotals(l);
  const off = { gross: t.gross, net: t.net, isr: l.isr == null || l.isr === '' ? null : round2(l.isr), imss: l.imss == null || l.imss === '' ? null : round2(l.imss),
    infonavit: 0, ajuste_neto: 0, sbc: null, employer_total: 0, nomina: null, ded_manual: false };
  if (!settings || settings.nomina_auto !== true) return off;
  const sd = n(l.daily_rate);
  const emp7 = Math.max(0, n(l.days_employed));
  const absDays = n(l.absence_ded) > 0 ? n(l.absent_days) : 0;        // 시험 운영이면 공제 0 → IMSS 일수도 그대로
  const unpDays = n(l.unpaid_ded) > 0 ? n(l.unpaid_days) : 0;
  // CONTPAQi 방식: 주 6일분 Sueldo + Séptimo(일한 날 ÷ 6) — 주 중 입사·퇴사는 재직일(최대 6)로 비례, 결근·무급은 그날 일급 + séptimo 1/6
  const dias = emp7 >= 7 ? 6 : Math.min(6, emp7);
  const dWork = Math.max(0, dias - absDays - unpDays);
  const septimo = round2(sd * dWork / 6);
  const salary = round2(sd * dWork - n(l.outing_ded) + septimo);
  const prorate = emp7 >= 7 ? 1 : emp7 / 7;
  const manual = l.ded_manual === true && l.isr != null && l.imss != null;
  const infA = infonavitAuto(emp, run.period_start, run.period_end, prorate);
  // 0369 영업 지원금 — 주 기간 ∩ 재직 ∩ 지원금 시작~종료 일수 비례(결근은 빼지 않음)
  const ap = apoyosFor(settings.allowances, emp.id, { period_start: run.period_start, period_end: run.period_end, hire_date: emp.hire_date, leave_date: emp.leave_date });
  const r = calcNomina({ apoyos: ap.apoyos, sbc_extra: ap.sbc_extra,
    sd, hire_date: emp.hire_date, period_start: run.period_start, period_end: run.period_end, sbc_override: emp.sbc_override,
    period_days: 7, cot_days: Math.max(0, emp7 - absDays - unpDays),
    sueldo: round2(salary - septimo), septimo, ot_pay: l.ot_pay, ot_hours: l.ot_hours, prima_vac: l.prima_vac, other_earn: l.other_earn,
    infonavit_seguro: l.inf_seguro_manual != null ? round2(l.inf_seguro_manual) : infA.seguro,
    infonavit_credito: l.inf_credito_manual != null ? round2(l.inf_credito_manual) : infA.credito, other_ded: l.other_ded,
    isr_manual: manual ? l.isr : null, imss_manual: manual ? l.imss : null, params: settings.nomina_params, ajuste_prev: prevSaldo,
  });
  r.inf_auto = infA;   // 화면: 자동 금액과 비교해 「그 주만 수동」 판단
  return { gross: r.perc.total, net: r.net, isr: r.ded.isr, imss: r.ded.imss, infonavit: round2(r.ded.infonavit_seguro + r.ded.infonavit_credito),
    ajuste_neto: r.ded.ajuste_neto, ajuste_saldo: r.ded.ajuste_saldo, sbc: r.sbc, employer_total: r.patron.total, nomina: r, ded_manual: manual };
}
// 0363 컬럼이 있는지(트랜잭션 안에서 42703 으로 깨지지 않게 미리 확인 · 있으면 계속 기억)
let nominaCols = false;
async function hasNominaCols(q) {
  if (nominaCols) return true;
  const r = await q(`SELECT count(*)::int AS c FROM information_schema.columns
                      WHERE table_schema = current_schema() AND ((table_name='hr_payroll_lines' AND column_name='nomina')
                         OR (table_name='hr_employees' AND column_name='infonavit_credito') OR (table_name='hr_payroll_runs' AND column_name='nomina_auto')
                         OR (table_name='hr_payroll_lines' AND column_name='ajuste_saldo') OR (table_name='hr_employees' AND column_name='ajuste_saldo_ini'))`);
  nominaCols = n(r.rows[0] && r.rows[0].c) === 5;
  return nominaCols;
}
// 급여 기준 입력 금액 → 세전 일급. kind='net' 이면 실수령(ISR·IMSS 공제 후, 7일 주 기준)에서 역산
function grossFromInput(basis, amount, kind, emp, settings, asOf) {
  const div = basis === 'weekly' ? 7 : basis === 'monthly' ? 30.4 : 1;   // 월 ÷30.4 (CONTPAQi 와 같음)
  if (kind !== 'net') return { amount: round2(amount), daily: dailyFromBasis(basis, amount), net: false };
  const opts = { hire_date: emp.hire_date || asOf, period_start: asOf, period_end: asOf, params: settings.nomina_params, sbc_override: emp.sbc_override };
  const sd = grossSdFromNetWeek(n(amount) / div * 7, opts);
  return { amount: round2(sd * div), daily: sd, net: true };
}
let infManualCols = false;
async function hasInfManualCols(q) {
  if (infManualCols) return true;
  const r = await q(`SELECT count(*)::int AS c FROM information_schema.columns WHERE table_schema = current_schema() AND table_name='hr_payroll_lines' AND column_name IN ('inf_seguro_manual','inf_credito_manual')`);
  infManualCols = n(r.rows[0] && r.rows[0].c) === 2;
  return infManualCols;
}
async function saveNomina(q, lineId, nm) {
  if (!(await hasNominaCols(q))) return;
  await q(`UPDATE hr_payroll_lines SET infonavit=$2, ajuste_neto=$3, sbc=$4, employer_total=$5, nomina=$6, ded_manual=$7, ajuste_saldo=$8 WHERE id=$1`,
    [lineId, nm.infonavit, nm.ajuste_neto, nm.sbc, nm.employer_total, nm.nomina ? JSON.stringify(nm.nomina) : null, nm.ded_manual === true, n(nm.ajuste_saldo)]);
}
// 직전 주(이 주보다 앞, 삭제 안 된 주)의 반올림 잔액 — 없으면 직원의 시작 잔액(CONTPAQi 마지막 값)
//   0392 기간 마지막 날 기준(아기날도 = 지급일 하루) — 49주(~12/09) → 아기날도(12/11) → 50주(~12/16) 순서로 잔액이 이어짐
async function prevSaldo(q, emp, periodEnd, runId = null) {
  if (!(await hasNominaCols(q))) return 0;
  const r = (await q(`SELECT l.ajuste_saldo FROM hr_payroll_lines l JOIN hr_payroll_runs r ON r.id=l.run_id
                       WHERE l.employee_id=$1 AND r.deleted_at IS NULL AND r.period_end < $2::date AND l.nomina IS NOT NULL
                         AND ($3::bigint IS NULL OR r.id <> $3::bigint)
                       ORDER BY r.period_end DESC, r.id DESC LIMIT 1`, [emp.id, periodEnd, runId])).rows[0];
  return r ? n(r.ajuste_saldo) : n(emp.ajuste_saldo_ini);
}
async function saveEmpNomina(q, id, f) {
  if (!(await hasNominaCols(q))) return;
  await q(`UPDATE hr_employees SET sbc_override=$2, infonavit_seguro=$3, infonavit_credito=$4, ajuste_saldo_ini=$5 WHERE id=$1`, [id, f.sbc_override, f.infonavit_seguro, f.infonavit_credito, f.ajuste_saldo_ini]);
  if ((await q(`SELECT to_jsonb(e) ? 'payroll_exclude' AS ok FROM hr_employees e WHERE id=$1`, [id])).rows[0]?.ok) await q(`UPDATE hr_employees SET payroll_exclude=$2 WHERE id=$1`, [id, f.payroll_exclude === true]);
}
const SAT_STATES = ['AGU','BCN','BCS','CAM','CHP','CHH','COA','COL','DIF','DUR','GUA','GRO','HID','JAL','MEX','MIC','MOR','NAY','NLE','OAX','PUE','QUE','ROO','SLP','SIN','SON','TAB','TAM','TLA','VER','YUC','ZAC'];
// 0386 · 주급 CFDI 직원 정보 — 화면이 보낸 칸만 저장(다른 화면에서 저장해도 지워지지 않게)
async function saveEmpCfdi(q, id, b) {
  if (!b || !['fiscal_name', 'cp_fiscal', 'sat_workday', 'sat_regime', 'sat_bank', 'bank_account', 'sat_state'].some((k) => k in b)) return;
  if (!(await q(`SELECT to_jsonb(e) ? 'cp_fiscal' AS ok FROM hr_employees e WHERE id=$1`, [id])).rows[0]?.ok) return;   // 0386 전
  const t = (v, m) => { const x = String(v == null ? '' : v).trim().replace(/\s+/g, ' '); return x ? x.slice(0, m) : null; };
  const set = {};
  if ('fiscal_name' in b) set.fiscal_name = t(b.fiscal_name, 254) ? t(b.fiscal_name, 254).toUpperCase() : null;
  if ('cp_fiscal' in b) { set.cp_fiscal = t(b.cp_fiscal, 5); if (set.cp_fiscal && !/^\d{5}$/.test(set.cp_fiscal)) stop(400, 'bad_cp', { note: 'CP fiscal 은 숫자 5자리' }); }
  if ('sat_workday' in b) set.sat_workday = /^(0[1-8]|99)$/.test(String(b.sat_workday || '')) ? String(b.sat_workday) : '01';
  if ('sat_regime' in b) set.sat_regime = /^(0[2-9]|1[0-3]|99)$/.test(String(b.sat_regime || '')) ? String(b.sat_regime) : '02';
  if ('sat_bank' in b) { set.sat_bank = t(b.sat_bank, 3); if (set.sat_bank && !/^\d{3}$/.test(set.sat_bank)) stop(400, 'bad_bank', { note: 'Banco(c_Banco)는 숫자 3자리' }); }
  if ('bank_account' in b) { set.bank_account = t(b.bank_account, 18) ? String(b.bank_account).replace(/\D/g, '') : null; if (set.bank_account && ![10, 11, 16, 18].includes(set.bank_account.length)) stop(400, 'bad_account', { note: '계좌는 10·11·16·18자리(CLABE 18)' }); }
  // 0387 · 근무 주(c_Estado) — 비우면 설정 기본값
  if ('sat_state' in b) {
    const st = t(b.sat_state, 3); set.sat_state = st ? st.toUpperCase() : null;
    if (set.sat_state && !SAT_STATES.includes(set.sat_state)) stop(400, 'bad_state', { note: '근무 주는 c_Estado 코드(예: NLE, YUC)' });
    if (!(await q(`SELECT to_jsonb(e) ? 'sat_state' AS ok FROM hr_employees e WHERE id=$1`, [id])).rows[0]?.ok) delete set.sat_state;   // 0387 전
  }
  const ks = Object.keys(set);
  if (!ks.length) return;
  await q(`UPDATE hr_employees SET ${ks.map((k, i) => `${k}=$${i + 2}`).join(', ')} WHERE id=$1`, [id, ...ks.map((k) => set[k])]);
}
function normLine(r) {
  let detail = [];
  try { detail = r.detail ? JSON.parse(r.detail) : []; } catch { detail = []; }
  const o = { id: Number(r.id), run_id: Number(r.run_id), employee_id: Number(r.employee_id), name: r.name || null, rfc: r.rfc || null, emp_no: r.emp_no || null, staff_no: r.staff_no || null, detail };
  for (const k of ['daily_rate', 'ot_auto_hours', 'ot_hours', 'base_pay', 'absence_ded', 'unpaid_ded', 'outing_ded', 'ot_pay', 'prima_vac', 'other_earn', 'gross', 'other_ded', 'net']) o[k] = n(r[k]);
  for (const k of ['outing_minutes', 'days_employed', 'workdays', 'worked_days', 'absent_days', 'unpaid_days', 'vacation_days', 'paid_leave_days', 'holiday_days', 'late_count', 'late_minutes', 'incomplete_days']) o[k] = n(r[k]);
  o.isr = r.isr == null ? null : n(r.isr);
  o.imss = r.imss == null ? null : n(r.imss);
  o.ot_manual = r.ot_manual === true;
  o.ded_manual = r.ded_manual === true;
  o.inf_seguro_manual = r.inf_seguro_manual == null ? null : n(r.inf_seguro_manual);
  o.inf_credito_manual = r.inf_credito_manual == null ? null : n(r.inf_credito_manual);
  o.emp_inf_seguro = n(r.emp_inf_seguro); o.emp_inf_credito = n(r.emp_inf_credito);
  o.dept = r.dept || null;
  for (const k of ['infonavit', 'ajuste_neto', 'employer_total']) o[k] = n(r[k]);
  o.sbc = r.sbc == null ? null : n(r.sbc);
  try { o.nomina = r.nomina ? JSON.parse(r.nomina) : null; } catch { o.nomina = null; }
  o.other_earn_memo = r.other_earn_memo || null;
  o.other_ded_memo = r.other_ded_memo || null;
  o.agui_days_manual = r.agui_days_manual == null ? null : n(r.agui_days_manual);   // 0392
  if (r.hire_date) o.hire_date = r.hire_date;
  if (r.run_kind) o.run_kind = r.run_kind;
  if (r.period_start) { o.period_start = r.period_start; o.period_end = r.period_end; o.pay_date = r.pay_date; }
  return o;
}
async function runDoc(q, run) {
  if (!run.document_id) return { phase: 'none', doc: null };
  const cur = await resolveCurrentDoc(q, Number(run.document_id));
  const d = (await q(`SELECT id, doc_no, status, exec_status, deleted_at, planned_total, actual_total FROM approval_documents WHERE id=$1`, [cur])).rows[0] || null;
  return { phase: docPhase(d), doc: d ? { id: Number(d.id), doc_no: d.doc_no, planned_total: n(d.planned_total), actual_total: d.actual_total == null ? null : n(d.actual_total) } : null };
}
const RUN_COLS = `r.id, to_char(r.period_start,'YYYY-MM-DD') AS period_start, to_char(r.period_end,'YYYY-MM-DD') AS period_end,
  to_char(r.pay_date,'YYYY-MM-DD') AS pay_date, r.status, r.document_id, r.note, to_char(r.confirmed_at,'YYYY-MM-DD HH24:MI') AS confirmed_at,
  cu.name AS confirmed_by_name, (to_jsonb(r)->>'pay_trial') AS pay_trial, (to_jsonb(r)->>'nomina_auto') AS nomina_auto,
  COALESCE(to_jsonb(r)->>'kind','weekly') AS kind, (to_jsonb(r)->>'agui_year') AS agui_year, (to_jsonb(r)->>'cfdi_external') AS cfdi_external`;   // 0362 · 0392 (컬럼 없으면 NULL)
async function loadRun(q, id, lock = false) {
  const r = (await q(`SELECT ${RUN_COLS} FROM hr_payroll_runs r LEFT JOIN users cu ON cu.id=r.confirmed_by
                       WHERE r.id=$1 AND r.deleted_at IS NULL`, [id])).rows[0];
  if (!r) return null;
  if (lock) await q(`SELECT id FROM hr_payroll_runs WHERE id=$1 FOR UPDATE`, [id]);
  return { ...r, pay_trial: r.pay_trial === 'true', nomina_auto: r.nomina_auto === 'true', id: Number(r.id), document_id: r.document_id == null ? null : Number(r.document_id),
    agui_year: r.agui_year == null ? null : Number(r.agui_year), cfdi_external: r.cfdi_external === 'true' };
}
async function runLines(q, runId) {
  return (await q(`SELECT l.*, e.name, e.rfc, e.emp_no, e.staff_no, e.dept, to_char(e.hire_date,'YYYY-MM-DD') AS hire_date,
                           (to_jsonb(e)->>'infonavit_seguro') AS emp_inf_seguro, (to_jsonb(e)->>'infonavit_credito') AS emp_inf_credito
                      FROM hr_payroll_lines l JOIN hr_employees e ON e.id=l.employee_id
                    WHERE l.run_id=$1 ORDER BY e.staff_no NULLS LAST, e.name, l.id`, [runId])).rows.map(normLine);
}
const totals = (lines) => ({
  count: lines.length,
  gross: round2(lines.reduce((s, l) => s + l.gross, 0)),
  isr: round2(lines.reduce((s, l) => s + n(l.isr), 0)),
  imss: round2(lines.reduce((s, l) => s + n(l.imss), 0)),
  other_ded: round2(lines.reduce((s, l) => s + l.other_ded, 0)),
  infonavit: round2(lines.reduce((s, l) => s + n(l.infonavit), 0)),
  ajuste_neto: round2(lines.reduce((s, l) => s + n(l.ajuste_neto), 0)),
  employer_total: round2(lines.reduce((s, l) => s + n(l.employer_total), 0)),
  net: round2(lines.reduce((s, l) => s + l.net, 0)),
  missing_ded: lines.filter((l) => l.isr == null || l.imss == null).length,
});

// 지급승인 문서 본문
export function payrollBody(run, lines, t) {
  const ag = run.kind === 'aguinaldo';
  const out = [
    ag ? `■ 지급 대상: 직원 ${t.count}명 · 아기날도(Aguinaldo ${run.agui_year || String(run.pay_date).slice(0, 4)}) · Nómina extraordinaria` : `■ 지급 대상: 직원 ${t.count}명 · 주급(Nómina semanal)`,
    ag ? `■ 지급일 ${run.pay_date} · 아기날도 = 아기날도 일수 × 일급 × 그 해 재직일 ÷ 365 · 면세 30 UMA · ISR Art174` : `■ 기간: ${run.period_start} ~ ${run.period_end} · 지급일 ${run.pay_date}`,
    `■ 총지급 MXN ${fm(t.gross)} − ISR ${fm(t.isr)} − IMSS ${fm(t.imss)}` + (n(t.infonavit) ? ` − Infonavit ${fm(t.infonavit)}` : '') + ` − 기타공제 ${fm(t.other_ded)}`
      + (n(t.ajuste_neto) ? ` − 반올림 ${fm(t.ajuste_neto)}` : '') + ` = 실수령 합계 MXN ${fm(t.net)}`,
    `■ 이 문서 금액 = 직원 실수령 합계(계좌이체). ISR·IMSS·Infonavit 납부는 SAT·SUA 고정비로 따로 처리합니다.`
      + (n(t.employer_total) ? ` (참고: 회사 부담 IMSS·SAR·Infonavit·주세 등 MXN ${fm(t.employer_total)})` : ''),
    '■ 직원별 내역 (총지급 / 공제 / 실수령)',
    ...lines.map((l) => `· ${l.name}: ${fm(l.gross)} / ${fm(n(l.isr) + n(l.imss) + n(l.infonavit) + l.other_ded + n(l.ajuste_neto))} / ${fm(l.net)}`
      + (l.absent_days ? ` · 결근 ${l.absent_days}일` : '') + (l.vacation_days ? ` · 휴가 ${l.vacation_days}일` : '')
      + (l.outing_ded ? ` · 외출공제 ${l.outing_minutes}분 ${fm(l.outing_ded)}` : '')
      + (l.ot_hours ? ` · 연장 ${l.ot_hours}h` : '') + (ag && l.nomina && l.nomina.agui ? ` · 재직 ${l.nomina.agui.days}일` : '') + (l.other_earn ? ` · 기타지급 ${fm(l.other_earn)}${l.other_earn_memo ? `(${l.other_earn_memo})` : ''}` : '')),
    ag ? '※ 인사 › 급여 › WEEK AGUINALDO 에서 자동 생성. 계산 근거는 인사 화면에서 확인하세요.' : '※ 인사 › 급여에서 자동 생성. 계산 근거(일자별 근태)는 인사 화면에서 확인하세요.',
  ];
  return out.map((v) => ({ t: 'p', v }));
}

// ═══════════════════════════════════════════════════════════════════════════
export default async function hrRoutes(app) {
  app.addHook('onReady', async () => { setTimeout(() => splitOldPayrollDocs(app.log), 5000); });   // 0397
  const g = { preHandler: [authGuard] };
  const hg = { preHandler: [authGuard, requireHr] };
  const uidOf = (req) => Number(req.ctx.perm.userId);

  // ── 첫 화면 ─────────────────────────────────────────────────────────────
  app.get('/api/hr/bootstrap', g, async (req) => {
    const perm = req.ctx.perm, hr = isHr(perm);
    const me = await employeeOfUser(query, uidOf(req));
    const settings = await loadSettings(query);
    const out = { me: { user_id: uidOf(req), name: perm.name, role: perm.role, is_hr: hr, is_director: perm.role === 'director', employee: me ? { id: me.id, name: me.name } : null },
      settings, today: mxToday(), week: weekOf(mxToday(), settings.week_start_dow), leave_types: LEAVE_LABEL, contract_types: CONTRACT_LABEL, out_cats: OUT_CATS };
    out.exec_comp = await execCompAccess(perm);   // 0398
    if (hr) out.users = (await query(`SELECT id, name, login_id, role FROM users WHERE deleted_at IS NULL ORDER BY name`)).rows.map((u) => ({ id: Number(u.id), name: u.name, login_id: u.login_id || null, role: u.role }));
    return out;
  });

  // ── ① 직원 마스터 ───────────────────────────────────────────────────────
  app.get('/api/hr/employees', hg, async () => {
    const today = mxToday();
    const emps = await loadEmployees(query);
    const sal = await loadSalaries(query);
    const cons = await loadContracts(query);
    const leaves = await loadLeaves(query);
    const soon = addDays(today, 30);
    return {
      today,
      rows: emps.map((e) => {
        const s = sal.get(e.id) || [];
        const cur = [...s].reverse().find((x) => x.effective_from <= today) || s[0] || null;
        const c = cons.filter((x) => x.employee_id === e.id);
        const curC = c.find((x) => x.start_date <= today) || c[0] || null;
        const bal = vacationBalance(e, leaves.filter((l) => l.employee_id === e.id), today);
        const active = !e.leave_date || e.leave_date >= today;
        return {
          ...e, active,
          salary: cur ? { daily_rate: cur.daily_rate, basis: cur.basis, amount: cur.amount, effective_from: cur.effective_from } : null,
          next_salary: s.find((x) => x.effective_from > today) || null,
          contract: curC, contract_count: c.length, file_count: c.filter((x) => x.file_name).length,
          contract_alert: active && curC && curC.end_date ? (curC.end_date < today ? 'expired' : (curC.end_date <= soon ? 'soon' : null)) : null,
          vacation: { balance: bal.balance, available: bal.available, years: bal.years, next_grant: bal.next_grant,
            granted: Math.round((bal.opening + bal.granted) * 10) / 10, used: bal.used, pending: bal.pending,
            borrowed: bal.available < 0 ? Math.round(-bal.available * 10) / 10 : 0,
            after_grant: bal.next_grant ? Math.round((bal.available + bal.next_grant.days) * 10) / 10 : null },
        };
      }),
    };
  });

  function empFields(b) {
    const f = {
      name: clean(b.name, 120), user_id: b.user_id ? Number(b.user_id) : null, emp_no: clean(b.emp_no, 40), staff_no: clean(b.staff_no, 40),
      rfc: b.rfc ? normRfc(b.rfc) : null, curp: clean(b.curp, 18) ? String(b.curp).toUpperCase().trim() : null, nss: clean(b.nss, 20),
      hire_date: b.hire_date, leave_date: b.leave_date || null, dept: clean(b.dept, 80), position: clean(b.position, 80),
      attendance_exempt: b.attendance_exempt === true, vac_base_date: b.vac_base_date || null, vac_base_days: n(b.vac_base_days), note: clean(b.note, 2000),
      sbc_override: b.sbc_override == null || b.sbc_override === '' ? null : Number(b.sbc_override),
      infonavit_seguro: b.infonavit_seguro == null || b.infonavit_seguro === '' ? 0 : Number(b.infonavit_seguro),
      infonavit_credito: b.infonavit_credito == null || b.infonavit_credito === '' ? 0 : Number(b.infonavit_credito),
      ajuste_saldo_ini: b.ajuste_saldo_ini == null || b.ajuste_saldo_ini === '' ? 0 : Number(b.ajuste_saldo_ini),
      payroll_exclude: b.payroll_exclude === true,
    };
    if (!(Math.abs(f.ajuste_saldo_ini) < 100)) return { error: 'bad_saldo' };
    f.ajuste_saldo_ini = round2(f.ajuste_saldo_ini);
    if (f.sbc_override != null && !(f.sbc_override > 0 && f.sbc_override < 100000)) return { error: 'bad_sbc' };
    if (!(f.infonavit_seguro >= 0 && f.infonavit_seguro < 100000) || !(f.infonavit_credito >= 0 && f.infonavit_credito < 100000)) return { error: 'bad_infonavit' };
    f.sbc_override = f.sbc_override == null ? null : round2(f.sbc_override);
    f.infonavit_seguro = round2(f.infonavit_seguro); f.infonavit_credito = round2(f.infonavit_credito);
    if (!f.name) return { error: 'name_required' };
    if (!isYmd(f.hire_date)) return { error: 'hire_date_required' };
    if (f.leave_date && (!isYmd(f.leave_date) || f.leave_date < f.hire_date)) return { error: 'bad_leave_date' };
    if (f.vac_base_date && !isYmd(f.vac_base_date)) return { error: 'bad_vac_base_date' };
    if (f.rfc && !RFC_RE.test(f.rfc)) return { error: 'bad_rfc' };
    if (f.vac_base_days < 0 || f.vac_base_days > 365) return { error: 'bad_vac_base_days' };
    return f;
  }
  async function checkDup(q, f, selfId = 0) {
    if (f.user_id) {
      const d = (await q(`SELECT id, name FROM hr_employees WHERE user_id=$1 AND deleted_at IS NULL AND id<>$2`, [f.user_id, selfId])).rows[0];
      if (d) stop(409, 'user_linked', { other: d.name });
    }
    if (f.emp_no) {
      const d = (await q(`SELECT id, name FROM hr_employees WHERE emp_no=$1 AND deleted_at IS NULL AND id<>$2`, [f.emp_no, selfId])).rows[0];
      if (d) stop(409, 'emp_no_taken', { other: d.name });
    }
    if (f.staff_no) {   // 0349 직원번호
      const d = (await q(`SELECT id, name FROM hr_employees WHERE staff_no=$1 AND deleted_at IS NULL AND id<>$2`, [f.staff_no, selfId])).rows[0];
      if (d) stop(409, 'staff_no_taken', { other: d.name });
    }
  }
  app.post('/api/hr/employees', hg, async (req, reply) => run(reply, async () => {
    const f = empFields(req.body || {});
    if (f.error) stop(400, f.error);
    return withTx(async (c) => {
      const q = c.query.bind(c);
      await checkDup(q, f);
      const id = Number((await q(
        `INSERT INTO hr_employees (user_id, emp_no, name, rfc, curp, nss, hire_date, leave_date, dept, position, attendance_exempt,
           vac_base_date, vac_base_days, note, created_by, updated_by, staff_no) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$15,$16) RETURNING id`,
        [f.user_id, f.emp_no, f.name, f.rfc, f.curp, f.nss, f.hire_date, f.leave_date, f.dept, f.position, f.attendance_exempt,
          f.vac_base_date, f.vac_base_days, f.note, uidOf(req), f.staff_no])).rows[0].id);
      await saveEmpNomina(q, id, f);
      await saveEmpCfdi(q, id, req.body || {});
      // 첫 급여를 같이 받으면 바로 등록
      const s = req.body && req.body.salary;
      if (s && n(s.amount) > 0) {
        const basis = ['daily', 'weekly', 'monthly'].includes(s.basis) ? s.basis : 'daily';
        const eff = isYmd(s.effective_from) ? s.effective_from : f.hire_date;
        const g = grossFromInput(basis, s.amount, s.amount_kind, f, await loadSettings(q), eff);
        await q(`INSERT INTO hr_salaries (employee_id, effective_from, basis, amount, daily_rate, note, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
          [id, eff, basis, g.amount, g.daily, (clean(s.note, 300) || '최초 등록') + (g.net ? ' · 실수령(Neto) 입력 → 세전 역산' : ''), uidOf(req)]);
      }
      await hrLog({ userId: uidOf(req), kind: 'hr_employee_create', target: `hr_employee:${id}`, detail: { name: f.name } });
      return { ok: true, id };
    });
  }));
  app.put('/api/hr/employees/:id', hg, async (req, reply) => run(reply, async () => {
    const id = Number(req.params.id);
    const f = empFields(req.body || {});
    if (f.error) stop(400, f.error);
    return withTx(async (c) => {
      const q = c.query.bind(c);
      const before = await loadEmployee(q, id);
      if (!before) stop(404, 'not_found');
      await checkDup(q, f, id);
      await q(`UPDATE hr_employees SET user_id=$2, emp_no=$3, name=$4, rfc=$5, curp=$6, nss=$7, hire_date=$8, leave_date=$9, dept=$10,
                 position=$11, attendance_exempt=$12, vac_base_date=$13, vac_base_days=$14, note=$15, updated_by=$16, staff_no=$17, updated_at=now() WHERE id=$1`,
        [id, f.user_id, f.emp_no, f.name, f.rfc, f.curp, f.nss, f.hire_date, f.leave_date, f.dept, f.position, f.attendance_exempt,
          f.vac_base_date, f.vac_base_days, f.note, uidOf(req), f.staff_no]);
      await saveEmpNomina(q, id, f);
      await saveEmpCfdi(q, id, req.body || {});
      const changed = Object.keys(f).filter((k) => String(before[k] ?? '') !== String(f[k] ?? ''));
      await hrLog({ userId: uidOf(req), kind: 'hr_employee_update', target: `hr_employee:${id}`, detail: { changed } });
      return { ok: true };
    });
  }));
  // ERP 계정 ↔ 직원 한꺼번에 연결 — body: { links: [{ employee_id, user_id|null }] } (보낸 직원만 바뀐다)
  app.put('/api/hr/user-links', hg, async (req, reply) => run(reply, async () => {
    const links = Array.isArray(req.body && req.body.links) ? req.body.links : [];
    if (!links.length || links.length > 500) stop(400, 'bad_links');
    const want = new Map();
    for (const l of links) {
      const eid = Number(l.employee_id), uid = l.user_id == null || l.user_id === '' ? null : Number(l.user_id);
      if (!(eid > 0) || (uid !== null && !(uid > 0))) stop(400, 'bad_links');
      want.set(eid, uid);
    }
    return withTx(async (c) => {
      const q = c.query.bind(c);
      const emps = (await q(`SELECT id, name, user_id FROM hr_employees WHERE deleted_at IS NULL`)).rows;
      const byId = new Map(emps.map((e) => [Number(e.id), e]));
      for (const eid of want.keys()) if (!byId.has(eid)) stop(404, 'not_found');
      // 바꾼 뒤 상태로 중복 확인(한 계정 = 한 직원)
      const final = new Map(emps.map((e) => [Number(e.id), e.user_id == null ? null : Number(e.user_id)]));
      for (const [eid, uid] of want) final.set(eid, uid);
      const seen = new Map();
      for (const [eid, uid] of final) {
        if (uid == null) continue;
        if (seen.has(uid)) stop(409, 'user_linked', { other: byId.get(seen.get(uid)).name, note: `같은 ERP 계정을 ${byId.get(seen.get(uid)).name} · ${byId.get(eid).name} 두 직원에 연결할 수 없습니다.` });
        seen.set(uid, eid);
      }
      const uids = [...new Set([...want.values()].filter((u) => u != null))];
      if (uids.length) {
        const ok = (await q(`SELECT id FROM users WHERE deleted_at IS NULL AND id = ANY($1::bigint[])`, [uids])).rows.length;
        if (ok !== uids.length) stop(400, 'bad_user');
      }
      const changed = [...want].filter(([eid, uid]) => (byId.get(eid).user_id == null ? null : Number(byId.get(eid).user_id)) !== uid);
      // 먼저 풀고 다시 건다(계정을 다른 직원으로 옮길 때 유일 제약 충돌 방지)
      for (const [eid] of changed) await q(`UPDATE hr_employees SET user_id=NULL WHERE id=$1`, [eid]);
      for (const [eid, uid] of changed) if (uid != null) await q(`UPDATE hr_employees SET user_id=$2, updated_by=$3, updated_at=now() WHERE id=$1`, [eid, uid, uidOf(req)]);
      for (const [eid, uid] of changed) await hrLog({ userId: uidOf(req), kind: 'hr_employee_update', target: `hr_employee:${eid}`, detail: { changed: ['user_id'], user_id: uid } });
      return { ok: true, changed: changed.length };
    });
  }));
  // 잘못 만든 직원만 삭제(급여 이력이 있으면 퇴사일로 처리)
  app.delete('/api/hr/employees/:id', hg, async (req, reply) => run(reply, async () => {
    const id = Number(req.params.id);
    const used = (await query(`SELECT 1 FROM hr_payroll_lines WHERE employee_id=$1 LIMIT 1`, [id])).rows.length;
    if (used) stop(409, 'has_payroll', { note: '급여 이력이 있어 삭제할 수 없습니다. 퇴사일을 입력하세요.' });
    const r = await query(`UPDATE hr_employees SET deleted_at=now(), updated_by=$2 WHERE id=$1 AND deleted_at IS NULL`, [id, uidOf(req)]);
    if (!r.rowCount) stop(404, 'not_found');
    await hrLog({ userId: uidOf(req), kind: 'hr_employee_delete', target: `hr_employee:${id}` });
    return { ok: true };
  }));

  // 급여 기준(이력)
  app.get('/api/hr/employees/:id/salaries', hg, async (req) => {
    const id = Number(req.params.id);
    const rows = (await loadSalaries(query)).get(id) || [];
    // 참고: 그 세전 일급(SD)으로 받는 실수령 일급(기본급만 · ISR·IMSS 공제 후 · 영업 지원금·Infonavit 제외)
    if (rows.length) {
      const emp = (await loadEmployee(query, id)) || {}; const settings = await loadSettings(query);
      for (const r of rows) {
        try {
          const w = weekPreview(r.daily_rate, { hire_date: emp.hire_date || r.effective_from, period_start: r.effective_from, period_end: r.effective_from, params: settings.nomina_params, sbc_override: emp.sbc_override });
          r.net_day = round2(w.net / 7); r.net_month = round2(w.net * 30.4 / 7);
        } catch { r.net_day = null; }
      }
    }
    return { rows };
  });
  app.post('/api/hr/employees/:id/salaries', hg, async (req, reply) => run(reply, async () => {
    const id = Number(req.params.id), b = req.body || {};
    const basis = ['daily', 'weekly', 'monthly'].includes(b.basis) ? b.basis : null;
    if (!basis) stop(400, 'bad_basis');
    if (!(n(b.amount) > 0)) stop(400, 'bad_amount');
    if (!isYmd(b.effective_from)) stop(400, 'bad_date');
    const emp = await loadEmployee(query, id);
    if (!emp) stop(404, 'not_found');
    // 확정된 급여 기간 안으로는 소급 변경 금지(이미 지급 계산이 끝난 주)
    const locked = (await query(`SELECT to_char(MAX(r.period_end),'YYYY-MM-DD') AS d FROM hr_payroll_runs r JOIN hr_payroll_lines l ON l.run_id=r.id
                                  WHERE l.employee_id=$1 AND r.status='confirmed' AND r.deleted_at IS NULL AND COALESCE(to_jsonb(r)->>'kind','weekly')='weekly'`, [id])).rows[0];
    if (locked && locked.d && b.effective_from <= locked.d) stop(409, 'period_locked', { locked_until: locked.d });
    const g = grossFromInput(basis, b.amount, b.amount_kind, emp, await loadSettings(query), b.effective_from);
    const daily = g.daily;
    const note = [clean(b.note, 250), g.net ? '실수령(Neto) 입력 → 세전 역산' : ''].filter(Boolean).join(' · ');
    await query(`INSERT INTO hr_salaries (employee_id, effective_from, basis, amount, daily_rate, note, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7)
                 ON CONFLICT (employee_id, effective_from) DO UPDATE SET basis=EXCLUDED.basis, amount=EXCLUDED.amount, daily_rate=EXCLUDED.daily_rate,
                   note=EXCLUDED.note, created_by=EXCLUDED.created_by, created_at=now()`,
      [id, b.effective_from, basis, g.amount, daily, note || null, uidOf(req)]);
    await hrLog({ userId: uidOf(req), kind: 'hr_salary_set', target: `hr_employee:${id}`, detail: { effective_from: b.effective_from, basis, amount: g.amount, input_kind: g.net ? 'net' : 'gross' } });
    return { ok: true, daily_rate: daily, amount: g.amount };
  }));
  // 급여 기준 미리보기 — 세전/실수령 어느 쪽으로 넣어도 일급(세전)·주 총지급·ISR·IMSS·주 실수령을 보여 줌
  app.post('/api/hr/nomina/preview', hg, async (req, reply) => run(reply, async () => {
    const b = req.body || {};
    const basis = ['daily', 'weekly', 'monthly'].includes(b.basis) ? b.basis : 'daily';
    if (!(n(b.amount) > 0)) stop(400, 'bad_amount');
    const emp = b.employee_id ? (await loadEmployee(query, Number(b.employee_id))) || {} : { hire_date: isYmd(b.hire_date) ? b.hire_date : null };
    const settings = await loadSettings(query);
    const asOf = isYmd(b.as_of) ? b.as_of : mxToday();
    if (!emp.hire_date) emp.hire_date = asOf;
    const g = grossFromInput(basis, b.amount, b.amount_kind, emp, settings, asOf);
    const w = weekPreview(g.daily, { hire_date: emp.hire_date, period_start: asOf, period_end: asOf, params: settings.nomina_params, sbc_override: emp.sbc_override });
    const P = settings.nomina_params || NOM_DEFAULTS;
    const apP = emp.id ? apoyosFor(settings.allowances, emp.id, { as_of: asOf }) : { apoyos: null, sbc_extra: 0 };
    const mx = salaryMatrix(g.daily, { hire_date: emp.hire_date, period_start: asOf, period_end: asOf, params: settings.nomina_params, sbc_override: emp.sbc_override, apoyos: apP.apoyos, sbc_extra: apP.sbc_extra },
      weekHoursOf(settings) / 7, infWeekNow(emp, settings, asOf));
    return { kind: g.net ? 'net' : 'gross', basis, amount_gross: g.amount, daily_rate: g.daily, sbc: w.sbc, matrix: mx,
      // 기본급만의 실수령(영업 지원금·Infonavit 제외) — 급여 기준(SD)과 실수령을 구분해 보여 주기 위함
      base_net: { day: round2(w.net / 7), week: w.net, month: round2(w.net * 30.4 / 7) }, apoyos_on: !!(apP.apoyos && apP.apoyos.length),
      week: { gross: w.perc.total, isr: w.ded.isr, subsidio: w.ded.subsidio_aplicado, imss: w.ded.imss, net: w.net, employer: w.patron.total },
      below_min_wage: g.daily < n(P.min_wage), min_wage: n(P.min_wage) };
  }));
  // ── 급여 시뮬레이션 — 디렉터 + 인사 담당(hr_admin) ──
  //   GET: 재직 직원 + 현재 세전 일급 · 기준 주 근무시간(설정의 하루 시간 × 근무 요일 수)
  //   POST: rows=[{key, employee_id | (amount, basis, amount_kind, hire_date), hours, ot_hours, raise_pct}] → 현재(base)·시뮬레이션(sim) 비용
  // 시뮬레이션 기준 주 근무시간 = 근무시간표의 출근~퇴근(점심 포함) 합계 — 예: 07:30~17:06 × 월~금 = 48h
  function simBaseHours(settings) { return weekHoursOf(settings); }   // 시뮬레이션 기준 = 실제 시급 기준(주 기준 근무시간)
  // 오늘 기준 재직 직원 + 현재 급여 기준(세전 일급)
  async function simEmployees(q, today) {
    const sal = await loadSalaries(q);
    return (await loadEmployees(q)).filter((e) => !e.leave_date || e.leave_date >= today).map((e) => {
      const s = sal.get(e.id) || [];
      const cur = [...s].reverse().find((x) => x.effective_from <= today) || s[0] || null;
      return { ...e, sd: cur ? n(cur.daily_rate) : 0, sal_cur: cur };
    }).filter((e) => e.sd > 0);
  }
  // 직원 급여 요약표(직원 화면) — 재직 직원별 시급·일급·주급·월급 × 세전·세후 (+ 회사 총비용) · 인사 권한
  app.get('/api/hr/nomina/summary', hg, async (req, reply) => run(reply, async () => {
    const settings = await loadSettings(query);
    const today = mxToday();
    const wh = weekHoursOf(settings);
    const rows = (await simEmployees(query, today)).map((e) => {
      const apS = apoyosFor(settings.allowances, e.id, { as_of: today });
      const mx = salaryMatrix(e.sd, { hire_date: e.hire_date || today, period_start: today, period_end: today, params: settings.nomina_params, sbc_override: e.sbc_override, apoyos: apS.apoyos, sbc_extra: apS.sbc_extra },
        wh / 7, infWeekNow(e, settings, today));
      const pick = (x) => ({ gross: x.gross, net: x.net, net_after_infonavit: x.net_after_infonavit, cost: x.cost });
      const ia = infonavitAuto(e, weekOf(today, settings.week_start_dow).start, weekOf(today, settings.week_start_dow).end);
      return { id: e.id, name: e.name, staff_no: e.staff_no || null, dept: e.dept || null, sd: e.sd, sbc: mx.sbc,
        hour: pick(mx.hour), day: pick(mx.day), week: pick(mx.week), month: pick(mx.month), infonavit_week: mx.week.infonavit,
        // 점검용: 지금 적용 중인 급여 기준 · 주급 제외 · Infonavit 출처 · 반올림 잔액 시작값
        basis: e.sal_cur ? { basis: e.sal_cur.basis, amount: e.sal_cur.amount, effective_from: e.sal_cur.effective_from, net_input: /세전 역산/.test(e.sal_cur.note || '') } : null,
        payroll_exclude: e.payroll_exclude === true, inf_source: ia.from_aviso ? 'aviso' : (n(e.infonavit_seguro) + n(e.infonavit_credito) > 0 ? 'fixed' : 'none'),
        avisos: (e.infonavit_avisos || []).length, ajuste_saldo_ini: n(e.ajuste_saldo_ini), apoyos_month: apS.apoyos.length ? round2(settings.allowances.items.reduce((x, i) => x + n(i.monthly), 0)) : 0,
        apoyos_from: apS.entry ? apS.entry.from : null, apoyos_to: apS.entry ? apS.entry.to : null, apoyos_target: !!apS.entry };
    });
    return { today, week_hours: wh, rows };
  }));
  app.get('/api/hr/nomina/sim', hg, async (req, reply) => run(reply, async () => {
    if (!['director', 'hr_admin'].includes(req.ctx.perm.role)) stop(403, 'hr_only');   // 디렉터 + 인사 담당(Mauricio)
    const settings = await loadSettings(query);
    const today = mxToday();
    const emps = (await simEmployees(query, today))
      .map((e) => ({ id: e.id, name: e.name, staff_no: e.staff_no || null, dept: e.dept || null, position: e.position || null, hire_date: e.hire_date, sd: e.sd }));
    const base = simBaseHours(settings);
    const P = settings.nomina_params || NOM_DEFAULTS;
    return { today, base_hours: base, hours_per_day: n(settings.hours_per_day), min_wage: n(P.min_wage), employees: emps };
  }));
  app.post('/api/hr/nomina/sim', hg, async (req, reply) => run(reply, async () => {
    if (!['director', 'hr_admin'].includes(req.ctx.perm.role)) stop(403, 'hr_only');
    const b = req.body || {};
    const rows = Array.isArray(b.rows) ? b.rows.slice(0, 200) : [];
    const settings = await loadSettings(query);
    const today = mxToday();
    const H0 = simBaseHours(settings);
    const empMap = new Map((await simEmployees(query, today)).map((e) => [e.id, e]));
    const out = [];
    for (const r of rows) {
      let emp, sd;
      if (r.employee_id) {
        emp = empMap.get(Number(r.employee_id));
        if (!emp) { out.push({ key: r.key, error: 'not_found' }); continue; }
        sd = emp.sd;
      } else {
        const basis = ['daily', 'weekly', 'monthly'].includes(r.basis) ? r.basis : 'daily';
        if (!(n(r.amount) > 0)) { out.push({ key: r.key, error: 'bad_amount' }); continue; }
        emp = { hire_date: isYmd(r.hire_date) ? r.hire_date : today };
        sd = grossFromInput(basis, r.amount, r.amount_kind, emp, settings, today).daily;
      }
      const opts = { hire_date: emp.hire_date || today, period_start: today, period_end: today, params: settings.nomina_params, sbc_override: emp.sbc_override };
      out.push({ key: r.key, sd,
        base: simCost(sd, opts, { baseHours: H0 }),
        sim: simCost(sd, opts, { baseHours: H0, hours: r.hours, otHours: r.ot_hours, raisePct: r.raise_pct }) });
    }
    return { base_hours: H0, rows: out };
  }));
  // ── 0367 Infonavit 통지서(Aviso) — 인사 권한 ──
  const AVISO_KINDS = ['alta', 'modificacion', 'suspension'];
  app.get('/api/hr/employees/:id/infonavit', hg, async (req, reply) => run(reply, async () => {
    const id = Number(req.params.id);
    const emp = await loadEmployee(query, id);
    if (!emp) stop(404, 'not_found');
    const settings = await loadSettings(query);
    const today = mxToday();
    const wk = weekOf(today, settings.week_start_dow);
    const nxt = weekOf(addDays(wk.start, 7), settings.week_start_dow);
    return { ready: avisoTable, avisos: emp.infonavit_avisos, seguro_semanal: n(emp.infonavit_seguro),
      this_week: { ...wk, ...infonavitAuto(emp, wk.start, wk.end) }, next_week: { ...nxt, ...infonavitAuto(emp, nxt.start, nxt.end) } };
  }));
  app.post('/api/hr/employees/:id/infonavit', hg, async (req, reply) => run(reply, async () => {
    const id = Number(req.params.id);
    const emp = await loadEmployee(query, id);
    if (!emp) stop(404, 'not_found');
    if (!avisoTable && !(await loadAvisos(query, id), avisoTable)) stop(503, 'migration_required', { migration: '0367' });
    const b = req.body || {};
    if (!AVISO_KINDS.includes(b.kind)) stop(400, 'bad_kind');
    if (!isYmd(b.effective_from)) stop(400, 'bad_date');
    let cuota = null;
    if (b.kind !== 'suspension') {
      cuota = Number(String(b.cuota_mensual == null ? '' : b.cuota_mensual).replace(/[,\s$]/g, ''));
      if (!(cuota > 0 && cuota < 1000000)) stop(400, 'bad_cuota');
      cuota = round2(cuota);
    }
    const r = await query(`INSERT INTO hr_infonavit_avisos (employee_id, kind, effective_from, cuota_mensual, credito, folio, aviso_date, note, created_by)
                           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
      [id, b.kind, b.effective_from, cuota, clean(b.credito, 30), clean(b.folio, 40), isYmd(b.aviso_date) ? b.aviso_date : null, clean(b.note, 300), uidOf(req)]);
    await hrLog({ userId: uidOf(req), kind: 'hr_employee_update', target: `hr_employee:${id}`, detail: { infonavit_aviso: { kind: b.kind, effective_from: b.effective_from, cuota_mensual: cuota } } });
    return { ok: true, id: Number(r.rows[0].id) };
  }));
  app.delete('/api/hr/infonavit/:aid', hg, async (req, reply) => run(reply, async () => {
    const aid = Number(req.params.aid);
    const r = await query(`DELETE FROM hr_infonavit_avisos WHERE id=$1 RETURNING employee_id`, [aid]);
    if (!r.rows[0]) stop(404, 'not_found');
    await hrLog({ userId: uidOf(req), kind: 'hr_employee_update', target: `hr_employee:${r.rows[0].employee_id}`, detail: { infonavit_aviso_deleted: aid } });
    return { ok: true };
  }));
  app.delete('/api/hr/salaries/:sid', hg, async (req, reply) => run(reply, async () => {
    const sid = Number(req.params.sid);
    const s = (await query(`SELECT employee_id, to_char(effective_from,'YYYY-MM-DD') AS f FROM hr_salaries WHERE id=$1`, [sid])).rows[0];
    if (!s) stop(404, 'not_found');
    const locked = (await query(`SELECT to_char(MAX(r.period_end),'YYYY-MM-DD') AS d FROM hr_payroll_runs r JOIN hr_payroll_lines l ON l.run_id=r.id
                                  WHERE l.employee_id=$1 AND r.status='confirmed' AND r.deleted_at IS NULL AND COALESCE(to_jsonb(r)->>'kind','weekly')='weekly'`, [s.employee_id])).rows[0];
    if (locked && locked.d && s.f <= locked.d) stop(409, 'period_locked', { locked_until: locked.d });
    await query(`DELETE FROM hr_salaries WHERE id=$1`, [sid]);
    await hrLog({ userId: uidOf(req), kind: 'hr_salary_delete', target: `hr_employee:${s.employee_id}`, detail: { effective_from: s.f } });
    return { ok: true };
  }));

  // ── 근로계약(원본 파일) ─────────────────────────────────────────────────
  app.get('/api/hr/employees/:id/contracts', hg, async (req) => ({ rows: await loadContracts(query, Number(req.params.id)) }));
  app.post('/api/hr/employees/:id/contracts', { preHandler: [authGuard, requireHr], bodyLimit: APPROVAL_FILE_BODY_LIMIT }, async (req, reply) => run(reply, async () => {
    const id = Number(req.params.id), b = req.body || {};
    if (!CONTRACT_TYPES.includes(b.contract_type)) stop(400, 'bad_type');
    if (!isYmd(b.start_date)) stop(400, 'bad_start');
    if (b.end_date && (!isYmd(b.end_date) || b.end_date < b.start_date)) stop(400, 'bad_end');
    if (!(await loadEmployee(query, id))) stop(404, 'not_found');
    let file = null;
    if (b.file_data) {
      const d = decodeApprovalFile(b.file_data, b.file_name, APPROVAL_FILE_MAX_BYTES);
      if (!d.ok) stop(400, 'bad_file', { detail: d.error });
      file = d;
    }
    const r = (await query(
      `INSERT INTO hr_contracts (employee_id, contract_type, start_date, end_date, note, file_name, mime_type, file_size, sha256, file_data, uploaded_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
      [id, b.contract_type, b.start_date, b.end_date || null, clean(b.note, 1000), file ? file.name : null, file ? file.mime : null,
        file ? file.bytes : null, file ? sha256Hex(file.buf) : null, file ? file.buf : null, uidOf(req)])).rows[0];
    await hrLog({ userId: uidOf(req), kind: 'hr_contract_add', target: `hr_employee:${id}`, detail: { contract_id: Number(r.id), type: b.contract_type, file: file ? file.name : null } });
    return { ok: true, id: Number(r.id) };
  }));
  // 파일만 나중에 붙이기
  app.post('/api/hr/contracts/:cid/file', { preHandler: [authGuard, requireHr], bodyLimit: APPROVAL_FILE_BODY_LIMIT }, async (req, reply) => run(reply, async () => {
    const cid = Number(req.params.cid), b = req.body || {};
    const d = decodeApprovalFile(b.file_data, b.file_name, APPROVAL_FILE_MAX_BYTES);
    if (!d.ok) stop(400, 'bad_file', { detail: d.error });
    const r = await query(`UPDATE hr_contracts SET file_name=$2, mime_type=$3, file_size=$4, sha256=$5, file_data=$6, uploaded_by=$7
                           WHERE id=$1 AND deleted_at IS NULL AND file_data IS NULL`, [cid, d.name, d.mime, d.bytes, sha256Hex(d.buf), d.buf, uidOf(req)]);
    if (!r.rowCount) stop(409, 'has_file_or_missing', { note: '이미 파일이 있는 계약입니다. 갱신·교체는 새 계약으로 추가하세요.' });
    await hrLog({ userId: uidOf(req), kind: 'hr_contract_file', target: `hr_contract:${cid}`, detail: { file: d.name } });
    return { ok: true };
  }));
  app.get('/api/hr/contracts/:cid/file', hg, async (req, reply) => {
    const cid = Number(req.params.cid);
    const row = (await query(`SELECT file_name, mime_type, file_data, employee_id FROM hr_contracts WHERE id=$1 AND deleted_at IS NULL AND file_data IS NOT NULL`, [cid])).rows[0];
    if (!row) return reply.code(404).send({ error: 'not_found' });
    await hrLog({ userId: uidOf(req), kind: 'hr_contract_view', target: `hr_contract:${cid}` });
    reply.header('Content-Type', row.mime_type || 'application/octet-stream');
    reply.header('Content-Disposition', `inline; filename="contract-${cid}"; filename*=UTF-8''${encodeURIComponent(row.file_name || 'contrato')}`);
    reply.header('Cache-Control', 'private, no-store');
    return reply.send(Buffer.isBuffer(row.file_data) ? row.file_data : Buffer.from(row.file_data));
  });
  // 계약 삭제(숨김) — 디렉터만
  app.delete('/api/hr/contracts/:cid', hg, async (req, reply) => run(reply, async () => {
    if (req.ctx.perm.role !== 'director') stop(403, 'director_only');
    const cid = Number(req.params.cid);
    const r = await query(`UPDATE hr_contracts SET deleted_at=now(), deleted_by=$2 WHERE id=$1 AND deleted_at IS NULL`, [cid, uidOf(req)]);
    if (!r.rowCount) stop(404, 'not_found');
    await hrLog({ userId: uidOf(req), kind: 'hr_contract_delete', target: `hr_contract:${cid}` });
    return { ok: true };
  }));

  // ── 설정 · 공휴일 ───────────────────────────────────────────────────────
  app.get('/api/hr/settings', hg, async () => {
    const s = await loadSettings(query);
    const y = Number(mxToday().slice(0, 4));
    const hol = await loadHolidays(query, `${y - 1}-01-01`, `${y + 1}-12-31`);
    return { settings: s, holidays: hol.rows };
  });
  app.put('/api/hr/settings', hg, async (req, reply) => run(reply, async () => {
    const b = req.body || {};
    const schedule = parseSchedule(b.schedule);
    if (!schedule) stop(400, 'bad_schedule');
    const grace = Number(b.late_grace_min), wsd = Number(b.week_start_dow), off = Number(b.pay_offset_days);
    const pct = Number(b.prima_vac_pct), hpd = Number(b.hours_per_day), otm = Number(b.ot_min_minutes);
    if (!Number.isInteger(grace) || grace < 0 || grace > 180) stop(400, 'bad_grace');
    if (!Number.isInteger(wsd) || wsd < 1 || wsd > 7) stop(400, 'bad_week_start');
    if (!Number.isInteger(off) || off < -6 || off > 14) stop(400, 'bad_pay_offset');
    if (!(pct >= 25 && pct <= 100)) stop(400, 'bad_prima');
    if (!(hpd > 0 && hpd <= 12)) stop(400, 'bad_hours');
    if (!Number.isInteger(otm) || otm < 1 || otm > 600) stop(400, 'bad_ot_min');
    await query(`UPDATE hr_settings SET schedule=$1, late_grace_min=$2, week_start_dow=$3, pay_offset_days=$4, prima_vac_pct=$5, hours_per_day=$6,
                   ot_min_minutes=$7, updated_by=$8, updated_at=now() WHERE id=1`,
      [JSON.stringify(schedule), grace, wsd, off, pct, hpd, otm, uidOf(req)]);
    // 0364 주 기준 근무시간(시급 = 주급 ÷ 이 값) — 비우면 근무시간표 출근~퇴근 합계
    let wkh = null;
    if (b.week_hours != null && b.week_hours !== '') {
      wkh = Number(b.week_hours);
      if (!(wkh >= 1 && wkh <= 84)) stop(400, 'bad_week_hours');
      wkh = round2(wkh);
    }
    if ('week_hours' in b) {
      try { await query(`UPDATE hr_settings SET week_hours=$1 WHERE id=1`, [wkh]); } catch (e) { if (!(e && e.code === '42703')) throw e; }
    }
    await hrLog({ userId: uidOf(req), kind: 'hr_settings', target: 'hr_settings:1', detail: { schedule, grace, wsd, off, pct, hpd, otm, week_hours: wkh } });
    return { ok: true };
  }));
  // 0362 시험 운영 · 기본 출근 처리 (설정 화면의 별도 카드)
  app.put('/api/hr/settings/trial', hg, async (req, reply) => run(reply, async () => {
    const b = req.body || {};
    const from = b.auto_present_from || null, to = b.auto_present_to || null;
    const fin = b.auto_present_in || null, fout = b.auto_present_out || null;
    if (from && !isYmd(from)) stop(400, 'bad_date');
    if (to && (!isYmd(to) || !from || to < from)) stop(400, 'bad_date');
    if (from && (!isHm(fin || '') || !isHm(fout || '') || fout.slice(0, 5) <= fin.slice(0, 5))) stop(400, 'bad_times');
    try {
      await query(`UPDATE hr_settings SET auto_present_from=$1, auto_present_to=$2, auto_present_in=$3, auto_present_out=$4, pay_trial=$5,
                     updated_by=$6, updated_at=now() WHERE id=1`,
        [from, from ? to : null, from ? fin.slice(0, 5) : null, from ? fout.slice(0, 5) : null, b.pay_trial === true, uidOf(req)]);
    } catch (e) { if (e && e.code === '42703') stop(503, 'migration_required', { migration: '0362' }); throw e; }
    await hrLog({ userId: uidOf(req), kind: 'hr_settings', target: 'hr_settings:1', detail: { trial: { from, to, in: fin, out: fout, pay_trial: b.pay_trial === true } } });
    return { ok: true };
  }));
  // 0363 nómina 자동 계산 설정 — params 는 바꾼 값만 저장(빈 값 = 2026 기본값)
  // ── 0386 주급 CFDI(Recibo de nómina) — 확정 + 지급승인 완료 주를 FiscalAPI 로 발행(SAT 전송) ──
  const sendFile = (reply, f) => {
    if (!f || f.error) return reply.code(f && f.error === 'not_found' ? 404 : 409).send(f || { error: 'no_file' });
    const s = String(f.data); const i = s.indexOf('base64,'); const buf = Buffer.isBuffer(f.data) ? f.data : Buffer.from(i >= 0 ? s.slice(i + 7) : s, 'base64');
    return reply.header('Content-Type', f.mime_type || 'application/octet-stream')
      .header('Content-Disposition', `attachment; filename="${String(f.file_name || 'file').replace(/[^\w.\-]+/g, '_')}"`).send(buf);
  };
  // 0411 이 회차 CFDI 자동 발행 날짜 지정 — { date:'YYYY-MM-DD'|null, time:'HH:MM'|null } · null 이면 매주 요일 규칙으로
  app.put('/api/hr/payroll/runs/:id/cfdi-auto', hg, async (req, reply) => run(reply, async () => {
    const b = req.body || {}, id = Number(req.params.id);
    const r = (await query(`SELECT id, deleted_at, (to_jsonb(x)->>'cfdi_external') = 'true' AS ext, (to_jsonb(x)->>'cfdi_auto_date') AS d0, (to_jsonb(x)->>'cfdi_auto_time') AS t0
                              FROM hr_payroll_runs x WHERE id=$1`, [id])).rows[0];
    if (!r || r.deleted_at) stop(404, 'not_found');
    if (r.ext) stop(409, 'cfdi_external', { note: 'CONTPAQi 에서 발행한 회차로 표시되어 있습니다' });
    const date = b.date == null || b.date === '' ? null : String(b.date);
    if (date && !isYmd(date)) stop(400, 'bad_date');
    const time = date && b.time ? String(b.time).trim() : null;
    if (time && !isHm(time)) stop(400, 'bad_time', { note: '시각은 HH:MM' });
    await query(`UPDATE hr_payroll_runs SET cfdi_auto_date=$2, cfdi_auto_time=$3, updated_at=now() WHERE id=$1`, [id, date, time]);
    await hrLog({ userId: uidOf(req), kind: 'hr_payroll_cfdi_auto', target: `hr_payroll_run:${id}`, detail: { from: { date: r.d0, time: r.t0 }, to: { date, time } } });
    return { ok: true, date, time };
  }));
  app.get('/api/hr/payroll/runs/:id/cfdi', hg, async (req, reply) => run(reply, async () => {
    const st = await runCfdiState(Number(req.params.id));
    if (st.error) stop(404, st.error);
    return st;
  }));
  // 지금 발행(수동) — 금요일 자동 발행을 기다리지 않고. body: { line_ids?: [] }
  app.post('/api/hr/payroll/runs/:id/cfdi/stamp', hg, async (req, reply) => run(reply, async () => {
    const b = req.body || {};
    const ids = Array.isArray(b.line_ids) && b.line_ids.length ? b.line_ids.map(Number).filter((x) => x > 0) : null;
    const r = await stampRun(Number(req.params.id), { userId: uidOf(req) }, { lineIds: ids });
    if (r.error) stop(409, r.error, { note: r.note });
    await hrLog({ userId: uidOf(req), kind: 'hr_cfdi_stamp', target: `hr_payroll_run:${req.params.id}`, detail: { stamped: r.stamped, failed: r.failed } });
    return r;
  }));
  app.post('/api/hr/cfdi/:docId/retry', hg, async (req, reply) => run(reply, async () => {
    const r = await retryNomina(Number(req.params.docId), { userId: uidOf(req) });
    if (r.error && r.error !== 'stamp_failed' && r.error !== 'unknown_result') stop(409, r.error, { note: r.note, errors: r.errors });
    return r;
  }));
  app.get('/api/hr/cfdi/:docId/file/:kind', hg, async (req, reply) => {
    const kind = req.params.kind === 'xml' ? 'xml' : 'pdf';
    return sendFile(reply, await nominaFile(Number(req.params.docId), kind));
  });
  app.get('/api/hr/payroll/runs/:id/cfdi/pdf', hg, async (req, reply) => {
    const r = await runPdfAll(Number(req.params.id));
    return sendFile(reply, r.ok ? { file_name: r.file_name, mime_type: 'application/pdf', data: r.data } : r);
  });
  app.get('/api/hr/settings/cfdi', hg, async () => { const s = await loadNomSettings(); return { settings: s, next_auto: nextAutoSlot(s) }; });
  app.put('/api/hr/settings/cfdi', hg, async (req, reply) => run(reply, async () => {
    const r = await saveNomSettings(req.body || {}, uidOf(req));
    if (r.error) stop(400, r.error, { note: r.note });
    return { ...r, next_auto: nextAutoSlot(r.settings) };
  }));
  app.post('/api/hr/settings/cfdi/employer', hg, async (req, reply) => run(reply, async () => {
    const r = await ensureEmployer();
    if (!r.ok) stop(409, 'employer_failed', { note: r.note, details: r.details });
    return r;
  }));
  // 0369 영업 지원금 — 항목(이름·월 금액·ISR 과세·SBC 포함) + 대상 직원
  app.put('/api/hr/settings/allowances', hg, async (req, reply) => run(reply, async () => {
    const b = req.body || {};
    if (!Array.isArray(b.items) || !Array.isArray(b.employees)) stop(400, 'bad_param');
    for (const i of b.items) { const x = Number(i && i.monthly); if (!Number.isFinite(x) || x < 0 || x > 1000000) stop(400, 'bad_amount'); }
    const out = normAllow(b);
    const keys = new Set(); out.items.forEach((i, k) => { while (keys.has(i.key)) i.key = `${i.key}_${k}`; keys.add(i.key); });
    const exist = new Set((await loadEmployees(query)).map((e) => e.id));
    out.employees = out.employees.filter((x) => exist.has(x.id));
    if (out.employees.some((x) => x.from && x.to && x.to < x.from)) stop(400, 'bad_param', { note: '지원금 종료일이 시작일보다 빠릅니다.' });
    const has = (await query(`SELECT count(*)::int AS c FROM information_schema.columns WHERE table_schema=current_schema() AND table_name='hr_settings' AND column_name='allowances'`)).rows[0].c === 1;
    if (!has) stop(503, 'migration_required', { migration: '0369' });
    await query(`UPDATE hr_settings SET allowances=$1::jsonb, updated_by=$2, updated_at=now() WHERE id=1`, [JSON.stringify(out), uidOf(req)]);
    await hrLog({ userId: uidOf(req), kind: 'hr_settings', target: 'hr_settings:1', detail: { allowances: out } });
    return { ok: true, allowances: out };
  }));
  app.put('/api/hr/settings/nomina', hg, async (req, reply) => run(reply, async () => {
    const b = req.body || {};
    const src = b.params && typeof b.params === 'object' ? b.params : {};
    const out = {};
    for (const k of Object.keys(NOM_DEFAULTS)) {
      const v = src[k];
      if (v == null || v === '') continue;
      if (k === 'uma_from') { if (!isYmd(String(v))) stop(400, 'bad_param', { key: k }); out[k] = String(v); continue; }
      const x = Number(v);
      if (!Number.isFinite(x) || x < 0 || x > 1000000) stop(400, 'bad_param', { key: k });
      if (k.endsWith('_pct') && x > 100) stop(400, 'bad_param', { key: k });
      if (k === 'net_round' && x > 10) stop(400, 'bad_param', { key: k });
      if (x !== NOM_DEFAULTS[k]) out[k] = x;
    }
    if (!(await hasNominaCols(query))) stop(503, 'migration_required', { migration: '0363' });
    await query(`UPDATE hr_settings SET nomina_auto=$1, nomina_params=$2::jsonb, updated_by=$3, updated_at=now() WHERE id=1`, [b.nomina_auto === true, JSON.stringify(out), uidOf(req)]);
    await hrLog({ userId: uidOf(req), kind: 'hr_settings', target: 'hr_settings:1', detail: { nomina: { auto: b.nomina_auto === true, params: out } } });
    return { ok: true, params: out };
  }));
  app.post('/api/hr/holidays', hg, async (req, reply) => run(reply, async () => {
    const b = req.body || {};
    if (!isYmd(b.date) || !clean(b.name, 120)) stop(400, 'bad_input');
    await query(`INSERT INTO hr_holidays (holiday_date, name, created_by) VALUES ($1,$2,$3) ON CONFLICT (holiday_date) DO UPDATE SET name=EXCLUDED.name`,
      [b.date, clean(b.name, 120), uidOf(req)]);
    return { ok: true };
  }));
  app.delete('/api/hr/holidays/:date', hg, async (req, reply) => run(reply, async () => {
    if (!isYmd(req.params.date)) stop(400, 'bad_date');
    await query(`DELETE FROM hr_holidays WHERE holiday_date=$1`, [req.params.date]);
    return { ok: true };
  }));

  // ── ② 출퇴근: 지문기 파일 업로드 ────────────────────────────────────────
  //   body: { file_name, rows:[{emp_no, date, time}] } (화면에서 열을 고른 값) — 서버가 정규화·중복 제거
  app.post('/api/hr/punches/upload', { preHandler: [authGuard, requireHr], bodyLimit: 20 * 1024 * 1024 }, async (req, reply) => run(reply, async () => {
    const b = req.body || {};
    const raw = Array.isArray(b.rows) ? b.rows : null;
    if (!raw || !raw.length) stop(400, 'no_rows');
    if (raw.length > 100000) stop(400, 'too_many_rows');
    const good = [], bad = [];
    const seen = new Set();
    let invalid = 0;
    for (const [i, r] of raw.entries()) {
      const p = normPunch(r && r.emp_no, r && r.date, r && r.time);
      if (!p) { invalid++; if (bad.length < 20) bad.push(i + 1); continue; }
      const k = p.emp_no + '|' + p.ts;
      if (seen.has(k)) continue;
      seen.add(k);
      good.push(p);
    }
    if (!good.length) stop(400, 'no_valid_rows', { bad_rows: bad });
    const known = new Set((await query(`SELECT emp_no FROM hr_employees WHERE emp_no IS NOT NULL AND deleted_at IS NULL`)).rows.map((r) => r.emp_no));
    const dates = good.map((p) => p.ts.slice(0, 10)).sort();
    return withTx(async (c) => {
      const q = c.query.bind(c);
      const bid = Number((await q(`INSERT INTO hr_punch_batches (file_name, total_rows, date_from, date_to, created_by) VALUES ($1,$2,$3,$4,$5) RETURNING id`,
        [clean(b.file_name, 200), raw.length, dates[0], dates[dates.length - 1], uidOf(req)])).rows[0].id);
      let ins = 0;
      for (let i = 0; i < good.length; i += 500) {
        const chunk = good.slice(i, i + 500);
        const args = [], vals = [];
        chunk.forEach((p, j) => { args.push(p.emp_no, p.ts); vals.push(`($${j * 2 + 1},$${j * 2 + 2},'upload',${bid},${uidOf(req)})`); });
        const r = await q(`INSERT INTO hr_punches (emp_no, punched_at, source, batch_id, created_by) VALUES ${vals.join(',')}
                           ON CONFLICT (emp_no, punched_at) DO NOTHING`, args);
        ins += r.rowCount || 0;
      }
      const unmatchedNos = [...new Set(good.map((p) => p.emp_no).filter((e) => !known.has(e)))];
      const unmatched = good.filter((p) => !known.has(p.emp_no)).length;
      await q(`UPDATE hr_punch_batches SET inserted=$2, duplicates=$3, unmatched=$4 WHERE id=$1`, [bid, ins, good.length - ins, unmatched]);
      await hrLog({ userId: uidOf(req), kind: 'hr_punch_upload', target: `hr_punch_batch:${bid}`, detail: { rows: raw.length, inserted: ins } });
      return { ok: true, batch_id: bid, total: raw.length, valid: good.length, inserted: ins, duplicates: good.length - ins, invalid, bad_rows: bad,
        date_from: dates[0], date_to: dates[dates.length - 1], unmatched_emp_nos: unmatchedNos, unmatched };
    });
  }));
  app.get('/api/hr/punches/batches', hg, async () => ({
    rows: (await query(`SELECT b.id, b.file_name, b.total_rows, b.inserted, b.duplicates, b.unmatched, to_char(b.date_from,'YYYY-MM-DD') AS date_from,
                               to_char(b.date_to,'YYYY-MM-DD') AS date_to, to_char(b.created_at,'YYYY-MM-DD HH24:MI') AS created_at, u.name AS by_name
                          FROM hr_punch_batches b LEFT JOIN users u ON u.id=b.created_by ORDER BY b.id DESC LIMIT 50`)).rows
      .map((r) => ({ ...r, id: Number(r.id), total_rows: n(r.total_rows), inserted: n(r.inserted), duplicates: n(r.duplicates), unmatched: n(r.unmatched) })),
  }));
  // 외출 사유 — 외출(나가기) 기록 한 건: 메모(note) · 구분(cat) · 공제 판단(deduct: true/false/null). 보낸 항목만 바꾼다.
  app.put('/api/hr/punches/:id/note', hg, async (req, reply) => run(reply, async () => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) stop(400, 'bad_id');
    const b = req.body || {}, sets = [], args = [id], det = {};
    if ('note' in b) { args.push(clean(b.note, 200)); sets.push(`note=$${args.length}`); det.note = args[args.length - 1]; }
    if ('cat' in b) {
      const c = b.cat == null || b.cat === '' ? null : String(b.cat);
      if (c && !OUT_CATS[c]) stop(400, 'bad_cat');
      args.push(c); sets.push(`out_cat=$${args.length}`); det.cat = c;
    }
    if ('deduct' in b) {
      const v = b.deduct === true ? true : b.deduct === false ? false : null;
      args.push(v); sets.push(`out_deduct=$${args.length}`); det.deduct = v;
    }
    if (!sets.length) stop(400, 'nothing');
    const r = await query(`UPDATE hr_punches SET ${sets.join(', ')} WHERE id=$1 RETURNING emp_no, to_char(punched_at,'YYYY-MM-DD HH24:MI:SS') AS at`, args);
    if (!r.rows.length) stop(404, 'not_found');
    await hrLog({ userId: uidOf(req), kind: 'hr_punch_note', target: `hr_punch:${id}`, detail: { emp_no: r.rows[0].emp_no, at: r.rows[0].at, ...det } });
    return { ok: true, ...det };
  }));
  // 0408 지문 기록 구분 보정 — 시각은 못 바꾸고 구분만(0 출근 · 1 퇴근 · 2 외출 나가기 · 3 외출 복귀). 처음 값은 남김, 원래대로 돌리면 보정 표시 지움
  app.put('/api/hr/punches/:id/state', hg, async (req, reply) => run(reply, async () => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) stop(400, 'bad_id');
    const st = Number((req.body || {}).state);
    if (![0, 1, 2, 3].includes(st)) stop(400, 'bad_state', { note: '구분은 출근·퇴근·외출 나가기·외출 복귀 중 하나' });
    const cur = (await query(`SELECT emp_no, punch_state, to_char(punched_at,'YYYY-MM-DD HH24:MI:SS') AS at, (to_jsonb(hr_punches)->>'state_fixed_at') AS fixed_at,
                                     (to_jsonb(hr_punches)->>'punch_state_orig') AS s0 FROM hr_punches WHERE id=$1`, [id])).rows[0];
    if (!cur) stop(404, 'not_found');
    const before = cur.punch_state == null ? null : Number(cur.punch_state);
    const orig = cur.fixed_at ? (cur.s0 == null ? null : Number(cur.s0)) : before;
    if (st === before) return { ok: true, state: st, unchanged: true };
    // 확정된 주급 기간이면 막음(급여가 이미 계산됨)
    const lockedRun = (await query(`SELECT r.id FROM hr_payroll_runs r JOIN hr_payroll_lines l ON l.run_id=r.id JOIN hr_employees e ON e.id=l.employee_id
                                     WHERE e.emp_no=$1 AND r.status='confirmed' AND r.deleted_at IS NULL AND $2::date BETWEEN r.period_start AND r.period_end
                                       AND COALESCE(to_jsonb(r)->>'kind','weekly')='weekly' LIMIT 1`, [cur.emp_no, cur.at.slice(0, 10)])).rows[0];
    if (lockedRun) stop(409, 'period_locked', { note: '이 날짜의 주급이 확정되어 있습니다. 급여에서 「확정 풀기」 후 바꾸세요.' });
    if (st === orig) await query(`UPDATE hr_punches SET punch_state=$2, punch_state_orig=NULL, state_fixed_by=NULL, state_fixed_at=NULL WHERE id=$1`, [id, st]);
    else await query(`UPDATE hr_punches SET punch_state=$2, punch_state_orig=$3, state_fixed_by=$4, state_fixed_at=now() WHERE id=$1`, [id, st, orig, uidOf(req)]);
    await hrLog({ userId: uidOf(req), kind: 'hr_punch_state', target: `hr_punch:${id}`, detail: { emp_no: cur.emp_no, at: cur.at, from: before, to: st, orig } });
    return { ok: true, state: st, orig };
  }));
  // 지문 기록 삭제 — 디렉터 전용(테스트·오타 정리). 지운 기록 내용은 감사 로그에 남긴다.
  app.post('/api/hr/punches/delete', { preHandler: [authGuard, requireDirector] }, async (req, reply) => run(reply, async () => {
    const ids = [...new Set(((req.body || {}).ids || []).map(Number).filter((x) => Number.isInteger(x) && x > 0))];
    if (!ids.length) stop(400, 'no_ids');
    if (ids.length > 500) stop(400, 'too_many');
    const r = await query(`DELETE FROM hr_punches WHERE id = ANY($1::bigint[])
                           RETURNING id, emp_no, to_char(punched_at,'YYYY-MM-DD HH24:MI:SS') AS at, source, punch_state, note`, [ids]);
    await hrLog({ userId: uidOf(req), kind: 'hr_punch_delete', target: 'hr_punches', detail: { count: r.rows.length, rows: r.rows } });
    return { ok: true, deleted: r.rows.length };
  }));
  // 직원 마스터에 없는 지문기 번호(최근 60일)
  app.get('/api/hr/punches/unmatched', hg, async () => {
    const from = addDays(mxToday(), -60);
    const rows = (await query(`SELECT p.emp_no, count(*)::int AS c, to_char(MAX(p.punched_at),'YYYY-MM-DD') AS last
                                 FROM hr_punches p WHERE p.punched_at >= $1
                                  AND p.emp_no NOT IN (SELECT emp_no FROM hr_employees WHERE emp_no IS NOT NULL AND deleted_at IS NULL)
                                GROUP BY p.emp_no ORDER BY p.emp_no`, [from + ' 00:00:00'])).rows;
    return { rows: rows.map((r) => ({ emp_no: r.emp_no, count: n(r.c), last: r.last })) };
  });

  // ── 근태 조회 · 보정 ────────────────────────────────────────────────────
  app.get('/api/hr/attendance', hg, async (req, reply) => run(reply, async () => {
    const from = req.query.from, to = req.query.to;
    if (!isYmd(from) || !isYmd(to) || to < from) stop(400, 'bad_range');
    if (dateRange(from, to).length > 62) stop(400, 'range_too_long');
    const emps = (await loadEmployees(query)).filter((e) => inPeriod(e, from, to));
    return attendance(query, from, to, emps);
  }));
  app.put('/api/hr/attendance/override', hg, async (req, reply) => run(reply, async () => {
    const b = req.body || {};
    const eid = Number(b.employee_id);
    if (!eid || !isYmd(b.work_date)) stop(400, 'bad_input');
    if (!OVERRIDE_KINDS.includes(b.kind)) stop(400, 'bad_kind');
    const note = clean(b.note, 500);
    if (!note) stop(400, 'note_required');
    let inT = null, outT = null;
    if (b.kind === 'times') {
      inT = b.in_time || null; outT = b.out_time || null;
      if ((inT && !isHm(inT)) || (outT && !isHm(outT)) || (!inT && !outT)) stop(400, 'bad_times');
      if (inT && outT && outT <= inT) stop(400, 'bad_times');
    }
    await lockedPeriodCheck(query, eid, b.work_date);
    await query(`INSERT INTO hr_day_overrides (employee_id, work_date, kind, in_time, out_time, note, created_by, updated_by)
                 VALUES ($1,$2,$3,$4,$5,$6,$7,$7)
                 ON CONFLICT (employee_id, work_date) DO UPDATE SET kind=EXCLUDED.kind, in_time=EXCLUDED.in_time, out_time=EXCLUDED.out_time,
                   note=EXCLUDED.note, updated_by=EXCLUDED.updated_by, updated_at=now()`,
      [eid, b.work_date, b.kind, inT, outT, note, uidOf(req)]);
    await hrLog({ userId: uidOf(req), kind: 'hr_attendance_override', target: `hr_employee:${eid}`, detail: { date: b.work_date, kind: b.kind, in: inT, out: outT, note } });
    return { ok: true };
  }));
  app.delete('/api/hr/attendance/override', hg, async (req, reply) => run(reply, async () => {
    const eid = Number(req.query.employee_id), d = req.query.work_date;
    if (!eid || !isYmd(d)) stop(400, 'bad_input');
    await lockedPeriodCheck(query, eid, d);
    await query(`DELETE FROM hr_day_overrides WHERE employee_id=$1 AND work_date=$2`, [eid, d]);
    await hrLog({ userId: uidOf(req), kind: 'hr_attendance_override_delete', target: `hr_employee:${eid}`, detail: { date: d } });
    return { ok: true };
  }));
  async function lockedPeriodCheck(q, eid, d) {
    const r = (await q(`SELECT r.id FROM hr_payroll_runs r JOIN hr_payroll_lines l ON l.run_id=r.id
                         WHERE l.employee_id=$1 AND r.status='confirmed' AND r.deleted_at IS NULL AND r.period_start <= $2 AND r.period_end >= $2
                           AND COALESCE(to_jsonb(r)->>'kind','weekly')='weekly' LIMIT 1`, [eid, d])).rows[0];
    if (r) stop(409, 'period_locked', { run_id: Number(r.id), note: '이미 확정된 급여 주간입니다. 급여 확정을 풀고(지급승인 문서가 없을 때) 고치세요.' });
  }

  // ── 휴가 ────────────────────────────────────────────────────────────────
  app.get('/api/hr/leaves', hg, async (req) => {
    const eid = req.query.employee_id ? Number(req.query.employee_id) : null;
    return { rows: await loadLeaves(query, { employeeId: eid }) };
  });
  app.get('/api/hr/vacation/:id', hg, async (req, reply) => run(reply, async () => {
    const emp = await loadEmployee(query, Number(req.params.id));
    if (!emp) stop(404, 'not_found');
    const leaves = await loadLeaves(query, { employeeId: emp.id });
    return { employee: { id: emp.id, name: emp.name, hire_date: emp.hire_date }, balance: vacationBalance(emp, leaves, mxToday()), leaves };
  }));
  // 휴가 신청 미리보기 — 결재 작성 화면에서 남은 휴가 · 신청 일수 · 모자라는 휴가 · 다음 발생 차감을 보여 줌
  //   GET ?employee_id=(인사담당만 다른 직원)&start=&end=
  app.get('/api/hr/leaves/preview', g, async (req, reply) => run(reply, async () => {
    const qy = req.query || {}, uid = uidOf(req), hr = isHr(req.ctx.perm);
    const emp = qy.employee_id && hr ? await loadEmployee(query, Number(qy.employee_id)) : await employeeOfUser(query, uid);
    if (!emp) stop(404, 'no_employee');
    const existing = (await loadLeaves(query, { employeeId: emp.id })).filter((l) => l.phase !== 'void');
    const bal = vacationBalance(emp, existing, mxToday());
    let days = 0;
    if (isYmd(qy.start) && isYmd(qy.end) && qy.end >= qy.start && dateRange(qy.start, qy.end).length <= 60) {
      const settings = await loadSettings(query);
      const hol = await loadHolidays(query, qy.start, qy.end);
      days = leaveWorkdays(qy.start, qy.end, settings.schedule, hol.set);
    }
    const plan = vacPlan(bal, days);
    // 무급 처리 선택 시 참고: 그 날의 세전 일급(SD) × 모자라는 일수(세전, 주급에서 차감)
    const sal = (await loadSalaries(query)).get(emp.id) || [];
    const sd = rateOn(sal, isYmd(qy.start) ? qy.start : mxToday()) || 0;
    return { employee: { id: emp.id, name: emp.name, hire_date: emp.hire_date }, years: bal.years, ...plan,
      unpaid_whole: Math.floor(plan.shortage), sd, unpaid_amount: round2(sd * Math.floor(plan.shortage)) };
  }));
  // 휴가 신청 → 전자결재 임시저장(본인이 기안). 상신은 화면이 이어서 /api/approvals/:id/submit 호출.
  //   body: { employee_id?(인사담당만 — 다른 직원 대신), leave_type, start_date, end_date, reason, force? }
  app.post('/api/hr/leaves', g, async (req, reply) => run(reply, async () => {
    const b = req.body || {}, uid = uidOf(req), hr = isHr(req.ctx.perm);
    let emp = null;
    if (b.employee_id && hr) emp = await loadEmployee(query, Number(b.employee_id));
    else emp = await employeeOfUser(query, uid);
    if (!emp) stop(404, 'no_employee', { note: hr ? '직원을 고르세요.' : '인사 담당에게 ERP 계정을 직원 정보에 연결해 달라고 요청하세요.' });
    // 휴가 신청 = 연차 휴가(휴가 잔여에서 차감)만. 개인 사정 등 시간 단위는 외출신청으로.
    b.leave_type = 'vacaciones';
    const pref = null;
    const altPlan = clean(b.alt_plan, 1000);
    if (!isYmd(b.start_date) || !isYmd(b.end_date) || b.end_date < b.start_date) stop(400, 'bad_dates');
    if (dateRange(b.start_date, b.end_date).length > 60) stop(400, 'too_long');
    if (b.start_date < emp.hire_date || (emp.leave_date && b.end_date > emp.leave_date)) stop(400, 'outside_employment');
    const settings = await loadSettings(query);
    const hol = await loadHolidays(query, b.start_date, b.end_date);
    const days = leaveWorkdays(b.start_date, b.end_date, settings.schedule, hol.set);
    if (!(days > 0)) stop(400, 'no_workdays', { note: '고른 기간에 근무일이 없습니다(휴무일·공휴일만).' });
    const reason = clean(b.reason, 1000);
    const existing = (await loadLeaves(query, { employeeId: emp.id })).filter((l) => l.phase !== 'void');
    const overlap = existing.find((l) => l.start_date <= b.end_date && l.end_date >= b.start_date);
    if (overlap) stop(409, 'overlap', { note: `겹치는 신청이 있습니다: ${overlap.start_date} ~ ${overlap.end_date} (${overlap.doc_no || '임시저장'})` });
    const today = mxToday();
    const bal = vacationBalance(emp, existing, today);
    // 2026-12-09 휴가 선사용(가불): 잔여가 모자라면 다음 휴가 발생분에서 빌려 씀 — 누적 최대 VAC_ADVANCE_MAX 일(잔여 −10 까지)
    //   기록은 일반 휴가와 같음(승인 → 사용) → 잔여가 음수로 남고, 다음 입사 기념일 발생분에서 자동 차감
    const plan = vacPlan(bal, days);
    // 2026-12-11 모자라는 휴가 처리를 신청자가 고름: 'advance' = 다음 휴가에서 빌려 씀(선사용) · 'unpaid' = 무급(급여에서 차감)
    const mode = b.shortage_mode === 'unpaid' ? 'unpaid' : (b.shortage_mode === 'advance' || b.advance === true ? 'advance' : null);
    let after = plan.after, advance = plan.advance;
    let vacDays = days, unpaidDays = 0, vacEnd = b.end_date, unpaidStart = null;
    if (plan.shortage > 0 && mode === 'unpaid') {
      // 앞쪽 근무일은 남은 휴가로, 나머지 근무일은 무급 허가(permiso sin goce)로 나눔
      const wds = dateRange(b.start_date, b.end_date).filter((d) => settings.schedule[String(isoDow(d))] && !hol.set.has(d));
      vacDays = Math.max(0, Math.min(wds.length, Math.floor(Math.max(0, bal.available))));
      unpaidDays = wds.length - vacDays;
      vacEnd = vacDays > 0 ? wds[vacDays - 1] : null;
      unpaidStart = wds[vacDays];
      after = Math.round((bal.available - vacDays) * 10) / 10; advance = 0;
    }
    if (advance > 0) {
      const ng = plan.next_grant;
      const info = plan;
      if (after < -VAC_ADVANCE_MAX && !(hr && b.force === true)) {
        stop(409, 'vac_advance_limit', { ...info, note: `선사용 한도 초과 — 신청 후 잔여 ${after}일 (최대 −${VAC_ADVANCE_MAX}일까지 빌려 쓸 수 있습니다)` });
      }
      if (mode !== 'advance' && !(hr && b.force === true)) {
        stop(409, 'vac_insufficient', { ...info, advance_ok: !plan.over_limit, unpaid_ok: true,
          note: `남은 휴가 ${bal.available}일 · 신청 ${days}일 — ${advance}일을 다음 휴가${ng ? `(${ng.date} 발생 ${ng.days}일)` : ''}에서 빌려 써야 합니다` });
      }
    }
    const cat = (await query(`SELECT id FROM approval_categories WHERE name=$1 ORDER BY active DESC, id LIMIT 1`, [LEAVE_CATEGORY])).rows[0];
    if (!cat) stop(503, 'migration_required', { migration: '0348' });
    const lines = [
      `■ 신청자: ${emp.name}${emp.position ? ` · ${emp.position}` : ''}${emp.dept ? ` · ${emp.dept}` : ''}`,
      `■ 종류: ${LEAVE_LABEL[b.leave_type]}`,
      `■ 기간: ${b.start_date} ~ ${b.end_date} · 근무일 ${days}일 (휴무일·공휴일 제외)`,
      b.leave_type === 'vacaciones' ? `■ 휴가 잔여: 신청 전 ${bal.available}일 → 승인 시 ${after}일` : null,
      unpaidDays > 0 ? `■ 모자라는 휴가 처리(신청자 선택): 무급 — 급여에서 차감` : null,
      unpaidDays > 0 && vacDays > 0 ? `   · 휴가 사용 ${vacDays}일: ${b.start_date} ~ ${vacEnd}` : null,
      unpaidDays > 0 ? `   · 무급 ${unpaidDays}일: ${unpaidStart} ~ ${b.end_date} — 해당 주급에서 하루치 일급 + 주휴(Séptimo) 1/6씩 차감(Permiso sin goce)` : null,
      advance > 0 ? `■ 모자라는 휴가 처리(신청자 선택): 선사용 — 다음 휴가에서 빌려 씀` : null,
      advance > 0 ? `■ ⚠ 휴가 선사용 ${advance}일 — 다음 휴가 발생분에서 차감${bal.next_grant ? ` (${bal.next_grant.date} 발생 예정 ${bal.next_grant.days}일 → 차감 후 ${Math.round((after + bal.next_grant.days) * 10) / 10}일)` : ''} · 선사용 한도 ${VAC_ADVANCE_MAX}일` : null,
      reason ? `■ 사유: ${reason}` : null,
      b.leave_type !== 'vacaciones' ? `■ 급여 처리(본인 희망): ${pref === 'deduct' ? '공제 희망 — 그날 급여에서 뺍니다' : '불공제 희망 — 급여를 그대로 받기를 요청합니다'}` : '■ 급여 처리: 연차 휴가 — 휴가 잔여에서 차감, 급여 공제 없음',
      b.leave_type !== 'vacaciones' && altPlan ? `■ 공제 대신 대체 방안: ${altPlan}` : null,
      b.leave_type !== 'vacaciones' ? '■ 급여 공제 여부는 승인자가 결재 화면에서 결정합니다.' : null,
      '※ 인사 › 휴가에서 자동 생성 — 금액 없는 결재입니다. 승인되면 근태·휴가 잔여·급여에 자동 반영됩니다.',
    ].filter(Boolean);
    return withTx(async (c) => {
      const q = c.query.bind(c);
      const d = await createApprovalDraft(q, uid, {
        title: `${b.leave_type === 'vacaciones' ? '휴가신청' : '허가신청'} · ${emp.name} · ${b.start_date}${b.end_date !== b.start_date ? ' ~ ' + b.end_date : ''} (${days}일${unpaidDays > 0 ? ` · 무급 ${unpaidDays}일` : advance > 0 ? ` · 선사용 ${advance}일` : ''})`,
        vendor: emp.name, category_id: Number(cat.id), body_rich: lines.map((v) => ({ t: 'p', v })),
        pay_due: b.start_date, pay_method: '계좌이체', iva_applied: false, currency: 'MXN', payment_type: 'once', orig_sub: 0,
        auto_note: `인사 › 휴가 신청 · ${emp.name} · ${LEAVE_LABEL[b.leave_type]} ${days}일`,
      });
      await q(`UPDATE approval_documents SET exec_required=false WHERE id=$1`, [d.id]);
      let lid = null, uid2 = null;
      if (vacDays > 0) lid = Number((await q(`INSERT INTO hr_leave_requests (employee_id, leave_type, start_date, end_date, days, reason, document_id, created_by)
                                   VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
        [emp.id, b.leave_type, b.start_date, vacEnd, vacDays, reason, d.id, uid])).rows[0].id);
      if (unpaidDays > 0) {
        // 무급 부분: 같은 결재 문서에 묶인 무급 허가 — 신청자가 무급을 골랐으므로 공제 결정은 확정(승인자 결정 불필요)
        uid2 = Number((await q(`INSERT INTO hr_leave_requests (employee_id, leave_type, start_date, end_date, days, reason, document_id, created_by)
                                   VALUES ($1,'permiso_sin_goce',$2,$3,$4,$5,$6,$7) RETURNING id`,
          [emp.id, unpaidStart, b.end_date, unpaidDays, `휴가 부족분 무급 처리${reason ? ' · ' + reason : ''}`, d.id, uid])).rows[0].id);
        await q(`UPDATE hr_leave_requests SET decided_deduct=true, decided_by=$2, decided_at=now() WHERE id=$1`, [uid2, uid]);
        if (!lid) lid = uid2;
      }
      if (b.leave_type !== 'vacaciones') await q(`UPDATE hr_leave_requests SET deduct_pref=$2, alt_plan=$3 WHERE id=$1`, [lid, pref, altPlan]);
      await hrLog({ userId: uid, kind: 'hr_leave_request', target: `hr_leave:${lid}`, detail: { employee_id: emp.id, type: b.leave_type, start: b.start_date, end: b.end_date, days, document_id: d.id, advance: advance || 0, unpaid_days: unpaidDays, unpaid_id: uid2, balance_after: after } });
      return { ok: true, id: lid, document_id: d.id, days, advance, unpaid_days: unpaidDays, vac_days: vacDays, balance_after: after, url: `refatrix-approval.html#doc=${d.id}` };
    });
  }));
  // 신청 취소 — 결재 전(임시저장)이면 문서도 지운다. 결재 중·승인 건은 전자결재에서 처리(회수·반려).
  app.post('/api/hr/leaves/:id/cancel', g, async (req, reply) => run(reply, async () => {
    const id = Number(req.params.id), uid = uidOf(req), hr = isHr(req.ctx.perm);
    const l = (await loadLeaves(query)).find((x) => x.id === id);
    if (!l) stop(404, 'not_found');
    const me = await employeeOfUser(query, uid);
    if (!hr && !(me && me.id === l.employee_id)) stop(404, 'not_found');
    if (l.cancelled) return { ok: true };
    if (['progress', 'approved', 'paid'].includes(l.doc_phase)) stop(409, 'in_approval', { note: '결재가 진행 중이거나 승인된 신청입니다. 전자결재에서 회수(또는 반려)하세요.', document_id: l.document_id });
    return withTx(async (c) => {
      const q = c.query.bind(c);
      if (l.doc_phase === 'draft' && l.document_id) await q(`UPDATE approval_documents SET deleted_at=now(), updated_at=now() WHERE id=$1 AND status='draft' AND deleted_at IS NULL`, [l.document_id]);
      await q(`UPDATE hr_leave_requests SET cancelled_at=now(), cancelled_by=$2 WHERE id=$1`, [id, uid]);
      if (l.document_id) await q(`UPDATE hr_leave_requests SET cancelled_at=now(), cancelled_by=$2 WHERE document_id=$1 AND cancelled_at IS NULL`, [l.document_id, uid]);   // 휴가+무급으로 나뉜 신청
      await hrLog({ userId: uid, kind: 'hr_leave_cancel', target: `hr_leave:${id}` });
      return { ok: true };
    });
  }));

  // ── 외출 신청(전자결재 「외출신청」) ─────────────────────────────────────
  //   body: { employee_id?(인사담당만), work_date, time_from, time_to?, reason, deduct_pref: 'deduct'|'no_deduct' }
  //   승인되면 그 시각대의 외출이 「전자결재」로 연결되고, 신청서의 공제 선택대로 근태·급여에 반영된다.
  // 휴가·외출 카테고리 결재 문서 중 인사 신청에 연결되지 않은 것(예전 일반 양식 등) — 휴가 탭 기록에 함께 보인다
  app.get('/api/hr/approval-docs', hg, async () => {
    const rows = (await query(
      `SELECT d.id, d.doc_no, d.title, d.status, d.deleted_at, ac.name AS category, u.name AS drafter_name,
              to_char(COALESCE(d.submitted_at, d.created_at) AT TIME ZONE 'America/Mexico_City','YYYY-MM-DD') AS doc_date
         FROM approval_documents d JOIN approval_categories ac ON ac.id = d.category_id LEFT JOIN users u ON u.id = d.drafter_id
        WHERE ac.name IN ($1,$2) AND d.deleted_at IS NULL
          AND NOT EXISTS (SELECT 1 FROM approval_documents c WHERE c.parent_id = d.id)
        ORDER BY d.id DESC LIMIT 300`, [LEAVE_CATEGORY, OUTING_CATEGORY])).rows;
    const out = [];
    for (const r of rows) {
      if (await hrLinkForDoc(query, r.id)) continue;
      out.push({ id: Number(r.id), doc_no: r.doc_no, title: r.title, kind: r.category === OUTING_CATEGORY ? 'outing' : 'leave',
        drafter_name: r.drafter_name || null, doc_date: r.doc_date, doc_phase: docPhase(r) });
    }
    return { rows: out };
  });
  app.get('/api/hr/outings', hg, async (req) => ({ rows: await loadOutings(query, { employeeId: req.query.employee_id ? Number(req.query.employee_id) : null }) }));
  app.post('/api/hr/outings', g, async (req, reply) => run(reply, async () => {
    const b = req.body || {}, uid = uidOf(req), hr = isHr(req.ctx.perm);
    let emp = null;
    if (b.employee_id && hr) emp = await loadEmployee(query, Number(b.employee_id));
    else emp = await employeeOfUser(query, uid);
    if (!emp) stop(404, 'no_employee', { note: hr ? '직원을 고르세요.' : '인사 담당에게 ERP 계정을 직원 정보에 연결해 달라고 요청하세요.' });
    if (!isYmd(b.work_date)) stop(400, 'bad_dates');
    if (!isHm(b.time_from)) stop(400, 'bad_time', { note: '나가는 시각을 넣으세요.' });
    const tto = b.time_to ? String(b.time_to) : null;
    if (tto && (!isHm(tto) || tto <= b.time_from)) stop(400, 'bad_time', { note: '돌아오는 시각은 나가는 시각보다 늦어야 합니다.' });
    if (!['deduct', 'no_deduct'].includes(b.deduct_pref)) stop(400, 'bad_pref', { note: '공제 희망 / 불공제 희망 중 하나를 고르세요.' });
    const reason = clean(b.reason, 1000);
    if (!reason) stop(400, 'no_reason', { note: '외출 사유를 적으세요.' });
    const altPlan = clean(b.alt_plan, 1000);
    const cat = (await query(`SELECT id FROM approval_categories WHERE name=$1 ORDER BY active DESC, id LIMIT 1`, [OUTING_CATEGORY])).rows[0];
    if (!cat) stop(503, 'migration_required', { migration: '0352' });
    const pref = b.deduct_pref === 'deduct' ? '공제 희망 — 외출 시간만큼 급여에서 뺍니다' : '불공제 희망 — 외출 시간도 급여를 그대로 받습니다(결재권자 판단)';
    const lines = [
      `■ 신청자: ${emp.name}${emp.position ? ` · ${emp.position}` : ''}${emp.dept ? ` · ${emp.dept}` : ''}`,
      `■ 외출일: ${b.work_date} · ${b.time_from}${tto ? ` ~ ${tto}` : ' ~ (복귀 미정)'}`,
      `■ 사유: ${reason}`,
      `■ 급여 처리(본인 희망): ${pref}`,
      altPlan ? `■ 공제 대신 대체 방안: ${altPlan}` : null,
      '■ 급여 공제 여부는 승인자가 결재 화면에서 결정합니다.',
      '※ 인사 › 외출 신청에서 자동 생성 — 금액 없는 결재입니다. 승인되면 그 시각대의 지문 외출 기록에 연결되어 근태·급여에 자동 반영됩니다.',
    ].filter(Boolean);
    return withTx(async (c) => {
      const q = c.query.bind(c);
      const d = await createApprovalDraft(q, uid, {
        title: `외출신청 · ${emp.name} · ${b.work_date} ${b.time_from}${tto ? '~' + tto : ''} (${b.deduct_pref === 'deduct' ? '공제' : '불공제'} 희망)`,
        vendor: emp.name, category_id: Number(cat.id), body_rich: lines.map((v) => ({ t: 'p', v })),
        pay_due: b.work_date, pay_method: '계좌이체', iva_applied: false, currency: 'MXN', payment_type: 'once', orig_sub: 0,
        auto_note: `인사 › 외출 신청 · ${emp.name} · ${b.work_date}`,
      });
      await q(`UPDATE approval_documents SET exec_required=false WHERE id=$1`, [d.id]);
      const oid = Number((await q(`INSERT INTO hr_outing_requests (employee_id, work_date, time_from, time_to, reason, deduct_pref, document_id, created_by)
                                   VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
        [emp.id, b.work_date, b.time_from, tto, reason, b.deduct_pref, d.id, uid])).rows[0].id);
      if (altPlan) await q(`UPDATE hr_outing_requests SET alt_plan=$2 WHERE id=$1`, [oid, altPlan]);
      await hrLog({ userId: uid, kind: 'hr_outing_request', target: `hr_outing:${oid}`, detail: { employee_id: emp.id, date: b.work_date, from: b.time_from, to: tto, pref: b.deduct_pref, document_id: d.id } });
      return { ok: true, id: oid, document_id: d.id };
    });
  }));
  app.post('/api/hr/outings/:id/cancel', g, async (req, reply) => run(reply, async () => {
    const id = Number(req.params.id), uid = uidOf(req), hr = isHr(req.ctx.perm);
    const o = (await loadOutings(query)).find((x) => x.id === id);
    if (!o) stop(404, 'not_found');
    const me = await employeeOfUser(query, uid);
    if (!hr && !(me && me.id === o.employee_id)) stop(404, 'not_found');
    if (o.cancelled) return { ok: true };
    if (['progress', 'approved', 'paid'].includes(o.doc_phase)) stop(409, 'in_approval', { note: '결재가 진행 중이거나 승인된 신청입니다. 전자결재에서 회수(또는 반려)하세요.', document_id: o.document_id });
    return withTx(async (c) => {
      const q = c.query.bind(c);
      if (o.doc_phase === 'draft' && o.document_id) await q(`UPDATE approval_documents SET deleted_at=now(), updated_at=now() WHERE id=$1 AND status='draft' AND deleted_at IS NULL`, [o.document_id]);
      await q(`UPDATE hr_outing_requests SET cancelled_at=now(), cancelled_by=$2 WHERE id=$1`, [id, uid]);
      await hrLog({ userId: uid, kind: 'hr_outing_cancel', target: `hr_outing:${id}` });
      return { ok: true };
    });
  }));

  // ── 전자결재 화면 전용: 이 문서에 연결된 휴가·외출 신청 + 승인자 급여 공제 결정 ──
  async function linkState(docId, req) {
    const l = await hrLinkForDoc(query, docId);
    if (!l) return null;
    const uid = uidOf(req), perm = req.ctx.perm;
    const doc = (await query(`SELECT id, drafter_id, status FROM approval_documents WHERE id=$1`, [docId])).rows[0];
    if (!doc) return null;
    const lines = (await query(`SELECT user_id, status, step_type FROM approval_lines WHERE document_id=$1`, [docId])).rows;
    const mine = lines.some((x) => Number(x.user_id) === uid);
    const pendingMine = lines.some((x) => Number(x.user_id) === uid && x.status === 'pending');
    const director = perm.role === 'director';
    if (!(Number(doc.drafter_id) === uid || mine || director || isHr(perm))) return { hidden: true };
    let r = null;
    if (l.kind === 'outing') r = (await loadOutings(query)).find((x) => x.id === l.id);
    else r = (await loadLeaves(query)).find((x) => x.id === l.id);
    if (!r) return null;
    const needs = l.kind === 'outing' || (r.leave_type !== 'vacaciones' && !!r.deduct_pref);
    const open = ['progress', 'draft'].includes(doc.status);
    return { kind: l.kind, request: r, needs_decision: needs, decided_deduct: r.decided_deduct ?? null,
      can_decide: needs && ((pendingMine && doc.status === 'progress') || (director && open) || (director && doc.status === 'approved')), doc_status: doc.status };
  }
  app.get('/api/hr/approval-link/:docId', g, async (req, reply) => run(reply, async () => {
    const st = await linkState(Number(req.params.docId), req);
    if (!st || st.hidden) return { link: null };
    return { link: st };
  }));
  app.put('/api/hr/approval-link/:docId/decision', g, async (req, reply) => run(reply, async () => {
    const docId = Number(req.params.docId);
    const st = await linkState(docId, req);
    if (!st || st.hidden) stop(404, 'not_found');
    if (!st.can_decide) stop(403, 'forbidden', { note: '결재 차례인 승인자(또는 디렉터)만 결정할 수 있습니다.' });
    const v = (req.body || {}).deduct;
    if (v !== true && v !== false) stop(400, 'bad_input');
    const table = st.kind === 'outing' ? 'hr_outing_requests' : 'hr_leave_requests';
    await query(`UPDATE ${table} SET decided_deduct=$2, decided_by=$3, decided_at=now() WHERE id=$1`, [st.request.id, v, uidOf(req)]);
    await hrLog({ userId: uidOf(req), kind: 'hr_deduct_decision', target: `${st.kind === 'outing' ? 'hr_outing' : 'hr_leave'}:${st.request.id}`, detail: { document_id: docId, deduct: v } });
    return { ok: true, decided_deduct: v };
  }));

  // ── ③ 급여(주급) ────────────────────────────────────────────────────────
  app.get('/api/hr/payroll/runs', hg, async () => {
    const runs = (await query(`SELECT ${RUN_COLS} FROM hr_payroll_runs r LEFT JOIN users cu ON cu.id=r.confirmed_by
                                WHERE r.deleted_at IS NULL ORDER BY r.period_start DESC LIMIT 104`)).rows;
    const out = [];
    for (const r of runs) {
      const lines = await runLines(query, Number(r.id));
      const dd = await runDoc(query, { document_id: r.document_id });
      out.push({ id: Number(r.id), kind: r.kind || 'weekly', agui_year: r.agui_year == null ? null : Number(r.agui_year), cfdi_external: r.cfdi_external === 'true',
        period_start: r.period_start, period_end: r.period_end, pay_date: r.pay_date, status: r.status, pay_trial: r.pay_trial === 'true',
        confirmed_at: r.confirmed_at, confirmed_by_name: r.confirmed_by_name, totals: totals(lines), doc_phase: dd.phase, doc: dd.doc });
    }
    return { rows: out };
  });
  app.post('/api/hr/payroll/runs', hg, async (req, reply) => run(reply, async () => {
    const b = req.body || {};
    const settings = await loadSettings(query);
    // 0392 WEEK AGUINALDO — 기간 = 지급일 하루 · 그 해 한 건
    if (b.kind === 'aguinaldo') {
      if (!isYmd(b.pay_date)) stop(400, 'bad_date', { note: '아기날도 지급일을 넣으세요' });
      const year = Number(b.year) || Number(b.pay_date.slice(0, 4));
      if (!(year >= 2020 && year <= 2100) || Math.abs(Number(b.pay_date.slice(0, 4)) - year) > 1) stop(400, 'bad_year');
      return withTx(async (c) => {
        const q = c.query.bind(c);
        const dup = (await q(`SELECT id FROM hr_payroll_runs WHERE kind='aguinaldo' AND agui_year=$1 AND deleted_at IS NULL`, [year])).rows[0];
        if (dup) stop(409, 'run_exists', { run_id: Number(dup.id) });
        const id = Number((await q(`INSERT INTO hr_payroll_runs (period_start, period_end, pay_date, created_by, kind, agui_year, cfdi_external)
                                    VALUES ($1,$1,$1,$2,'aguinaldo',$3,$4) RETURNING id`, [b.pay_date, uidOf(req), year, b.cfdi_external === true])).rows[0].id);
        const rr = await loadRun(q, id);
        const res = await computeRun(q, rr, uidOf(req));
        await hrLog({ userId: uidOf(req), kind: 'hr_payroll_create', target: `hr_payroll_run:${id}`, detail: { aguinaldo: year, pay_date: b.pay_date } });
        return { ok: true, id, skipped: res.skipped };
      });
    }
    if (!isYmd(b.period_start)) stop(400, 'bad_date');
    const wk = weekOf(b.period_start, settings.week_start_dow);
    if (wk.start !== b.period_start) stop(400, 'not_week_start', { week_start: wk.start });
    const pay = isYmd(b.pay_date) ? b.pay_date : addDays(wk.end, settings.pay_offset_days);
    return withTx(async (c) => {
      const q = c.query.bind(c);
      const dup = (await q(`SELECT id FROM hr_payroll_runs x WHERE period_start=$1 AND deleted_at IS NULL AND COALESCE(to_jsonb(x)->>'kind','weekly')='weekly'`, [wk.start])).rows[0];
      if (dup) stop(409, 'run_exists', { run_id: Number(dup.id) });
      const id = Number((await q(`INSERT INTO hr_payroll_runs (period_start, period_end, pay_date, created_by) VALUES ($1,$2,$3,$4) RETURNING id`,
        [wk.start, wk.end, pay, uidOf(req)])).rows[0].id);
      const res = await computeRun(q, { id, period_start: wk.start, period_end: wk.end, pay_date: pay, kind: 'weekly' }, uidOf(req));
      await hrLog({ userId: uidOf(req), kind: 'hr_payroll_create', target: `hr_payroll_run:${id}`, detail: { period: wk } });
      return { ok: true, id, skipped: res.skipped };
    });
  }));
  app.get('/api/hr/payroll/runs/:id', hg, async (req, reply) => run(reply, async () => {
    let r = await loadRun(query, Number(req.params.id));
    if (!r) stop(404, 'not_found');
    let lines = await runLines(query, r.id);
    // 0363 자동 nómina 가 켜졌는데 예전 방식으로 계산된 계산 중(draft) 주 → 열 때 자동으로 다시 계산(ISR·IMSS 빈 칸 방지)
    const setN = await loadNominaSettings(query);
    const ready = await hasNominaCols(query);
    let autoRecalc = false;
    if (r.status === 'draft' && setN.nomina_auto && ready && lines.some((l) => !l.nomina)) {
      await withTx(async (c) => { const q = c.query.bind(c); const rr = await loadRun(q, r.id, true); if (rr && rr.status === 'draft') await computeRun(q, rr, uidOf(req)); });
      r = await loadRun(query, r.id); lines = await runLines(query, r.id); autoRecalc = true;
    }
    const dd = await runDoc(query, r);
    // 급여 기준이 없어 빠진 직원(임시 상태 안내용)
    const emps = (await loadEmployees(query)).filter((e) => (r.kind === 'aguinaldo'
      ? aguiEligible(e, r.agui_year || Number(r.pay_date.slice(0, 4)), r.pay_date) : inPeriod(e, r.period_start, r.period_end)));
    const missing = emps.filter((e) => !lines.some((l) => l.employee_id === e.id)).map((e) => ({ employee_id: e.id, name: e.name }));
    return { run: r, lines, totals: totals(lines), doc_phase: dd.phase, doc: dd.doc, missing,
      nomina: { ready, auto: setN.nomina_auto, auto_recalc: autoRecalc, old_lines: lines.filter((l) => !l.nomina).length } };
  }));
  app.post('/api/hr/payroll/runs/:id/recalc', hg, async (req, reply) => run(reply, async () => withTx(async (c) => {
    const q = c.query.bind(c);
    const r = await loadRun(q, Number(req.params.id), true);
    if (!r) stop(404, 'not_found');
    if (r.status !== 'draft') stop(409, 'confirmed');
    const res = await computeRun(q, r, uidOf(req));
    return { ok: true, skipped: res.skipped };
  })));
  app.put('/api/hr/payroll/runs/:id', hg, async (req, reply) => run(reply, async () => {
    const b = req.body || {};
    const r = await loadRun(query, Number(req.params.id));
    if (!r) stop(404, 'not_found');
    // 0392 「CONTPAQi 에서 이미 발행」 표시 — 확정 뒤에도 바꿀 수 있음(그 회차 수령증을 아직 ERP 에서 안 냈을 때)
    if ('cfdi_external' in b && !('pay_date' in b)) {
      const used = (await query(`SELECT 1 FROM cfdi_documents WHERE kind='N' AND payroll_run_id=$1 AND status IN ('pending','stamped','cancel_requested') LIMIT 1`, [r.id])).rows[0];
      if (used) stop(409, 'cfdi_issued', { note: '이미 ERP 에서 수령증을 발행한 회차입니다' });
      await query(`UPDATE hr_payroll_runs SET cfdi_external=$2, updated_at=now() WHERE id=$1`, [r.id, b.cfdi_external === true]);
      await hrLog({ userId: uidOf(req), kind: 'hr_payroll_cfdi_external', target: `hr_payroll_run:${r.id}`, detail: { cfdi_external: b.cfdi_external === true } });
      return { ok: true };
    }
    if (r.status !== 'draft') stop(409, 'confirmed');
    if (!isYmd(b.pay_date)) stop(400, 'bad_date');
    if (r.kind === 'aguinaldo') {
      await withTx(async (c) => {
        const q = c.query.bind(c);
        await q(`UPDATE hr_payroll_runs SET pay_date=$2, period_start=$2, period_end=$2, note=$3, updated_at=now() WHERE id=$1`, [r.id, b.pay_date, clean(b.note, 500)]);
        await computeRun(q, await loadRun(q, r.id, true), uidOf(req));   // 지급일 기준 일급 · UMA 다시
      });
      return { ok: true };
    }
    await query(`UPDATE hr_payroll_runs SET pay_date=$2, note=$3, updated_at=now() WHERE id=$1`, [r.id, b.pay_date, clean(b.note, 500)]);
    return { ok: true };
  }));
  // 줄 수동 입력: 연장시간(수동) · 기타지급 · ISR · IMSS · 기타공제
  app.put('/api/hr/payroll/lines/:lid', hg, async (req, reply) => run(reply, async () => withTx(async (c) => {
    const q = c.query.bind(c);
    const lid = Number(req.params.lid), b = req.body || {};
    const l = (await q(`SELECT l.*, r.status AS run_status, to_char(r.period_start,'YYYY-MM-DD') AS period_start, to_char(r.period_end,'YYYY-MM-DD') AS period_end
                          FROM hr_payroll_lines l JOIN hr_payroll_runs r ON r.id=l.run_id WHERE l.id=$1 FOR UPDATE`, [lid])).rows[0];
    if (!l) stop(404, 'not_found');
    if (l.run_status !== 'draft') stop(409, 'confirmed');
    const runK = await loadRun(q, Number(l.run_id));
    if (runK && runK.kind === 'aguinaldo') return saveAguiLine(q, l, runK, b, uidOf(req));   // 0392
    const isr = numOrNull(b.isr), imss = numOrNull(b.imss);
    if (Number.isNaN(isr) || Number.isNaN(imss) || (isr != null && isr < 0) || (imss != null && imss < 0)) stop(400, 'bad_deduction');
    const oe = n(b.other_earn), od = n(b.other_ded);
    // 기타 지급은 음수(지급 조정, 예: CONTPAQi 와 맞추는 −7.04)도 허용 — 기본급보다 크게 깎을 수는 없음
    if (od < 0 || oe < -n(l.base_pay)) stop(400, 'bad_amount');
    const cur = { ...l, other_earn: round2(oe), isr: isr == null ? null : round2(isr), imss: imss == null ? null : round2(imss), other_ded: round2(od) };
    let otManual = l.ot_manual === true, otHours = n(l.ot_hours), otPay = n(l.ot_pay);
    if ('ot_hours' in b) {
      if (b.ot_hours === null || b.ot_hours === '') { otManual = false; }
      else {
        const h = Number(b.ot_hours);
        if (!(h >= 0 && h <= 60)) stop(400, 'bad_ot');
        otManual = true; otHours = round2(h);
      }
    }
    // 연장 금액은 일자별 근태로 다시 계산(수동 시간이면 평균 시급)
    if (otManual !== (l.ot_manual === true) || otHours !== n(l.ot_hours)) {
      const settings = await loadSettings(q);
      let det = []; try { det = JSON.parse(l.detail || '[]'); } catch { det = []; }
      const days = det.map((d) => ({ date: d.d, status: d.s, in: d.i, out: d.o, late_min: n(d.l), ot_min: n(d.x), rate: n(d.r) }));
      const cw = calcWeek(days, settings, workdaysPerWeek(settings.schedule), { ot_manual: otManual, ot_hours: otManual ? otHours : null });
      otPay = cw.ot_pay; otHours = cw.ot_hours;
    }
    cur.ot_pay = otPay; cur.ot_hours = otHours;
    // 0363 자동 계산: ISR·IMSS 를 바꿔 넣으면 그 줄만 수동 고정, ded_auto=true 면 자동으로 되돌림
    const settingsN = await loadSettings(q);
    if (settingsN.nomina_auto) {
      if (b.ded_auto === true) cur.ded_manual = false;
      else cur.ded_manual = l.ded_manual === true || (isr != null && isr !== round2(l.isr)) || (imss != null && imss !== round2(l.imss));
      if (cur.ded_manual) { if (cur.isr == null) cur.isr = l.isr; if (cur.imss == null) cur.imss = l.imss; }
    }
    // 0365 그 주만 Infonavit 금액(빈 값 = 직원 정보 자동)
    const infCols = await hasInfManualCols(q);
    const pick = (k) => (b[k] === null || b[k] === '' ? null : Number(b[k]));
    for (const [bk, ck] of [['inf_seguro', 'inf_seguro_manual'], ['inf_credito', 'inf_credito_manual']]) {
      if (bk in b) {
        const v = pick(bk);
        if (v != null && !(v >= 0 && v < 100000)) stop(400, 'bad_infonavit');
        cur[ck] = v == null ? null : round2(v);
      } else cur[ck] = l[ck] == null ? null : n(l[ck]);
    }
    if (infCols) await q(`UPDATE hr_payroll_lines SET inf_seguro_manual=$2, inf_credito_manual=$3 WHERE id=$1`, [lid, cur.inf_seguro_manual, cur.inf_credito_manual]);
    const emp = await loadEmployee(q, Number(l.employee_id)) || {};
    const t = applyNomina(cur, emp, settingsN, { period_start: l.period_start, period_end: l.period_end }, settingsN.nomina_auto && emp.id ? await prevSaldo(q, emp, l.period_end, Number(l.run_id)) : 0);
    await q(`UPDATE hr_payroll_lines SET other_earn=$2, other_earn_memo=$3, isr=$4, imss=$5, other_ded=$6, other_ded_memo=$7,
               ot_manual=$8, ot_hours=$9, ot_pay=$10, gross=$11, net=$12, updated_by=$13, updated_at=now() WHERE id=$1`,
      [lid, cur.other_earn, clean(b.other_earn_memo, 200), t.isr, t.imss, cur.other_ded, clean(b.other_ded_memo, 200),
        otManual, otHours, otPay, t.gross, t.net, uidOf(req)]);
    await saveNomina(q, lid, t);
    return { ok: true, gross: t.gross, net: t.net, ot_pay: otPay, ot_hours: otHours, isr: t.isr, imss: t.imss, ded_manual: t.ded_manual };
  })));
  // 공제 일괄 입력(엑셀) — rows:[{key(RFC 또는 직원번호 또는 지문기 번호 또는 이름), isr, imss, other_ded}]
  app.post('/api/hr/payroll/runs/:id/deductions', hg, async (req, reply) => run(reply, async () => withTx(async (c) => {
    const q = c.query.bind(c);
    const r = await loadRun(q, Number(req.params.id), true);
    if (!r) stop(404, 'not_found');
    if (r.status !== 'draft') stop(409, 'confirmed');
    const rows = Array.isArray(req.body && req.body.rows) ? req.body.rows : [];
    const lines = (await q(`SELECT l.*, e.name, e.rfc, e.emp_no, e.staff_no FROM hr_payroll_lines l JOIN hr_employees e ON e.id=l.employee_id WHERE l.run_id=$1`, [r.id])).rows;
    const settingsN = await loadSettings(q);
    const empMap = new Map((await loadEmployees(q)).map((e) => [e.id, e]));
    const low = (s) => String(s || '').trim().toLowerCase();
    let applied = 0; const unknown = [];
    for (const x of rows) {
      const key = String((x && x.key) || '').trim();
      if (!key) continue;
      const L = lines.find((l) => (l.rfc && normRfc(l.rfc) === normRfc(key)) || (l.emp_no && l.emp_no === key) || (l.staff_no && l.staff_no === key) || low(l.name) === low(key));
      if (!L) { unknown.push(key); continue; }
      const isr = numOrNull(x.isr), imss = numOrNull(x.imss), od = numOrNull(x.other_ded);
      if ([isr, imss, od].some((v) => Number.isNaN(v) || (v != null && v < 0))) { unknown.push(key + ' (금액 오류)'); continue; }
      const cur = { ...L, isr: isr != null ? round2(isr) : L.isr, imss: imss != null ? round2(imss) : L.imss, other_ded: od != null ? round2(od) : n(L.other_ded) };
      cur.ded_manual = isr != null || imss != null || L.ded_manual === true;   // 엑셀 값 = 수동 고정
      cur.inf_seguro_manual = L.inf_seguro_manual == null ? null : n(L.inf_seguro_manual); cur.inf_credito_manual = L.inf_credito_manual == null ? null : n(L.inf_credito_manual);
      const empL = empMap.get(Number(L.employee_id)) || {};
      if (r.kind === 'aguinaldo') { await saveAguiLine(q, L, r, { keep_memo: true, isr: isr != null ? isr : null, other_ded: cur.other_ded }, uidOf(req)); applied++; continue; }   // 0392
      const t = applyNomina(cur, empL, settingsN, r, settingsN.nomina_auto && empL.id ? await prevSaldo(q, empL, r.period_end, r.id) : 0);
      await q(`UPDATE hr_payroll_lines SET isr=$2, imss=$3, other_ded=$4, gross=$5, net=$6, updated_by=$7, updated_at=now() WHERE id=$1`,
        [L.id, t.isr, t.imss, cur.other_ded, t.gross, t.net, uidOf(req)]);
      await saveNomina(q, L.id, t);
      applied++;
    }
    await hrLog({ userId: uidOf(req), kind: 'hr_payroll_deductions', target: `hr_payroll_run:${r.id}`, detail: { applied, unknown: unknown.length } });
    return { ok: true, applied, unknown };
  })));
  app.post('/api/hr/payroll/runs/:id/confirm', hg, async (req, reply) => run(reply, async () => withTx(async (c) => {
    const q = c.query.bind(c);
    const r = await loadRun(q, Number(req.params.id), true);
    if (!r) stop(404, 'not_found');
    if (r.status !== 'draft') stop(409, 'confirmed');
    const lines = await runLines(q, r.id);
    if (!lines.length) stop(409, 'no_lines');
    const miss = lines.filter((l) => l.isr == null || l.imss == null).map((l) => l.name);
    if (miss.length) stop(409, 'deductions_missing', { names: miss, note: `ISR·IMSS 를 입력하지 않은 직원: ${miss.join(', ')} (없으면 0 입력)` });
    const neg = lines.filter((l) => l.net < 0).map((l) => l.name);
    if (neg.length) stop(409, 'negative_net', { names: neg });
    await q(`UPDATE hr_payroll_runs SET status='confirmed', confirmed_at=now(), confirmed_by=$2, updated_at=now() WHERE id=$1`, [r.id, uidOf(req)]);
    await hrLog({ userId: uidOf(req), kind: 'hr_payroll_confirm', target: `hr_payroll_run:${r.id}`, detail: totals(lines) });
    return { ok: true };
  })));
  // 확정 풀기 — 지급승인 문서가 살아 있으면 안 됨(반려·삭제 후에만)
  app.post('/api/hr/payroll/runs/:id/reopen', hg, async (req, reply) => run(reply, async () => withTx(async (c) => {
    const q = c.query.bind(c);
    const r = await loadRun(q, Number(req.params.id), true);
    if (!r) stop(404, 'not_found');
    if (r.status !== 'confirmed') stop(409, 'not_confirmed');
    const dd = await runDoc(q, r);
    if (!['none', 'rejected', 'deleted'].includes(dd.phase)) stop(409, 'approval_active', { doc_no: dd.doc && dd.doc.doc_no, note: '지급승인 문서가 진행 중입니다. 전자결재에서 반려·삭제된 뒤에 확정을 풀 수 있습니다.' });
    await q(`UPDATE hr_payroll_runs SET status='draft', document_id=NULL, confirmed_at=NULL, confirmed_by=NULL, updated_at=now() WHERE id=$1`, [r.id]);
    await hrLog({ userId: uidOf(req), kind: 'hr_payroll_reopen', target: `hr_payroll_run:${r.id}` });
    return { ok: true };
  })));
  app.delete('/api/hr/payroll/runs/:id', hg, async (req, reply) => run(reply, async () => {
    const r = await loadRun(query, Number(req.params.id));
    if (!r) stop(404, 'not_found');
    if (r.status !== 'draft') stop(409, 'confirmed');
    await query(`UPDATE hr_payroll_runs SET deleted_at=now(), updated_at=now() WHERE id=$1`, [r.id]);
    await hrLog({ userId: uidOf(req), kind: 'hr_payroll_delete', target: `hr_payroll_run:${r.id}` });
    return { ok: true };
  }));
  // 지급승인 전자결재 문서 생성(확정된 주만) — 기안자 = 버튼을 누른 사람(Mauricio)
  app.post('/api/hr/payroll/runs/:id/approval-doc', hg, async (req, reply) => run(reply, async () => {
    const uid = uidOf(req);
    const r = await loadRun(query, Number(req.params.id));
    if (!r) stop(404, 'not_found');
    if (r.status !== 'confirmed') stop(409, 'not_confirmed', { note: '먼저 급여를 확정하세요.' });
    const dd = await runDoc(query, r);
    if (!['none', 'rejected', 'deleted'].includes(dd.phase)) stop(409, 'approval_active', { document_id: dd.doc && dd.doc.id, doc_no: dd.doc && dd.doc.doc_no });
    const lines = await runLines(query, r.id);
    const t = totals(lines);
    if (!(t.net > 0)) stop(409, 'nothing_payable');
    const cat = (await query(`SELECT id FROM approval_categories WHERE name=$1 ORDER BY active DESC, id LIMIT 1`, [PAYROLL_CATEGORY])).rows[0];
    if (!cat) stop(503, 'migration_required', { migration: '0348' });
    const created = await withTx(async (c) => {
      const q = c.query.bind(c);
      // 0397 직원별 회차 — 미래자금계획에 사람마다 예정 한 줄(고정비 예정처럼). 실수령 0 이하 직원은 빠짐 · 1명이면 일시불
      const per = await payrollPerPerson(q, r, lines);
      const sumPer = round2(per.reduce((s, x) => s + x.amount, 0));
      const pay = per.length >= 2 ? { payment_type: 'installment', schedule: per, orig_sub: sumPer } : { payment_type: 'once', orig_sub: per.length ? sumPer : t.net };
      const d = await createApprovalDraft(q, uid, {
        title: r.kind === 'aguinaldo' ? `급여 지급승인 · 아기날도 ${r.agui_year || r.pay_date.slice(0, 4)} (지급일 ${r.pay_date}) · ${t.count}명` : `급여 지급승인 · 주급 ${r.period_start} ~ ${r.period_end} · ${t.count}명`,
        vendor: r.kind === 'aguinaldo' ? '직원 아기날도 (Aguinaldo · Nómina extraordinaria)' : '직원 급여 (Nómina semanal)', category_id: Number(cat.id), body_rich: payrollBody(r, lines, t),
        pay_due: r.pay_date, pay_method: '계좌이체', iva_applied: false, currency: 'MXN', ...pay,
        auto_note: r.kind === 'aguinaldo' ? `인사 › 급여 › WEEK AGUINALDO 에서 자동 생성 · 지급일 ${r.pay_date} · ${t.count}명 · 실수령 MXN ${t.net.toFixed(2)}` : `인사 › 급여에서 자동 생성 · ${r.period_start}~${r.period_end} · ${t.count}명 · 실수령 MXN ${t.net.toFixed(2)}`,
      });
      if (per.length === 1) await q(`UPDATE approval_payments SET label=$2 WHERE document_id=$1 AND seq=1`, [d.id, per[0].label]);
      await q(`UPDATE hr_payroll_runs SET document_id=$2, updated_at=now() WHERE id=$1`, [r.id, d.id]);
      await syncApprovalDoc(q, d.id, uid);
      return d;
    });
    await hrLog({ userId: uid, kind: 'hr_payroll_approval_doc', target: `hr_payroll_run:${r.id}`, detail: { document_id: created.id, net: t.net } });
    return { ok: true, document_id: created.id, total: t.net, url: `refatrix-approval.html#doc=${created.id}` };
  }));
  // 직원별 급여 이력(인사담당)
  app.get('/api/hr/employees/:id/payroll', hg, async (req) => ({ rows: await employeePayroll(query, Number(req.params.id), false) }));

  // ── 본인(직원) ──────────────────────────────────────────────────────────
  app.get('/api/hr/me', g, async (req, reply) => run(reply, async () => {
    const emp = await employeeOfUser(query, uidOf(req));
    if (!emp) return { employee: null };
    const today = mxToday();
    const leaves = await loadLeaves(query, { employeeId: emp.id });
    const settings = await loadSettings(query);
    const from = isYmd(req.query.from) ? req.query.from : weekOf(today, settings.week_start_dow).start;
    const to = isYmd(req.query.to) && req.query.to >= from && dateRange(from, req.query.to).length <= 62 ? req.query.to : addDays(from, 6);
    const att = await attendance(query, from, to, [emp], settings);
    const cons = await loadContracts(query, emp.id);
    return {
      employee: { id: emp.id, name: emp.name, hire_date: emp.hire_date, dept: emp.dept, position: emp.position, emp_no: emp.emp_no, staff_no: emp.staff_no, has_rfc: !!emp.rfc },
      contract: cons[0] ? { type_label: cons[0].type_label, start_date: cons[0].start_date, end_date: cons[0].end_date } : null,
      vacation: vacationBalance(emp, leaves, today), leaves, outings: await loadOutings(query, { employeeId: emp.id }),
      attendance: { from, to, days: att.rows[0] ? att.rows[0].days : [], holidays: att.holidays }, settings,
    };
  }));
  app.post('/api/hr/me/unlock', g, async (req, reply) => run(reply, async () => {
    const uid = uidOf(req);
    const emp = await employeeOfUser(query, uid);
    if (!emp) stop(404, 'no_employee');
    if (!emp.rfc) stop(409, 'no_rfc', { note: '직원 정보에 RFC 가 없습니다. 인사 담당에게 문의하세요.' });
    const since = new Date(Date.now() - UNLOCK_WINDOW_MS).toISOString();
    const att = (await query(`SELECT ok FROM hr_unlock_attempts WHERE user_id=$1 AND at >= $2 ORDER BY at DESC, id DESC`, [uid, since])).rows;
    let fails = 0;
    for (const a of att) { if (a.ok) break; fails++; }
    if (fails >= UNLOCK_MAX_FAILS) stop(429, 'locked', { note: '5번 틀려 30분 동안 잠겼습니다.' });
    const ok = normRfc((req.body || {}).rfc) === normRfc(emp.rfc);
    await query(`INSERT INTO hr_unlock_attempts (user_id, ok, ip) VALUES ($1,$2,$3)`, [uid, ok, String(req.ip || '').slice(0, 64)]);
    if (!ok) { await hrLog({ userId: uid, kind: 'hr_payroll_unlock', target: `hr_employee:${emp.id}`, result: 'fail' }); stop(403, 'rfc_mismatch', { left: UNLOCK_MAX_FAILS - fails - 1 }); }
    await hrLog({ userId: uid, kind: 'hr_payroll_unlock', target: `hr_employee:${emp.id}` });
    return { ok: true, ...signUnlock(uid) };
  }));
  app.get('/api/hr/me/payroll', g, async (req, reply) => run(reply, async () => {
    const uid = uidOf(req);
    if (!verifyUnlock(req.headers['x-hr-unlock'], uid)) stop(401, 'locked', { note: 'RFC 를 다시 입력하세요.' });
    const emp = await employeeOfUser(query, uid);
    if (!emp) stop(404, 'no_employee');
    await hrLog({ userId: uid, kind: 'hr_payroll_view_self', target: `hr_employee:${emp.id}` });
    return { employee: { id: emp.id, name: emp.name }, rows: await employeePayroll(query, emp.id, true) };
  }));
}

// 직원 급여 이력 — onlyConfirmed=true 면 확정된 주만(본인 조회)
async function employeePayroll(q, eid, onlyConfirmed) {
  const rows = (await q(
    `SELECT l.*, to_char(r.period_start,'YYYY-MM-DD') AS period_start, to_char(r.period_end,'YYYY-MM-DD') AS period_end,
            to_char(r.pay_date,'YYYY-MM-DD') AS pay_date, r.status AS run_status, r.document_id AS run_doc, COALESCE(to_jsonb(r)->>'kind','weekly') AS run_kind
       FROM hr_payroll_lines l JOIN hr_payroll_runs r ON r.id=l.run_id
      WHERE l.employee_id=$1 AND r.deleted_at IS NULL ${onlyConfirmed ? `AND r.status='confirmed'` : ''}
      ORDER BY r.period_start DESC LIMIT 156`, [eid])).rows;
  const out = [];
  for (const r of rows) {
    const o = normLine(r);
    if (onlyConfirmed) { if (o.nomina) delete o.nomina.patron; delete o.employer_total; }   // 본인 화면엔 회사 부담 안 보임
    o.run_status = r.run_status;
    o.pay_phase = r.run_status === 'confirmed' ? (await runDoc(q, { document_id: r.run_doc })).phase : 'draft';
    out.push(o);
  }
  return out;
}
