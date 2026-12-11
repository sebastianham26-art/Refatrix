// 환율 모듈: USD→MXN, USD→KRW를 외부 API에서 하루 1회 받아 캐시. 실패 시 마지막값 유지.
import { query } from './db.js';

const DEFAULT_RATE = 17.40;          // USD→MXN: 아무 데이터도 없을 때 최후 기본값
const DEFAULT_KRW = 1350.0;          // USD→KRW: 최후 기본값
const QUOTES = ['MXN', 'KRW'];       // 외부 API에서 함께 받아 캐시할 통화
const SOURCE_URL = 'https://open.er-api.com/v6/latest/USD';

function todayUTC() {
  return new Date().toISOString().slice(0, 10);
}

// 외부 API를 1회 호출해 오늘자 USD→(MXN,KRW)를 모두 캐시. 성공 시 { MXN, KRW } 반환, 실패 시 null.
async function fetchExternalRates() {
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 5000);
    const res = await fetch(SOURCE_URL, { signal: ctrl.signal });
    clearTimeout(t);
    const data = await res.json();
    if (!(data && data.result === 'success' && data.rates)) return null;
    const today = todayUTC();
    const out = {};
    for (const q of QUOTES) {
      const v = Number(data.rates[q]);
      if (v && v > 0) {
        await query(
          `INSERT INTO fx_rates (rate_date, base, quote, rate, source)
           VALUES ($1,'USD',$2,$3,'open.er-api.com')
           ON CONFLICT (rate_date, base, quote) DO UPDATE SET rate=EXCLUDED.rate, fetched_at=now()`,
          [today, q, v]);
        out[q] = v;
      }
    }
    return out;
  } catch (e) {
    return null;   // 무시하고 폴백으로
  }
}

// 오늘자 USD→<quote> 환율을 반환. { rate, asOf, stale, source }
async function getUsdRate(quote, defaultRate) {
  const today = todayUTC();
  // 1) 오늘 캐시가 있으면 그대로
  const cached = (await query(
    `SELECT rate, source FROM fx_rates WHERE base='USD' AND quote=$1 AND rate_date=$2`, [quote, today])).rows[0];
  if (cached) return { rate: Number(cached.rate), asOf: today, stale: false, source: cached.source };

  // 2) 외부 호출 시도(MXN·KRW 동시 캐시, 5초 타임아웃)
  const fetched = await fetchExternalRates();
  if (fetched && Number(fetched[quote]) > 0) {
    return { rate: Number(fetched[quote]), asOf: today, stale: false, source: 'open.er-api.com' };
  }

  // 3) 실패 시 마지막 캐시값 유지
  const last = (await query(
    `SELECT rate, rate_date, source FROM fx_rates WHERE base='USD' AND quote=$1 ORDER BY rate_date DESC LIMIT 1`, [quote])).rows[0];
  if (last) return { rate: Number(last.rate), asOf: String(last.rate_date).slice(0, 10), stale: true, source: last.source };

  // 4) 아무것도 없으면 기본값
  return { rate: defaultRate, asOf: null, stale: true, source: 'default' };
}

// 오늘자 USD→MXN 환율 (기존 호출부 호환 — 반환형 동일).
export async function getUsdMxnRate() {
  return getUsdRate('MXN', DEFAULT_RATE);
}

// 오늘자 USD→KRW 환율.
export async function getUsdKrwRate() {
  return getUsdRate('KRW', DEFAULT_KRW);
}

// 특정 날짜의 USD→MXN 환율 조회. 그날 캐시가 있으면 그 값, 없으면 그 이전 가장 최근 값, 그것도 없으면 오늘 환율.
export async function getRateForDate(dateStr) {
  if (!dateStr) return (await getUsdMxnRate()).rate;
  const exact = (await query(
    `SELECT rate FROM fx_rates WHERE base='USD' AND quote='MXN' AND rate_date=$1`, [dateStr])).rows[0];
  if (exact) return Number(exact.rate);
  const before = (await query(
    `SELECT rate FROM fx_rates WHERE base='USD' AND quote='MXN' AND rate_date<=$1 ORDER BY rate_date DESC LIMIT 1`, [dateStr])).rows[0];
  if (before) return Number(before.rate);
  return (await getUsdMxnRate()).rate;
}

