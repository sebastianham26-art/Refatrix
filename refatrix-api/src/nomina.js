// Refatrix ERP · 주급 nómina 자동 계산 (0363 · 2026-12-02)
//   CONTPAQi 「Lista de raya」 와 같은 결과를 일급(SD)만으로 계산한다 — DB 없이 단위 테스트할 수 있는 순수 함수.
//   검증: LISTA_DE_RAYA_SEM_47_2026 (002·005·006·007 전 항목 1센트 단위 일치, 004 는 SBC 고정값 입력 시 일치)
//
//   SBC  = SD × 통합계수(1 + (아기날도일 + 휴가일 × prima%) ÷ 365)  · 상한 25 UMA · 하한 최저임금   (LSS art. 27·28)
//   IMSS 근로자 = Invalidez y vida 0.625% + Cesantía y vejez 1.125%
//              + Enf. y Mat.(3 UMA 초과분 0.40% + 현금급여 0.25% + 연금수급자 의료 0.375%)
//   ISR  = 월 세율표(Anexo 8 RMF 2026) 를 주 단위로 환산(과세소득 × 30.4/7 → 월 ISR × 7/30.4)
//          − 고용보조금(Subsidio para el empleo, 월 소득 ≤ 한도일 때 · ISR 을 넘지 못함)
//   회사 부담 = Inv. y vida 1.75% · Cesantía y vejez(SBC 구간표) · Enf. y Mat.(20.40%×UMA + 1.10% 초과분 + 0.70% + 1.05%)
//              · SAR 2% · 주세(ISN) 3% · 산재(riesgo de trabajo, 회사 고유 %) · Infonavit 5% · Guardería 1%
//   실수령 = 총지급 − ISR − IMSS − Infonavit(주택보험·대출) − 기타 공제 − 반올림(Ajuste al neto)

import { n, round2, serviceYears, vacationDaysForYear } from './hr.js';

// ── 2026 기본값(설정 화면에서 바꿀 수 있음) ─────────────────────────────
export const NOM_DEFAULTS = Object.freeze({
  uma: 117.31,               // 2026-02-01 부터
  uma_prev: 113.14,          // 그 전(2025 UMA)
  uma_from: '2026-02-01',
  min_wage: 315.04,          // 최저임금(일) — 일반 지역
  aguinaldo_days: 15,
  riesgo_pct: 1.13065,       // 산재 보험료율(회사 고유 · IMSS 연간 신고로 바뀜)
  isn_pct: 3,                // Nuevo León 주세
  infonavit_pct: 5,
  guarderia_pct: 1,
  sar_pct: 2,
  subsidio_month: 535.64,    // 15.02% × UMA 월액
  subsidio_month_prev: 536.21,
  subsidio_limit: 11492.66,  // 월 소득 한도
  net_round: 0.2,            // 실수령 반올림 단위(0 = 안 함)
});

// 월 ISR 세율표 2026 (límite inferior, cuota fija, % sobre excedente)
export const ISR_MONTH_2026 = [
  [0.01, 0, 1.92], [844.60, 16.22, 6.40], [7168.52, 420.95, 10.88], [12598.03, 1011.68, 16.00], [14644.65, 1339.14, 17.92],
  [17533.65, 1856.84, 21.36], [35362.84, 5662.93, 23.52], [55736.69, 10454.88, 30.00], [106410.51, 25658.40, 32.00],
  [141880.67, 37009.69, 34.00], [425642.00, 133488.54, 35.00],
];
// 회사 Cesantía y vejez 2026 (SBC ÷ UMA 상한, %) — LSS 2020 개정 경과 규정
export const CEAV_PATRON_2026 = [[1.00, 3.150], [1.50, 3.676], [2.00, 4.851], [2.50, 5.556], [3.00, 6.026], [3.50, 6.361], [4.00, 6.613], [Infinity, 7.513]];
export const TABLE_YEAR = 2026;
const DAYS_MONTH = 30.4;

