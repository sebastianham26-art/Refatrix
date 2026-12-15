// 거래 「구분」(0383 · 2026-12-11 mvt) — 순수 규칙 모음. DB 접근 없음(테스트 쉬움).
//
//   회계사무소(CONTPAQi) 기장 방식(백업 분석)에 맞춘다:
//   · 계좌간 이체·환전 → Diario/Egresos 「은행 ↔ 은행」. 손익과 무관 → 카테고리 9010, 분석 제외.
//   · SAT 납부 → 세목별(IVA por pagar · ISR 원천 · ISR 예정 · 가산세). IVA·원천징수·ISR 예정은 손익 제외(결정 12-11),
//                가산세(Recargos)만 손익(7030 영업외비용).
//   · 차입·대여·자본 → 관계사·주주 계정. 손익 제외.
//   · 급여(6010)·IMSS(6011)·은행수수료(6031) 는 「일반」 거래 그대로 + 추가 정보(move_meta).

export const TRANSFER_CAT = '9010';
export const SAT_CAT = '2050';
export const RECARGOS_CAT = '7030';
// 일반 등록 화면에서 직접 고르면 안 되는 계정과목(전용 버튼으로만)
export const RESERVED_CATS = new Set([TRANSFER_CAT, SAT_CAT]);

export const SAT_TAX_TYPES = {
  total:       { label: 'SAT 세금 (합계)',                                   cat: SAT_CAT,      pl: false },   // 기본 — 세목은 회계사무소 신고서 기준
  iva:         { label: 'IVA 납부 (IVA por pagar)',                         cat: SAT_CAT,      pl: false },
  isr_ret_sal: { label: 'ISR 원천징수 — 급여',                               cat: SAT_CAT,      pl: false },
  ret_hon:     { label: 'IVA·ISR 원천징수 — Honorarios·Arrendamiento',      cat: SAT_CAT,      pl: false },
  isr_prov:    { label: 'ISR 예정납부 (Pago provisional)',                   cat: SAT_CAT,      pl: false },
  other:       { label: '기타 SAT 세금',                                     cat: SAT_CAT,      pl: false },
  recargos:    { label: '가산세·지연이자 (Recargos y actualizaciones)',      cat: RECARGOS_CAT, pl: true },
};

export const LOAN_KINDS = {
  borrow:  { label: '차입 (받음)',        dir: 'in',  cat: '2010' },
  repay:   { label: '차입 상환 (갚음)',   dir: 'out', cat: '2010' },
  lend:    { label: '대여 (빌려줌)',      dir: 'out', cat: '1310' },
  collect: { label: '대여 회수 (돌려받음)', dir: 'in',  cat: '1310' },
  capital: { label: '자본 출자',          dir: 'in',  cat: '3010' },
};

const r2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const num = (v) => (v === '' || v == null ? null : Number(v));
const YM = /^\d{4}-(0[1-9]|1[0-2])$/;

// 일반 거래의 계정과목별 추가 정보 검증·정리. → { meta } | { meta:null } | { error }
//   6010 급여: { week(1~53) }
//   6011 IMSS: { period('YYYY-MM'), imss, rcv, infonavit } — 셋 중 하나라도 있으면 합계 = 금액(±0.01)
//   6031 수수료: { period, iva } — 0 ≤ iva < 금액
export function sanitizeGeneralMeta(categoryCode, meta, amount) {
  if (!meta || typeof meta !== 'object') return { meta: null };
  const amt = Number(amount);
  if (categoryCode === '6010') {
    const w = num(meta.week);
    if (w == null) return { meta: null };
    if (!Number.isInteger(w) || w < 1 || w > 53) return { error: 'bad_week' };
    return { meta: { week: w } };
  }
  if (categoryCode === '6011') {
    const out = {};
    if (meta.period != null && meta.period !== '') { if (!YM.test(String(meta.period))) return { error: 'bad_period' }; out.period = String(meta.period); }
    const parts = ['imss', 'rcv', 'infonavit'].map((k) => [k, num(meta[k])]);
    if (parts.some(([, v]) => v != null)) {
      for (const [k, v] of parts) {
        if (v != null && !(v >= 0)) return { error: 'bad_split' };
        out[k] = v == null ? 0 : r2(v);
      }
      const s = r2(out.imss + out.rcv + out.infonavit);
      if (Math.abs(s - r2(amt)) > 0.01) return { error: 'split_mismatch', sum: s };
    }
    return { meta: Object.keys(out).length ? out : null };
  }
  if (categoryCode === '6031') {
    const out = {};
    if (meta.period != null && meta.period !== '') { if (!YM.test(String(meta.period))) return { error: 'bad_period' }; out.period = String(meta.period); }
    const iva = num(meta.iva);
    if (iva != null) {
      if (!(iva >= 0) || iva >= amt) return { error: 'bad_iva' };
      out.iva = r2(iva);
    }
    return { meta: Object.keys(out).length ? out : null };
  }
  return { meta: null };
}

