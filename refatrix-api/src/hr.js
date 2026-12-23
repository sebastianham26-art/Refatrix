// Refatrix ERP · 인사모듈 순수 로직 (0348 · 2026-11-30)
//   DB 없이 단위 테스트할 수 있게 계산만 모았다. hrRoutes.js 가 DB 에서 읽어 넘긴다.
//   날짜는 전부 'YYYY-MM-DD' 문자열, 시각은 'HH:MM' / 'HH:MM:SS' 문자열(멕시코 현지 시각).

export const n = (v) => { const x = Number(v); return Number.isFinite(x) ? x : 0; };
export const round2 = (v) => Math.round((n(v) + Number.EPSILON) * 100) / 100;
export const isYmd = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s + 'T00:00:00Z'));
export const isHm = (s) => typeof s === 'string' && /^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/.test(s);

const ms = (ymd) => Date.parse(ymd + 'T00:00:00Z');
export function addDays(ymd, k) { return new Date(ms(ymd) + k * 86400000).toISOString().slice(0, 10); }
export function daysBetween(a, b) { return Math.round((ms(b) - ms(a)) / 86400000); }   // b − a
export function isoDow(ymd) { const d = new Date(ms(ymd)).getUTCDay(); return d === 0 ? 7 : d; }   // 1=월 … 7=일
export function dateRange(from, to) { const out = []; for (let d = from; d <= to; d = addDays(d, 1)) out.push(d); return out; }
export function toMin(hm) { if (!hm) return null; const [h, m] = String(hm).split(':').map(Number); return h * 60 + m; }
export function fromMin(m) { const h = Math.floor(m / 60), mm = m % 60; return String(h).padStart(2, '0') + ':' + String(mm).padStart(2, '0'); }

// RFC 정규화(대문자 · 영숫자만) — 본인 확인 비교용
export const normRfc = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9Ñ&]/g, '');
export const RFC_RE = /^[A-ZÑ&]{3,4}\d{6}[A-Z0-9]{3}$/;

// ── 주(급여 기간) ─────────────────────────────────────────────────────────
//   weekStartDow(1=월) 기준으로 ymd 가 속한 주의 첫날·마지막날
export function weekOf(ymd, weekStartDow = 1) {
  const back = (isoDow(ymd) - weekStartDow + 7) % 7;
  const start = addDays(ymd, -back);
  return { start, end: addDays(start, 6) };
}

// ── 근무시간표 ────────────────────────────────────────────────────────────
//   schedule = { "1":["08:30","17:30"], … } (ISO 요일 → [출근, 퇴근]) · 키 없는 요일 = 휴무
export function parseSchedule(raw) {
  let o = raw;
  if (typeof raw === 'string') { try { o = JSON.parse(raw); } catch { return null; } }
  if (!o || typeof o !== 'object' || Array.isArray(o)) return null;
  const out = {};
  for (const [k, v] of Object.entries(o)) {
    const d = Number(k);
    if (!Number.isInteger(d) || d < 1 || d > 7) return null;
    if (!Array.isArray(v) || v.length !== 2 || !isHm(v[0]) || !isHm(v[1])) return null;
    if (toMin(v[1]) <= toMin(v[0])) return null;
    out[String(d)] = [v[0].slice(0, 5), v[1].slice(0, 5)];
  }
  if (!Object.keys(out).length) return null;
  return out;
}
export const workdaysPerWeek = (schedule) => Object.keys(schedule || {}).length;
// 근무시간표의 출근~퇴근(점심 포함) 주 합계 — 예: 07:30~17:06 × 월~금 = 48h
export function scheduleSpanHours(schedule) {
  const m = Object.values(schedule || {}).reduce((a, v) => a + Math.max(0, toMin(v[1]) - toMin(v[0])), 0);
  return Math.round(m / 60 * 100) / 100;
}
// 시급 계산 기준 주 시간: 설정값(week_hours) > 근무시간표 출근~퇴근 합계 > 하루 시간 × 근무일
//   시급 = 일급 × 7 ÷ 주 기준 시간 (= 주급 ÷ 주 기준 시간)
export function weekHoursOf(settings) {
  const w = n(settings && settings.week_hours);
  if (w > 0) return w;
  const s = scheduleSpanHours(settings && settings.schedule);
  if (s > 0) return s;
  return (n(settings && settings.hours_per_day) || 8) * Math.max(1, workdaysPerWeek(settings && settings.schedule));
}