export function normParams(p) {
  const o = { ...NOM_DEFAULTS };
  if (p && typeof p === 'object') for (const k of Object.keys(NOM_DEFAULTS)) {
    if (k === 'uma_from') { if (typeof p[k] === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(p[k])) o[k] = p[k]; continue; }
    if (p[k] != null && p[k] !== '' && Number.isFinite(Number(p[k]))) o[k] = Number(p[k]);
  }
  return o;
}
// 기간 시작일 기준 UMA·고용보조금
export function umaOn(params, date) {
  const P = normParams(params);
  const cur = !date || date >= P.uma_from;
  return { uma: cur ? P.uma : P.uma_prev, subsidio_month: cur ? P.subsidio_month : P.subsidio_month_prev };
}

export function isrMonthly(base) {
  const x = n(base);
  if (x <= 0) return 0;
  let row = ISR_MONTH_2026[0];
  for (const r of ISR_MONTH_2026) if (x >= r[0]) row = r;
  return row[1] + (x - row[0]) * row[2] / 100;
}
// 기간(일) ISR — 월 표를 일수로 환산
export function isrPeriod(taxable, days = 7) {
  const d = Math.max(1, n(days));
  return round2(isrMonthly(n(taxable) * DAYS_MONTH / d) * d / DAYS_MONTH);
}
export function ceavPatronPct(sbc, uma) {
  const u = n(sbc) / (n(uma) || 1);
  for (const [lim, p] of CEAV_PATRON_2026) if (u <= lim + 1e-9) return p;
  return 7.513;
}
// 통합계수(근속 연수별 휴가일 반영)
export function integrationFactor(hireDate, asOf, params) {
  const P = normParams(params);
  const vac = vacationDaysForYear(serviceYears(hireDate, asOf) + 1);
  return 1 + (P.aguinaldo_days + vac * 0.25) / 365;
}
export function sbcFor(sd, hireDate, asOf, params, override = null) { return round2(sbcRaw(sd, hireDate, asOf, params, override)); }
// 계산에는 반올림 전 SBC(CONTPAQi 와 같음) · 화면에는 2자리
export function sbcRaw(sd, hireDate, asOf, params, override = null) {
  const P = normParams(params);
  const { uma } = umaOn(P, asOf);
  let s = n(override) > 0 ? n(override) : n(sd) * integrationFactor(hireDate, asOf, P);
  s = Math.min(s, 25 * uma);
  s = Math.max(s, n(P.min_wage));
  return s;
}
// CONTPAQi 「Ajuste al neto」 — 지난 주까지 덜/더 준 잔액(saldo)을 더한 뒤 단위로 반올림(정확히 절반이면 내림)
//   net = R(raw + saldo_prev) · ajuste(공제 칸) = raw − net · saldo_new = raw + saldo_prev − net
//   SEM 44~47 · 5명 20건 전부 일치(HC 「Saldo del ajuste al neto」 과 같은 잔액)
export function roundNet(raw, step, prevSaldo = 0) {
  const s = Math.round(n(step) * 100);
  const rawC = Math.round(n(raw) * 100), prevC = Math.round(n(prevSaldo) * 100);
  if (!(s > 0)) return { net: rawC / 100, ajuste: 0, saldo: 0 };
  const x = rawC + prevC;
  const q = Math.floor(x / s), rem = x - q * s;
  const netC = (rem * 2 > s ? q + 1 : q) * s;
  return { net: netC / 100, ajuste: (rawC - netC) / 100, saldo: (x - netC) / 100 };
}