// 이체·환전 두 행 계획. fromAcc/toAcc = { id, currency }.
//   같은 통화: 받은 금액 = 보낸 금액. USD↔USD 는 ERP 환율(erpRate)로 MXN 환산.
//   다른 통화: 받은 금액 필수. 두 행의 MXN 은 같은 값(은행이 실제 넣어준/뺀 MXN) — 회계사무소 기장과 동일.
//     USD 행의 환율 = 은행 적용 환율. ERP 환율과의 차이는 참고용(meta)이고 월말 재평가에서 정리된다.
export function planTransfer({ fromAcc, toAcc, amountFrom, amountTo, erpRate }) {
  if (!fromAcc || !toAcc) return { error: 'account_required' };
  if (Number(fromAcc.id) === Number(toAcc.id)) return { error: 'same_account' };
  const af = r2(amountFrom);
  if (!(af > 0)) return { error: 'bad_amount' };
  const fx = fromAcc.currency !== toAcc.currency;
  let at = fx ? r2(amountTo) : af;
  if (fx && !(at > 0)) return { error: 'amount_to_required' };
  let outRow, inRow, bankRate = null;
  if (!fx) {
    const rate = fromAcc.currency === 'USD' ? Number(erpRate) : 1;
    if (!(rate > 0)) return { error: 'no_rate' };
    const mxn = r2(af * rate);
    outRow = { account_id: fromAcc.id, direction: 'out', amount: af, currency: fromAcc.currency, fx_rate: rate, amount_mxn: mxn };
    inRow = { account_id: toAcc.id, direction: 'in', amount: at, currency: toAcc.currency, fx_rate: rate, amount_mxn: mxn };
  } else if (fromAcc.currency === 'USD') {        // USD → MXN (Venta de divisas)
    bankRate = Math.round((at / af) * 1e6) / 1e6;
    outRow = { account_id: fromAcc.id, direction: 'out', amount: af, currency: 'USD', fx_rate: bankRate, amount_mxn: at };
    inRow = { account_id: toAcc.id, direction: 'in', amount: at, currency: 'MXN', fx_rate: 1, amount_mxn: at };
  } else {                                         // MXN → USD (Compra de divisas)
    bankRate = Math.round((af / at) * 1e6) / 1e6;
    outRow = { account_id: fromAcc.id, direction: 'out', amount: af, currency: 'MXN', fx_rate: 1, amount_mxn: af };
    inRow = { account_id: toAcc.id, direction: 'in', amount: at, currency: 'USD', fx_rate: bankRate, amount_mxn: af };
  }
  const meta = { fx, from_account_id: Number(fromAcc.id), to_account_id: Number(toAcc.id) };
  if (fx) {
    meta.bank_rate = bankRate;
    if (Number(erpRate) > 0) {
      meta.erp_rate = Number(erpRate);
      const usd = fromAcc.currency === 'USD' ? af : at;
      // + = 은행이 ERP 환율보다 유리(받은 MXN 이 더 많음 / 낸 MXN 이 더 적음)
      meta.diff_mxn = fromAcc.currency === 'USD' ? r2(at - usd * Number(erpRate)) : r2(usd * Number(erpRate) - af);
    }
  }
  return { fx, outRow, inRow, meta };
}

// SAT 납부 세목 검증. lines=[{tax_type, amount}], total(선택=은행 출금액) → { rows:[{tax_type,cat,pl,amount,label}], sum } | { error }
export function planSat(lines, total) {
  if (!Array.isArray(lines) || !lines.length) return { error: 'lines_required' };
  if (lines.length > 12) return { error: 'too_many_lines' };
  const rows = [];
  for (const l of lines) {
    const t = SAT_TAX_TYPES[l && l.tax_type];
    if (!t) return { error: 'bad_tax_type' };
    const a = r2(l.amount);
    if (!(a > 0)) return { error: 'bad_amount' };
    rows.push({ tax_type: l.tax_type, cat: t.cat, pl: t.pl, amount: a, label: t.label });
  }
  const sum = r2(rows.reduce((s, r) => s + r.amount, 0));
  if (total != null && total !== '' && Math.abs(r2(total) - sum) > 0.005) return { error: 'total_mismatch', sum };
  return { rows, sum };
}

// 이체 후보 짝 찾기(같은 통화·같은 금액·다른 계좌·±1일). items: 실적·승인·일반·미묶음 거래.
//   한 거래는 한 짝에만 — 날짜 차이가 작은 것부터.
export function matchTransferCandidates(items, dismissed = new Set()) {
  const outs = items.filter((t) => t.direction === 'out');
  const ins = items.filter((t) => t.direction === 'in');
  const day = (d) => Math.round(new Date(String(d).slice(0, 10) + 'T00:00:00Z').getTime() / 86400000);
  const pairs = [];
  for (const o of outs) for (const i of ins) {
    if (Number(o.account_id) === Number(i.account_id)) continue;
    if (o.currency !== i.currency) continue;
    if (Math.abs(Number(o.amount) - Number(i.amount)) > 0.005) continue;
    const gap = Math.abs(day(o.txn_date) - day(i.txn_date));
    if (gap > 1) continue;
    if (dismissed.has(`${o.id}|${i.id}`)) continue;
    pairs.push({ o, i, gap });
  }
  pairs.sort((a, b) => a.gap - b.gap || Number(a.o.id) - Number(b.o.id));
  const used = new Set(); const out = [];
  for (const p of pairs) {
    if (used.has('o' + p.o.id) || used.has('i' + p.i.id)) continue;
    used.add('o' + p.o.id); used.add('i' + p.i.id);
    out.push(p);
  }
  return out;
}