// ── 휴가(LFT 2023 개정 art. 76) ──────────────────────────────────────────
//   근속 1년 12일 · 2년 14 · 3년 16 · 4년 18 · 5년 20 · 6~10년 22 · 11~15년 24 · 이후 5년마다 +2
export function vacationDaysForYear(y) {
  y = Math.floor(n(y));
  if (y < 1) return 0;
  if (y <= 5) return 10 + 2 * y;
  return 20 + 2 * Math.ceil((y - 5) / 5);
}
// 입사 기념일(근속 k년이 되는 날) — 2/29 입사는 평년엔 2/28
export function anniversary(hire, k) {
  const [y, m, d] = hire.split('-').map(Number);
  const yy = y + k;
  const last = new Date(Date.UTC(yy, m, 0)).getUTCDate();
  return `${yy}-${String(m).padStart(2, '0')}-${String(Math.min(d, last)).padStart(2, '0')}`;
}
// 완성된 근속 연수(asOf 기준)
export function serviceYears(hire, asOf) {
  if (!isYmd(hire) || !isYmd(asOf) || asOf < hire) return 0;
  let k = 0;
  while (anniversary(hire, k + 1) <= asOf) k++;
  return k;
}
// 기준일(baseDate) 이후 ~ asOf 사이 기념일마다 부여된 휴가 [{date, year, days}]
export function vacationGrants(hire, asOf, baseDate = null) {
  const out = [];
  if (!isYmd(hire) || !isYmd(asOf)) return out;
  const yrs = serviceYears(hire, asOf);
  for (let k = 1; k <= yrs; k++) {
    const date = anniversary(hire, k);
    if (baseDate && date <= baseDate) continue;
    out.push({ date, year: k, days: vacationDaysForYear(k) });
  }
  return out;
}
// 잔여 = 기준일 잔여 + 기준일 이후 부여 − (승인 사용) − (결재 중 예약)
//   leaves: [{leave_type, start_date, days, phase}] · phase: approved | pending | (그 밖은 무시)
export function vacationBalance({ hire_date, vac_base_date, vac_base_days }, leaves, asOf) {
  const base = vac_base_date && isYmd(vac_base_date) ? vac_base_date : null;
  const grants = vacationGrants(hire_date, asOf, base);
  const granted = grants.reduce((s, g) => s + g.days, 0);
  const vac = (leaves || []).filter((l) => l.leave_type === 'vacaciones' && (!base || l.start_date > base));
  const used = vac.filter((l) => l.phase === 'approved').reduce((s, l) => s + n(l.days), 0);
  const pending = vac.filter((l) => l.phase === 'pending').reduce((s, l) => s + n(l.days), 0);
  const opening = base ? n(vac_base_days) : 0;
  const years = serviceYears(hire_date, asOf);
  return {
    opening, granted, used, pending,
    balance: round1(opening + granted - used),
    available: round1(opening + granted - used - pending),
    years, next_grant: isYmd(hire_date) ? { date: anniversary(hire_date, years + 1), days: vacationDaysForYear(years + 1) } : null,
    grants,
  };
}
const round1 = (v) => Math.round(n(v) * 10) / 10;

// 휴가 일수 = 기간 중 근무일(시간표 요일 · 공휴일 제외)
export function leaveWorkdays(start, end, schedule, holidays) {
  if (!isYmd(start) || !isYmd(end) || end < start) return 0;
  const hol = holidays instanceof Set ? holidays : new Set(holidays || []);
  let c = 0;
  for (const d of dateRange(start, end)) if (schedule[String(isoDow(d))] && !hol.has(d)) c++;
  return c;
}