// ── 한 직원 · 한 주 ──────────────────────────────────────────────────────
//   in: { sd, hire_date, period_start, period_end, sbc_override, period_days(7), cot_days(IMSS 일수),
//         sueldo, septimo, ot_pay, ot_hours, prima_vac, other_earn,
//         infonavit_seguro, infonavit_credito, other_ded, isr_manual, imss_manual, params }
export function calcNomina(inp) {
  const P = normParams(inp.params);
  const days = Math.max(1, n(inp.period_days) || 7);
  const cot = Math.max(0, Math.min(days, n(inp.cot_days)));
  const { uma, subsidio_month } = umaOn(P, inp.period_start);
  const sd = n(inp.sd);
  // 0369 영업 지원금 중 SBC 포함으로 고른 항목(일 환산)은 SBC 에 더함
  const sbcX = sbcRaw(sd, inp.hire_date, inp.period_end || inp.period_start, P, inp.sbc_override) + Math.max(0, n(inp.sbc_extra));
  const sbc = round2(sbcX);
  const factor = n(inp.sbc_override) > 0 ? null : integrationFactor(inp.hire_date, inp.period_end || inp.period_start, P);

  // 지급(percepciones)
  const sueldo = round2(inp.sueldo), septimo = round2(inp.septimo), ot = round2(inp.ot_pay), prima = round2(inp.prima_vac), otras = round2(inp.other_earn);
  // 0369 영업 지원금(주유·정비·전화) — apoyos=[{key,label,amount,taxable}]
  const apoyos = (Array.isArray(inp.apoyos) ? inp.apoyos : []).map((a) => ({ key: a.key, label: a.label, amount: round2(a.amount), taxable: a.taxable !== false })).filter((a) => a.amount > 0);
  const apoyo_total = round2(apoyos.reduce((x, a) => x + a.amount, 0));
  const apoyo_ex = round2(apoyos.filter((a) => !a.taxable).reduce((x, a) => x + a.amount, 0));
  const total_perc = round2(sueldo + septimo + ot + prima + otras + apoyo_total);
  // 비과세(exento): 연장 — 최저임금이면 전액, 아니면 50% · 둘 다 주 5 UMA 한도 / prima vacacional 15 UMA(연 한도 — 주 단위로 단순 적용)
  const otEx = Math.min(sd <= n(P.min_wage) + 0.005 ? ot : ot * 0.5, 5 * uma);
  const primaEx = Math.min(prima, 15 * uma);
  const exento = round2(otEx + primaEx + apoyo_ex);
  const gravado = round2(Math.max(0, total_perc - exento));

  // IMSS 근로자
  const base = sbcX * cot;
  const exc = Math.max(0, sbcX - 3 * uma) * cot;
  const inv = round2(base * 0.00625);
  const ces = round2(base * 0.01125);
  const enf = round2(round2(exc * 0.004) + round2(base * 0.0025) + round2(base * 0.00375));
  const imss_auto = round2(inv + ces + enf);

  // ISR · 고용보조금
  const isr_antes = isrPeriod(gravado, days);
  const monthIncome = total_perc * DAYS_MONTH / days;
  const subsidio = monthIncome <= n(P.subsidio_limit) + 0.005 ? round2(subsidio_month * days / DAYS_MONTH) : 0;
  const subs_aplicado = Math.min(subsidio, isr_antes);
  const isr_auto = round2(isr_antes - subs_aplicado);

  const isr = inp.isr_manual == null ? isr_auto : round2(inp.isr_manual);
  const imss = inp.imss_manual == null ? imss_auto : round2(inp.imss_manual);
  const inf_seg = round2(inp.infonavit_seguro), inf_cred = round2(inp.infonavit_credito), otras_ded = round2(inp.other_ded);
  const raw = total_perc - isr - imss - inf_seg - inf_cred - otras_ded;
  const { net, ajuste, saldo } = roundNet(raw, P.net_round, inp.ajuste_prev);
  const total_ded = round2(isr + imss + inf_seg + inf_cred + otras_ded + ajuste);

  // 회사 부담(obligaciones)
  const p_inv = round2(base * 0.0175);
  const p_ces = round2(base * ceavPatronPct(sbcX, uma) / 100);
  const p_enf = round2(round2(uma * 0.204 * cot) + round2(exc * 0.011) + round2(base * 0.007) + round2(base * 0.0105));
  const p_sar = round2(base * n(P.sar_pct) / 100);
  const p_isn = round2(total_perc * n(P.isn_pct) / 100);
  const p_riesgo = round2(base * n(P.riesgo_pct) / 100);
  const p_imss = round2(p_inv + p_ces + p_enf);
  const p_inf = round2(base * n(P.infonavit_pct) / 100);
  const p_gua = round2(base * n(P.guarderia_pct) / 100);
  const total_oblig = round2(p_inv + p_ces + p_enf + p_sar + p_isn + p_riesgo + p_inf + p_gua);

  return {
    sd: Math.round(sd * 10000) / 10000, sbc, factor: factor == null ? null : Math.round(factor * 1e6) / 1e6, uma, cot_days: cot, period_days: days,
    perc: { sueldo, septimo, horas_extra: ot, prima_vac: prima, otras, apoyos: apoyo_total, apoyos_det: apoyos, total: total_perc, exento, gravado,
      horas_extra_ex: round2(otEx), prima_vac_ex: round2(primaEx) },   // 0386 CFDI Nómina: 항목별 Exento
    ded: {
      imss_inv: inv, imss_ces: ces, imss_enf: enf, imss_auto, imss,
      isr_antes, subsidio_causado: subsidio, subsidio_aplicado: round2(subs_aplicado), isr_auto, isr,
      infonavit_seguro: inf_seg, infonavit_credito: inf_cred, otras: otras_ded, ajuste_neto: ajuste, ajuste_prev: round2(inp.ajuste_prev), ajuste_saldo: saldo, total: total_ded,
    },
    net,
    patron: { inv: p_inv, ces: p_ces, enf: p_enf, sar: p_sar, isn: p_isn, riesgo: p_riesgo, imss: p_imss, infonavit: p_inf, guarderia: p_gua, total: total_oblig },
  };
}

