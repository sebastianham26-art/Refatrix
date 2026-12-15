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
           ON CONFLICT (rate_date, base, quote) DO UPDATE SET rate=EXCLUDED.rate, fetched_at=now()
           WHERE fx_rates.source IS NULL OR fx_rates.source NOT LIKE 'banxico%'`,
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
  // 0) MXN + Banxico 토큰 있음 → 공식 환율(SF60653) 우선 (fxbmx)
  if (quote === 'MXN' && banxicoEnabled()) {
    const b = await banxicoRateOn(today);
    if (b) return { rate: b.rate, asOf: b.date, stale: false, source: b.source, official: true };
  }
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
  if (banxicoEnabled() && /^\d{4}-\d{2}-\d{2}$/.test(String(dateStr))) {
    const b = await banxicoRateOn(String(dateStr));
    if (b) return b.rate;
  }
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
  // fxbmx: Banxico 토큰이 있으면 MXN 은 공식 환율로 먼저 채운다(시장·ECB 값은 덮어씀)
  let bmxN = 0;
  if (banxicoEnabled()) {
    const bc = (await query(
      `SELECT COUNT(*) AS n FROM fx_rates WHERE base='USD' AND quote='MXN' AND source LIKE 'banxico%' AND rate_date BETWEEN $1 AND $2`,
      [from, to])).rows[0];
    if (Number(bc.n) < weekdaysBetween(from, to) * 0.8) {
      try { const r = await syncBanxico(from, to, { fetchImpl, now }); bmxN = r.n || 0; } catch (e) { /* 아래 ECB 로 */ }
    }
  }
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
  if (ok) return bmxN;
  const key = `${from}|${to}`;
  const last = backfillTried.get(key);
  if (last && now - last < 6 * 3600 * 1000) return bmxN;
  backfillTried.set(key, now);
  const hist = await fetchHistory(from, to, fetchImpl);
  if (!hist) return bmxN;
  let n = bmxN;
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


// ===== Banxico 공식 환율 (2026-12-11 fxbmx) =====
// 회계사무소·SAT 는 Banxico 가 DOF 에 고시한 환율을 쓴다(CFF 20조). 시장 환율(open.er-api)로 환산하면
// ERP 의 MXN 금액이 회계사무소 기장 금액과 매일 어긋나므로, 토큰이 있으면 USD→MXN 은 Banxico 를 1순위로 쓴다.
//   · 시리즈 SF60653 = 「Para pagos」— 그날 달러 채무를 페소로 환산할 때 쓰는 환율(전 영업일 DOF 고시 FIX).
//   · 토큰: 관리 › 외부 서비스 키 의 BANXICO_TOKEN (없으면 기존 시장 환율로 그대로 동작).
//   · KRW 는 Banxico 대상이 아님 — 기존 출처 유지.
//   · 이미 등록된 거래의 fx_rate·amount_mxn 은 바꾸지 않는다(환율표만 바뀜).
export const BANXICO_SERIES = 'SF60653';
export const BANXICO_SOURCE = 'banxico SF60653 (DOF)';
const BANXICO_URL = 'https://www.banxico.org.mx/SieAPIRest/service/v1/series';
const BMX_MAX_DAYS = 366;                 // 한 번에 요청할 최대 구간(초과 시 나눠서)
const bmxTried = new Map();               // 구간 key → 마지막 시도 시각(ms) — 실패·반복 호출 억제

function banxicoToken() { return String(process.env.BANXICO_TOKEN || '').trim(); }
export function banxicoEnabled() { return banxicoToken().length > 0; }
export function isBanxicoSource(src) { return /^banxico/i.test(String(src || '')); }

// 응답 { bmx:{ series:[{ idSerie, datos:[{ fecha:'dd/mm/aaaa', dato:'17.2888' }] }] } } → [['YYYY-MM-DD', 17.2888], ...]
// 'N/E'(미발표)·빈 값은 건너뛴다.
export function parseBanxico(data) {
  const out = [];
  const series = data && data.bmx && data.bmx.series;
  if (!Array.isArray(series)) return out;
  for (const s of series) {
    if (!s || !Array.isArray(s.datos)) continue;
    for (const d of s.datos) {
      const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(String((d && d.fecha) || '').trim());
      const v = Number(String((d && d.dato) || '').replace(/,/g, '').trim());
      if (!m || !(v > 0)) continue;
      out.push([`${m[3]}-${m[2]}-${m[1]}`, v]);
    }
  }
  return out;
}

async function fetchBanxico(from, to, fetchImpl = fetch) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 10000);
  try {
    const res = await fetchImpl(`${BANXICO_URL}/${BANXICO_SERIES}/datos/${from}/${to}`, {
      headers: { 'Bmx-Token': banxicoToken(), Accept: 'application/json' }, signal: ctrl.signal,
    });
    if (!res.ok) return { error: 'http_' + res.status };
    return { rows: parseBanxico(await res.json()) };
  } catch (e) {
    const aborted = e && (e.name === 'AbortError' || /abort/i.test(String(e.message || '')));
    return { error: aborted ? 'timeout' : 'network' };
  } finally { clearTimeout(t); }
}

// [from, to] 구간의 Banxico 환율을 받아 fx_rates(USD→MXN)에 저장(기존 시장·ECB 값은 덮어씀).
// 반환 { ok, n, reason? } — n = 저장한 날짜 수. 같은 구간은 30분에 1번만(force 로 무시).
export async function syncBanxico(from, to, { fetchImpl = fetch, now = Date.now(), force = false } = {}) {
  if (!banxicoEnabled()) return { ok: false, n: 0, reason: 'no_token' };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(from)) || !/^\d{4}-\d{2}-\d{2}$/.test(String(to))) return { ok: false, n: 0, reason: 'bad_date' };
  if (from > to) return { ok: true, n: 0 };
  const key = `${from}|${to}`;
  const last = bmxTried.get(key);
  if (!force && last && now - last < 30 * 60 * 1000) return { ok: true, n: 0, reason: 'throttled' };
  bmxTried.set(key, now);
  let n = 0;
  for (let a = from; a <= to; a = addDays(a, BMX_MAX_DAYS)) {
    const b = addDays(a, BMX_MAX_DAYS - 1) < to ? addDays(a, BMX_MAX_DAYS - 1) : to;
    const r = await fetchBanxico(a, b, fetchImpl);
    if (r.error) return { ok: false, n, reason: r.error };
    if (!r.rows.length) continue;
    await query(
      `INSERT INTO fx_rates (rate_date, base, quote, rate, source)
       SELECT t.d::date, 'USD', 'MXN', t.r, $3
         FROM unnest($1::text[], $2::numeric[]) AS t(d, r)
       ON CONFLICT (rate_date, base, quote) DO UPDATE SET rate=EXCLUDED.rate, source=EXCLUDED.source, fetched_at=now()`,
      [r.rows.map((x) => x[0]), r.rows.map((x) => x[1]), BANXICO_SOURCE]);
    n += r.rows.length;
  }
  return { ok: true, n };
}

// 그날(없으면 직전, 최대 7일 전까지)의 Banxico 환율. 아직 없으면 그 구간을 한 번 받아 본다. 없으면 null.
export async function banxicoRateOn(dateStr, { fetchImpl = fetch, now = Date.now() } = {}) {
  if (!banxicoEnabled()) return null;
  const lookFrom = addDays(dateStr, -7);
  const pick = async () => (await query(
    `SELECT to_char(rate_date,'YYYY-MM-DD') AS d, rate, source FROM fx_rates
      WHERE base='USD' AND quote='MXN' AND source LIKE 'banxico%' AND rate_date <= $1 AND rate_date >= $2
      ORDER BY rate_date DESC LIMIT 1`, [dateStr, lookFrom])).rows[0];
  let r = await pick();
  if (!r || r.d !== dateStr) {
    try { await syncBanxico(lookFrom, dateStr, { fetchImpl, now }); } catch (e) { /* 있는 값으로 */ }
    r = await pick();
  }
  return r ? { rate: Number(r.rate), date: r.d, source: r.source } : null;
}

// ===== 거래일 환율 + 출처 (2026-12-11 mvt — 거래 등록 화면 MXN 자동 표시) =====
// getRateForDate 와 같은 값을 출처·기준일과 함께 돌려준다. { rate, date, source, official }
export async function getUsdMxnRateOn(dateStr) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(dateStr || ''))) {
    const t = await getUsdMxnRate();
    return { rate: t.rate, date: t.asOf, source: t.source, official: !!t.official };
  }
  if (banxicoEnabled()) {
    const b = await banxicoRateOn(dateStr);
    if (b) return { rate: b.rate, date: b.date, source: b.source, official: true };
  }
  const r = (await query(
    `SELECT to_char(rate_date,'YYYY-MM-DD') AS d, rate, source FROM fx_rates
      WHERE base='USD' AND quote='MXN' AND rate_date <= $1 ORDER BY rate_date DESC LIMIT 1`, [dateStr])).rows[0];
  if (r) return { rate: Number(r.rate), date: r.d, source: r.source, official: isBanxicoSource(r.source) };
  const t = await getUsdMxnRate();
  return { rate: t.rate, date: t.asOf, source: t.source, official: !!t.official };
}