// ── 하루 판정 ────────────────────────────────────────────────────────────
//   status: na(재직 전·후) · rest(휴무) · holiday(공휴일) · vacation · permiso_con_goce · permiso_sin_goce · incapacidad
//           · present · incomplete(타각 1번 — 출근 인정, 확인 필요) · absent
//   우선순위: na > 보정 > 승인 휴가 > 공휴일 > 휴무 > 타각 제외 > 타각
export const PAID_STATUSES = new Set(['present', 'incomplete', 'vacation', 'permiso_con_goce', 'holiday', 'rest']);
export function evaluateDay({ date, emp, schedule, settings, holidays, punches, override, leave }) {
  const out = { date, dow: isoDow(date), status: null, in: null, out: null, late_min: 0, ot_min: 0, worked_off: false, source: null };
  if (date < emp.hire_date || (emp.leave_date && date > emp.leave_date)) { out.status = 'na'; return out; }
  const sch = schedule[String(out.dow)] || null;
  const hol = holidays instanceof Set ? holidays.has(date) : false;
  const grace = n(settings && settings.late_grace_min);
  const ps = (punches || []).map((p) => String(p).slice(0, 5)).filter(isHm).sort();
  const timesFrom = (a, b) => {
    out.in = a || null; out.out = b || null;
    if (sch && a && toMin(a) > toMin(sch[0]) + grace) out.late_min = toMin(a) - toMin(sch[0]);
    if (sch && b && toMin(b) > toMin(sch[1])) out.ot_min = toMin(b) - toMin(sch[1]);
  };
  if (override) {
    out.source = 'override';
    const k = override.kind;
    if (k === 'times') {
      timesFrom(override.in_time || ps[0] || null, override.out_time || (ps.length > 1 ? ps[ps.length - 1] : null));
      out.status = out.in && out.out ? 'present' : (out.in || out.out ? 'incomplete' : 'absent');
      if (!sch) { out.worked_off = out.status !== 'absent'; out.status = hol ? 'holiday' : 'rest'; out.late_min = 0; }
      return out;
    }
    if (k === 'present') { out.status = 'present'; if (ps.length) { out.in = ps[0]; out.out = ps.length > 1 ? ps[ps.length - 1] : null; } return out; }
    out.status = k;   // absent · rest · permiso_con_goce · permiso_sin_goce · incapacidad
    return out;
  }
  if (leave) {
    if (!sch || hol) { out.status = hol ? 'holiday' : 'rest'; return out; }   // 휴가 기간 중 휴무일·공휴일은 휴가일로 세지 않음
    out.status = leave === 'vacaciones' ? 'vacation' : leave;
    out.source = 'leave';
    return out;
  }
  if (hol || !sch) {
    out.status = hol ? 'holiday' : 'rest';
    if (ps.length) { out.worked_off = true; out.in = ps[0]; out.out = ps.length > 1 ? ps[ps.length - 1] : null; }
    return out;
  }
  if (emp.attendance_exempt) { out.status = 'present'; out.source = 'exempt'; return out; }
  if (!ps.length) { out.status = 'absent'; return out; }
  out.source = 'punch';
  if (ps.length === 1) {
    // 한 번만 찍힘: 출근 시각 근처면 출근, 아니면 퇴근으로 본다(근무 시간 중간점 기준)
    const mid = (toMin(sch[0]) + toMin(sch[1])) / 2;
    if (toMin(ps[0]) <= mid) timesFrom(ps[0], null); else timesFrom(null, ps[0]);
    out.status = 'incomplete';
    return out;
  }
  timesFrom(ps[0], ps[ps.length - 1]);
  out.status = 'present';
  return out;
}

// 0362 기본 출근 처리 대상인 날인가 — 시작일~종료일(없으면 계속)·오늘까지 · 시작일 이후 입사자 제외 · 근무일·비공휴일
export function forcedPresentApplies(settings, emp, date, today, scheduled, holiday) {
  const f = settings && settings.auto_present_from;
  if (!f || !isYmd(f) || !isHm(settings.auto_present_in || '') || !isHm(settings.auto_present_out || '')) return false;
  if (date < f || (settings.auto_present_to && date > settings.auto_present_to) || date > today) return false;
  if (!emp || !emp.hire_date || emp.hire_date > f) return false;
  if (emp.leave_date && date > emp.leave_date) return false;
  return !!scheduled && !holiday;
}

// 그 날짜에 적용되는 일급 — salaries: [{effective_from, daily_rate}] (정렬 무관)
export function rateOn(salaries, date) {
  let best = null;
  for (const s of salaries || []) if (s.effective_from <= date && (!best || s.effective_from > best.effective_from)) best = s;
  return best ? n(best.daily_rate) : 0;
}
// 급여 기준 → 일급 — 월급 ÷ 30.4 (CONTPAQi · ISR 월 환산과 같은 기준, 2026-12-07 디렉터 결정)
export const MONTH_DAYS = 30.4;
//   일급은 센트 아래를 버림(CONTPAQi 와 같음): 25,000 ÷ 30.4 = 822.368 → 822.36 · 18,000 ÷ 30.4 = 592.105 → 592.10
const cut2 = (x) => Math.floor(x * 100 + 1e-6) / 100;
export function dailyFromBasis(basis, amount) {
  const a = n(amount);
  if (basis === 'weekly') return cut2(a / 7);
  if (basis === 'monthly') return cut2(a / MONTH_DAYS);
  return Math.round(a * 100) / 100;
}