// ── 0369 영업 지원금(Apoyos) — 월 금액 × 7 ÷ 30.4 × (재직일 ÷ 7) · 대상 직원만 ─────────────
// employees 항목: { id, from: 'YYYY-MM-DD'|null(시작일), to: 'YYYY-MM-DD'|null(종료일) } — 예전 형식(숫자 id)도 받음
export function apoyoEntry(allow, empId) {
  if (!allow || !Array.isArray(allow.employees)) return null;
  for (const e of allow.employees) {
    const o = (e && typeof e === 'object') ? e : { id: e };
    if (Number(o.id) === Number(empId)) return { id: Number(o.id), from: o.from || null, to: o.to || null };
  }
  return null;
}
const ymdMs = (d) => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10));
// when: 숫자 = 예전 방식(재직 비례) · { as_of } = 그 날 기준(요약표) · { period_start, period_end, hire_date, leave_date } = 주급
export function apoyosFor(allow, empId, when = 1) {
  const none = { apoyos: [], sbc_extra: 0, total: 0, entry: null, active: false };
  const ent = apoyoEntry(allow, empId);
  if (!ent || !Array.isArray(allow.items)) return none;
  let f = 1;
  if (typeof when === 'number') f = Math.max(0, Math.min(1, n(when)));
  else if (when && when.as_of) {
    if ((ent.from && when.as_of < ent.from) || (ent.to && when.as_of > ent.to)) return { ...none, entry: ent };
  } else if (when && when.period_start && when.period_end) {
    // 기간 ∩ 재직 ∩ 지원금 기간 의 일수 ÷ 기간 일수
    const lo = [when.period_start, when.hire_date, ent.from].filter(Boolean).sort().pop();
    const hi = [when.period_end, when.leave_date, ent.to].filter(Boolean).sort()[0];
    const days = lo > hi ? 0 : Math.round((ymdMs(hi) - ymdMs(lo)) / 86400000) + 1;
    const pd = Math.round((ymdMs(when.period_end) - ymdMs(when.period_start)) / 86400000) + 1;
    f = pd > 0 ? Math.max(0, Math.min(1, days / pd)) : 0;
    if (f <= 0) return { ...none, entry: ent };
  }
  const apoyos = allow.items.filter((i) => n(i.monthly) > 0).map((i) => ({ key: i.key, label: i.label, taxable: i.taxable !== false, sbc: i.sbc === true,
    amount: round2(n(i.monthly) * 7 / DAYS_MONTH * f) }));
  // SBC 포함 항목: 일 환산(월 ÷ 30.4) 을 SBC 에 더함
  const sbc_extra = allow.items.filter((i) => i.sbc === true && n(i.monthly) > 0).reduce((x, i) => x + n(i.monthly) / DAYS_MONTH, 0);
  return { apoyos, sbc_extra, total: round2(apoyos.reduce((x, a) => x + a.amount, 0)), entry: ent, active: true };
}