// 환율 이력(요약페이지용)
export async function getFxHistory(limit = 60) {
  const rows = (await query(
    `SELECT to_char(rate_date,'YYYY-MM-DD') AS rate_date, rate, source, fetched_at FROM fx_rates WHERE base='USD' AND quote='MXN' ORDER BY rate_date DESC LIMIT $1`, [limit])).rows;
  return rows.map((r) => ({ rate_date: r.rate_date, rate: Number(r.rate), source: r.source }));
}

// 기간 환율(요약페이지: 지정 기간 추이). 오름차순(오래된→최신). quote 기본 'MXN'.
export async function getFxRange(fromStr, toStr, quote = 'MXN') {
  const cond = ["base='USD'", 'quote=$1']; const args = [quote];
  if (fromStr) { args.push(fromStr); cond.push(`rate_date>=$${args.length}`); }
  if (toStr) { args.push(toStr); cond.push(`rate_date<=$${args.length}`); }
  const rows = (await query(
    `SELECT to_char(rate_date,'YYYY-MM-DD') AS rate_date, rate, source FROM fx_rates
      WHERE ${cond.join(' AND ')} ORDER BY rate_date ASC`, args)).rows;
  return rows.map((r) => ({ rate_date: r.rate_date, rate: Number(r.rate), source: r.source }));
}

// ===== 과거 환율 백필 (2026-12-11 fx5y) =====
// fx_rates 는 ERP 사용일부터만 쌓여 있으므로, 조회 기간에 기록이 비어 있으면
// Frankfurter(ECB 기준환율, 무료·키 불필요)에서 USD→MXN·KRW 일별 시계열을 받아 채운다.
// - 이미 있는 날짜(실시간 open.er-api 값)는 덮어쓰지 않음(ON CONFLICT DO NOTHING)
// - ECB는 주말·휴일 미발표 → 영업일만 채워짐
// - 같은 구간은 6시간에 1번만 시도(실패해도 화면은 있는 데이터로 표시)
export const FX_MAX_YEARS = 5;
const HIST_HOSTS = ['https://api.frankfurter.dev/v1', 'https://api.frankfurter.app'];
const HIST_SOURCE = 'frankfurter (ECB)';
const backfillTried = new Map();   // key → timestamp(ms)

function addDays(ymd, n) {
  const d = new Date(ymd + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
// 오늘(UTC) 기준 최대 5년 전 날짜
export function fxMinDate() {
  const d = new Date(); d.setUTCFullYear(d.getUTCFullYear() - FX_MAX_YEARS);
  return d.toISOString().slice(0, 10);
}
// 영업일(월~금) 수 — 커버리지 판단용
function weekdaysBetween(from, to) {
  let n = 0; let d = new Date(from + 'T00:00:00Z'); const end = new Date(to + 'T00:00:00Z');
  if (end < d) return 0;
  const total = Math.round((end - d) / 86400000) + 1;
  const full = Math.floor(total / 7); n = full * 5;
  d.setUTCDate(d.getUTCDate() + full * 7);
  for (let i = 0; i < total % 7; i++) { const w = d.getUTCDay(); if (w !== 0 && w !== 6) n++; d.setUTCDate(d.getUTCDate() + 1); }
  return n;
}

// Frankfurter 응답 { rates: { 'YYYY-MM-DD': { MXN, KRW } } } → { MXN:[[d,r]...], KRW:[...] }
export function parseFrankfurter(data) {
  const out = {}; for (const q of QUOTES) out[q] = [];
  const rates = data && data.rates;
  if (!rates || typeof rates !== 'object') return out;
  for (const [d, obj] of Object.entries(rates)) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || !obj) continue;
    for (const q of QUOTES) { const v = Number(obj[q]); if (v > 0) out[q].push([d, v]); }
  }
  return out;
}