// ── 주급 계산 ────────────────────────────────────────────────────────────
//   days: evaluateDay 결과 7개(+ rate 필드) · 규칙(LFT):
//     기본 = 재직일 일급 합(séptimo día 포함 7일)
//     무단 결근 = 그날 일급 + séptimo 비례분(일급 ÷ 주 근무일수)            (art. 72)
//     무급 허가·incapacidad = 그날 일급만 공제(incapacidad 는 IMSS 가 지급)
//     휴가 = 유급 + prima vacacional(일급 × 비율, 입사 1년 이후 휴가만)      (art. 80)
//     연장 = 시급(일급 × 7 ÷ 주 기준 시간) × 2, 주 9시간 초과분 × 3          (art. 67·68)
//   manual: { ot_hours(수동이면), other_earn, isr, imss, other_ded }
export function calcWeek(days, settings, wdpw, manual = {}) {
  const pct = n(settings.prima_vac_pct || 25) / 100;
  const hpd = weekHoursOf(settings) / 7;   // 시급 = 일급 ÷ hpd = 주급 ÷ 주 기준 시간
  const otMin = n(settings.ot_min_minutes) || 60;
  const W = Math.max(1, n(wdpw) || 1);
  const r = {
    days_employed: 0, workdays: 0, worked_days: 0, absent_days: 0, unpaid_days: 0, vacation_days: 0, paid_leave_days: 0,
    holiday_days: 0, late_count: 0, late_minutes: 0, incomplete_days: 0, ot_auto_hours: 0,
    base_pay: 0, absence_ded: 0, unpaid_ded: 0, ot_pay: 0, prima_vac: 0, daily_rate: 0,
    outing_minutes: 0, outing_ded: 0,   // 공제 대상 외출(전자결재 「공제 희망」 승인 · 개인 사유 공제 판단)
  };
  const otRates = [];   // 시간 단위 시급 목록(날짜 순)
  for (const d of days) {
    if (d.status === 'na') continue;
    const rate = n(d.rate);
    r.days_employed++;
    r.base_pay += rate;
    r.daily_rate = rate;   // 마지막 재직일 일급(표시용)
    const scheduled = !['rest', 'holiday', 'na'].includes(d.status) || false;
    if (scheduled) r.workdays++;
    switch (d.status) {
      case 'present': r.worked_days++; break;
      case 'incomplete': r.worked_days++; r.incomplete_days++; break;
      case 'absent': r.absent_days++; r.absence_ded += rate + rate / W; break;
      case 'permiso_sin_goce': case 'incapacidad': r.unpaid_days++; r.unpaid_ded += rate; break;
      // prima vacacional 은 입사 1년(첫 기념일) 이후 휴가에만 — 1년 미만에 앞당겨 쓴 휴가는 유급이지만 prima 없음
      case 'vacation': r.vacation_days++; if (!d.no_prima) r.prima_vac += rate * pct; break;
      case 'permiso_con_goce': r.paid_leave_days++; break;
      case 'holiday': r.holiday_days++; break;
      default: break;
    }
    if (d.late_min > 0) { r.late_count++; r.late_minutes += d.late_min; }
    const om = ['present', 'incomplete'].includes(d.status) ? Math.max(0, Math.floor(n(d.outing_ded_min))) : 0;
    if (om > 0) { r.outing_minutes += om; r.outing_ded += (rate / hpd) * (om / 60); }   // 시급 = 주급 ÷ 주 기준 시간
    if (d.ot_min >= otMin && ['present', 'incomplete'].includes(d.status)) {
      const h = Math.floor(d.ot_min / 60) || 1;
      r.ot_auto_hours += h;
      for (let i = 0; i < h; i++) otRates.push(rate / hpd);
    }
  }
  // 0362 급여 시험 운영: 근태로 인한 공제(결근·무급·외출)와 자동 연장은 급여에 넣지 않는다(횟수·분은 표시용으로 그대로)
  const trial = settings.pay_trial === true;
  if (trial) { r.absence_ded = 0; r.unpaid_ded = 0; r.outing_ded = 0; otRates.length = 0; }
  r.trial = trial;
  const useManual = manual.ot_hours != null && manual.ot_manual === true;
  const otH = useManual ? Math.max(0, n(manual.ot_hours)) : (trial ? 0 : r.ot_auto_hours);
  // 수동 시간이면 평균 시급으로 계산
  const avgHr = otRates.length ? otRates.reduce((s, x) => s + x, 0) / otRates.length : (r.daily_rate / hpd);
  let ot = 0;
  for (let i = 0; i < Math.floor(otH); i++) ot += (useManual ? avgHr : (otRates[i] ?? avgHr)) * (i < 9 ? 2 : 3);
  const frac = otH - Math.floor(otH);
  if (frac > 0) ot += avgHr * frac * (Math.floor(otH) < 9 ? 2 : 3);
  r.ot_hours = round2(otH);
  r.ot_pay = ot;
  for (const k of ['base_pay', 'absence_ded', 'unpaid_ded', 'ot_pay', 'prima_vac', 'outing_ded']) r[k] = round2(r[k]);
  r.daily_rate = Math.round(r.daily_rate * 10000) / 10000;
  const otherEarn = round2(manual.other_earn);
  r.other_earn = otherEarn;
  r.gross = round2(r.base_pay - r.absence_ded - r.unpaid_ded - r.outing_ded + r.ot_pay + r.prima_vac + otherEarn);
  const isr = manual.isr == null || manual.isr === '' ? null : round2(manual.isr);
  const imss = manual.imss == null || manual.imss === '' ? null : round2(manual.imss);
  r.isr = isr; r.imss = imss; r.other_ded = round2(manual.other_ded);
  r.net = round2(r.gross - n(isr) - n(imss) - r.other_ded);
  return r;
}