// ── 실수령(Neto) → 세전(Bruto) 역산 ─────────────────────────────────────
//   기준: 7일 근무 주 1개(Sueldo 6일 + Séptimo) · ISR·IMSS 공제 후(Infonavit·반올림 제외)
//   basis 금액을 일급으로 바꾸는 규칙은 hr.dailyFromBasis 와 같음(주 ÷7 · 월 ÷30.4)
export function weekPreview(sd, { hire_date, period_start, period_end, params, sbc_override, apoyos, sbc_extra } = {}) {
  const s = round2(sd);
  return calcNomina({ sd: s, hire_date, period_start, period_end, sbc_override, apoyos, sbc_extra, cot_days: 7, period_days: 7,
    sueldo: round2(s * 6), septimo: round2(round2(s * 7) - round2(s * 6)), params: { ...normParams(params), net_round: 0 } });
}
export function grossSdFromNetWeek(netWeek, opts0 = {}) {
  const opts = { ...opts0, apoyos: null, sbc_extra: 0 };   // 실수령 역산 = 기본급만(영업 지원금 제외)
  const target = n(netWeek);
  if (!(target > 0)) return 0;
  let lo = 0, hi = Math.max(100, target / 7 * 3);
  while (weekPreview(hi, opts).net < target && hi < 1e6) hi *= 2;
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2;
    if (weekPreview(mid, opts).net < target) lo = mid; else hi = mid;
  }
  // 센트 단위: 실수령이 목표 이상이 되는 가장 작은 일급
  let sd = Math.floor(hi * 100) / 100;
  while (weekPreview(sd, opts).net < target - 0.005) sd = round2(sd + 0.01);
  return sd;
}

// ── 급여 요약표: 월·주·일·시간 × 세전·세후 + 회사 부담·법정 상여 적립·회사 총비용 ─────────────
//   주(7일) 계산 1개로 만든 비율 — 월 = 일 × 30.4(급여 기준 ÷30.4 와 같은 규칙), 시간 = 일 ÷ 하루 근무시간(설정)
//   세후 = ISR·IMSS 공제 후(고용보조금 반영) · Infonavit 는 따로(infonavit_week)
//   상여 적립 = Aguinaldo(설정 일수) + Prima vacacional(근속 휴가일 × 25%) 을 1년에 나눠 쌓아 둘 금액
export function salaryMatrix(sd, opts = {}, hoursPerDay = 8, infonavitWeek = 0) {
  const P = normParams(opts.params);
  const w = weekPreview(sd, opts);
  const asOf = opts.period_end || opts.period_start;
  const vac = vacationDaysForYear(serviceYears(opts.hire_date || asOf, asOf) + 1);
  const provYear = (P.aguinaldo_days + vac * 0.25) * round2(sd);
  const wk = {
    gross: w.perc.total, apoyos: w.perc.apoyos, isr: w.ded.isr, imss: w.ded.imss, subsidio: w.ded.subsidio_aplicado, net: w.net,
    infonavit: round2(infonavitWeek), net_after_infonavit: round2(w.net - n(infonavitWeek)),
    employer: w.patron.total, provisions: round2(provYear * 7 / 365),
  };
  wk.cost = round2(wk.gross + wk.employer + wk.provisions);
  const scale = (f) => Object.fromEntries(Object.entries(wk).map(([k, v]) => [k, round2(v * f)]));
  const hpd = n(hoursPerDay) > 0 ? n(hoursPerDay) : 8;
  return {
    sd: round2(sd), sbc: w.sbc, vac_days: vac, aguinaldo_days: P.aguinaldo_days, hours_per_day: hpd,
    month: scale(DAYS_MONTH / 7), week: wk, day: scale(1 / 7), hour: scale(1 / 7 / hpd),
    year: { ...scale(365 / 7) },
    patron: w.patron,
  };
}