async function fetchHistory(from, to, fetchImpl = fetch) {
  for (const host of HIST_HOSTS) {
    try {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 12000);
      const res = await fetchImpl(`${host}/${from}..${to}?from=USD&to=${QUOTES.join(',')}`, { signal: ctrl.signal });
      clearTimeout(t);
      if (!res.ok) continue;
      const parsed = parseFrankfurter(await res.json());
      if (QUOTES.some((q) => parsed[q].length)) return parsed;
    } catch (e) { /* 다음 호스트 시도 */ }
  }
  return null;
}

// [from, to] 구간의 과거 환율이 비어 있으면 채운다. 반환: 삽입 시도 행 수(0 = 불필요/실패).
export async function ensureFxHistory(from, to, { fetchImpl = fetch, now = Date.now() } = {}) {
  const min = fxMinDate(); const today = todayUTC();
  if (!from || from < min) from = min;
  if (!to || to > today) to = today;
  if (from > to) return 0;
  // 커버리지 점검: 두 통화 각각 영업일 대비 80% 이상 + 시작일 7일 이내 기록이 있으면 충분
  const need = weekdaysBetween(from, to);
  const cov = (await query(
    `SELECT quote, COUNT(*) AS n, to_char(MIN(rate_date),'YYYY-MM-DD') AS first
       FROM fx_rates WHERE base='USD' AND quote = ANY($1::text[]) AND rate_date BETWEEN $2 AND $3
      GROUP BY quote`, [QUOTES, from, to])).rows;
  const byQ = new Map(cov.map((r) => [r.quote, { n: Number(r.n), first: r.first }]));
  const ok = QUOTES.every((q) => {
    const c = byQ.get(q); if (!c) return need === 0;
    return c.n >= need * 0.8 && c.first <= addDays(from, 7);
  });
  if (ok) return 0;
  const key = `${from}|${to}`;
  const last = backfillTried.get(key);
  if (last && now - last < 6 * 3600 * 1000) return 0;
  backfillTried.set(key, now);
  const hist = await fetchHistory(from, to, fetchImpl);
  if (!hist) return 0;
  let n = 0;
  for (const q of QUOTES) {
    const rows = hist[q]; if (!rows.length) continue;
    await query(
      `INSERT INTO fx_rates (rate_date, base, quote, rate, source)
       SELECT t.d::date, 'USD', $1, t.r, $4
         FROM unnest($2::text[], $3::numeric[]) AS t(d, r)
       ON CONFLICT (rate_date, base, quote) DO NOTHING`,
      [q, rows.map((x) => x[0]), rows.map((x) => x[1]), HIST_SOURCE]);
    n += rows.length;
  }
  return n;
}

// ===== 특정일 환율 (2026-12-11 fxcmp: 환전 비교) =====
// 그날(또는 그 이전 가장 가까운 영업일, 최대 10일 전까지)의 USD→quote 환율. 없으면 null.
// 기록이 비어 있으면 ensureFxHistory 로 과거 이력을 먼저 채운다.
export async function getUsdRatesOn(dateStr, { fetchImpl = fetch } = {}) {
  const lookFrom = addDays(dateStr, -10);
  try { await ensureFxHistory(lookFrom, dateStr, { fetchImpl }); } catch (e) { /* 있는 데이터로 */ }
  const out = {};
  for (const q of QUOTES) {
    const r = (await query(
      `SELECT to_char(rate_date,'YYYY-MM-DD') AS d, rate, source FROM fx_rates
        WHERE base='USD' AND quote=$1 AND rate_date <= $2 AND rate_date >= $3
        ORDER BY rate_date DESC LIMIT 1`, [q, dateStr, lookFrom])).rows[0];
    out[q] = r ? { rate: Number(r.rate), date: r.d, source: r.source } : null;
  }
  return out;
}