// 결재 문서 상태 → 표시 단계(급여·휴가 공용)
//   none · draft · progress · rejected · approved(집행 대기) · paid(집행완료) · deleted
export function docPhase(doc) {
  if (!doc) return 'none';
  if (doc.deleted_at) return 'deleted';
  if (doc.status === 'draft') return 'draft';
  if (doc.status === 'progress') return 'progress';
  if (doc.status === 'rejected') return 'rejected';
  if (doc.status === 'approved') return doc.exec_status === 'done' ? 'paid' : 'approved';
  return 'none';
}
// 휴가 신청의 효력: 승인 = approved · 결재 전/중 = pending · 반려·삭제·취소 = void
export function leavePhase(docPh, cancelled) {
  if (cancelled) return 'void';
  if (['approved', 'paid'].includes(docPh)) return 'approved';
  if (['draft', 'progress'].includes(docPh)) return 'pending';
  return 'void';
}

// 출퇴근 파일 한 행 → { emp_no, ts:'YYYY-MM-DD HH:MM:SS' } 정규화 (화면에서 고른 열 값)
//   날짜: YYYY-MM-DD · YYYY/MM/DD · DD/MM/YYYY · DD-MM-YYYY (멕시코 기기 기본 = 일/월/년)
export function normPunch(empNo, dateStr, timeStr) {
  const e = String(empNo ?? '').trim().replace(/\.0+$/, '');
  if (!e) return null;
  let s = String(dateStr ?? '').trim();
  let t = timeStr != null ? String(timeStr).trim() : '';
  if (!t) { const m = s.match(/^(\S+)[ T]+(\d{1,2}:\d{2}(?::\d{2})?(?:\s*[ap]\.?\s*m\.?)?)/i); if (m) { s = m[1]; t = m[2]; } }
  let y, mo, d;
  let m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/);
  if (m) { y = +m[1]; mo = +m[2]; d = +m[3]; }
  else if ((m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/))) { d = +m[1]; mo = +m[2]; y = +m[3]; }
  else return null;
  const tm = t.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([ap]\.?\s*m\.?)?$/i);
  if (!tm) return null;
  let hh = +tm[1]; const mi = +tm[2], ss = +(tm[3] || 0);
  if (tm[4]) { const pm = /^p/i.test(tm[4]); if (hh === 12) hh = pm ? 12 : 0; else if (pm) hh += 12; }
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || hh > 23 || mi > 59 || ss > 59) return null;
  const ymd = `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  if (!isYmd(ymd) || new Date(ms(ymd)).getUTCDate() !== d) return null;
  return { emp_no: e, ts: `${ymd} ${String(hh).padStart(2, '0')}:${String(mi).padStart(2, '0')}:${String(ss).padStart(2, '0')}` };
}

export const LEAVE_LABEL = { vacaciones: '휴가(Vacaciones)', permiso_con_goce: '유급 허가(Permiso con goce)', permiso_sin_goce: '무급 허가(Permiso sin goce)' };
export const CONTRACT_LABEL = { indeterminado: '기간 정함 없음', determinado: '기간제', prueba: '시용(prueba)', capacitacion: '수습(capacitación)', otro: '기타' };
export const fm = (v) => round2(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