// ── 급여 시뮬레이션(디렉터 전용 화면) ─────────────────────────────────────
//   근무시간을 바꾸면 시간당 단가는 그대로 두고 일급을 시간에 비례해 조정(일급 × 새 주 시간 ÷ 기준 주 시간)
//   연장: 주 9시간까지 2배, 넘는 시간 3배(LFT art. 67·68) · 인상률(%)은 일급에 먼저 적용
//   단위: 일 = 주 ÷ 7 · 월 = 주 × 30.4/7 · 연 = 주 × 365/7 · 시간 = 주 ÷ (근무 + 연장 시간)
export function simCost(sd0, opts = {}, { baseHours = 48, hours = null, otHours = 0, raisePct = 0 } = {}) {
  const P = normParams(opts.params);
  const H0 = n(baseHours) > 0 ? n(baseHours) : 48;
  const H = hours == null || hours === '' ? H0 : Math.max(0, Math.min(84, n(hours)));
  const ot = Math.max(0, Math.min(40, n(otHours)));
  const sdR = n(sd0) * (1 + n(raisePct) / 100);
  const sd = round2(sdR * H / H0);
  const rate = sdR * 7 / H0;                                       // 시간당 세전 단가
  const otPay = round2(rate * (2 * Math.min(ot, 9) + 3 * Math.max(0, ot - 9)));
  const asOf = opts.period_end || opts.period_start;
  const r = calcNomina({ sd, hire_date: opts.hire_date || asOf, period_start: opts.period_start, period_end: asOf, sbc_override: opts.sbc_override,
    cot_days: sd > 0 ? 7 : 0, period_days: 7, sueldo: round2(sd * 6), septimo: round2(round2(sd * 7) - round2(sd * 6)),
    ot_pay: otPay, ot_hours: ot, params: { ...P, net_round: 0 } });
  const vac = vacationDaysForYear(serviceYears(opts.hire_date || asOf, asOf) + 1);
  const wk = { gross: r.perc.total, ot_pay: otPay, isr: r.ded.isr, imss: r.ded.imss, net: r.net, employer: r.patron.total,
    provisions: round2((P.aguinaldo_days + vac * 0.25) * sd * 7 / 365) };
  wk.cost = round2(wk.gross + wk.employer + wk.provisions);
  const sc = (f) => Object.fromEntries(Object.entries(wk).map(([k, v]) => [k, round2(v * f)]));
  const hrs = H + ot;
  return { sd, rate: round2(rate), hours: H, ot_hours: ot, base_hours: H0, week: wk, day: sc(1 / 7), month: sc(DAYS_MONTH / 7), year: sc(365 / 7), hour: hrs > 0 ? sc(1 / hrs) : sc(0) };
}

// ── Infonavit 통지서(Aviso) → 기간 대출 공제 ─────────────────────────────
//   avisos: [{kind, effective_from, cuota_mensual}] (날짜순) · 하루 공제 = 월 × 2 ÷ bimestre 일수(1·2월 59/60, 7·8월 62, 나머지 61)
//   기간 [start, end] 중 재직일(hire 이후, leave 이전)이면서 공제가 살아 있는 날만 더함
export function bimestreDays(ymd) {
  const y = Number(ymd.slice(0, 4)), m = Number(ymd.slice(5, 7));
  const m1 = m % 2 === 1 ? m : m - 1;
  const dim = (mm) => new Date(Date.UTC(y, mm, 0)).getUTCDate();
  return dim(m1) + dim(m1 + 1);
}
export function infonavitCredit(avisos, start, end, hireDate = null, leaveDate = null) {
  const list = (avisos || []).filter((a) => a && a.effective_from).slice().sort((a, b) => a.effective_from.localeCompare(b.effective_from));
  let total = 0, days = 0, monthly = null;
  for (let t = Date.parse(start + 'T00:00:00Z'); t <= Date.parse(end + 'T00:00:00Z'); t += 864e5) {
    const d = new Date(t).toISOString().slice(0, 10);
    if (hireDate && d < hireDate) continue;
    if (leaveDate && d > leaveDate) continue;
    let cur = null;
    for (const a of list) if (a.effective_from <= d) cur = a;
    if (!cur || cur.kind === 'suspension' || !(n(cur.cuota_mensual) > 0)) continue;
    total += n(cur.cuota_mensual) * 2 / bimestreDays(d);
    days++; monthly = n(cur.cuota_mensual);
  }
  return { credito: round2(total), days, monthly };
}
