// fxbmx: Banxico 공식 환율(SF60653) E2E — 실제 PostgreSQL 필요 (DATABASE_URL, 0019_fx_rates 적용된 빈 DB)
//   ① 파서 ② 토큰 없으면 기존 동작 ③ 동기화: 시장·ECB 값 덮어쓰기 ④ open.er-api 가 Banxico 값을 덮지 않음
//   ⑤ getRateForDate·getUsdMxnRate 가 Banxico 우선 ⑥ 주말 → 직전 값 ⑦ 1년 초과 구간 분할 ⑧ 실패·throttle
import assert from 'node:assert';
delete process.env.BANXICO_TOKEN;
const fx = await import('../src/fx.js');
const { query, pool } = await import('../src/db.js');
const ymd = (d) => d.toISOString().slice(0, 10);
const dmy = (s) => `${s.slice(8, 10)}/${s.slice(5, 7)}/${s.slice(0, 4)}`;
const today = ymd(new Date());
const addDays = (s, n) => { const d = new Date(s + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return ymd(d); };

// ① 파서
assert.deepEqual(fx.parseBanxico({ bmx: { series: [{ idSerie: 'SF60653', datos: [
  { fecha: '10/12/2026', dato: '17.9640' }, { fecha: '11/12/2026', dato: 'N/E' }, { fecha: 'x', dato: '1' }, { fecha: '12/12/2026', dato: '1,018.5' }] }] } }),
  [['2026-12-10', 17.964], ['2026-12-12', 1018.5]]);
assert.deepEqual(fx.parseBanxico(null), []);

// ② 토큰 없음 → 기존 동작
assert.equal(fx.banxicoEnabled(), false);
assert.equal((await fx.syncBanxico('2026-01-01', '2026-01-31')).reason, 'no_token');
assert.equal(await fx.banxicoRateOn(today), null);

// 기존 값: 시장(open.er-api) · ECB
await query(`INSERT INTO fx_rates(rate_date,base,quote,rate,source) VALUES
  ($1,'USD','MXN',99.99,'open.er-api.com'), ('2026-03-02','USD','MXN',88.88,'frankfurter (ECB)'), ('2026-03-02','USD','KRW',1400,'frankfurter (ECB)')`, [addDays(today, -1)]);

// mock Banxico: 평일만 값, 주말은 없음. 요청 URL·헤더 기록
let calls = [], fail = false;
const mock = async (url, opts) => {
  calls.push({ url, tok: opts.headers['Bmx-Token'] });
  if (fail) return { ok: false, status: 401, json: async () => ({}) };
  const m = url.match(/\/series\/SF60653\/datos\/(\d{4}-\d{2}-\d{2})\/(\d{4}-\d{2}-\d{2})$/);
  assert.ok(m, 'url ' + url);
  const datos = [];
  for (let d = m[1]; d <= m[2]; d = addDays(d, 1)) {
    const w = new Date(d + 'T00:00:00Z').getUTCDay();
    datos.push({ fecha: dmy(d), dato: (w === 0 || w === 6) ? 'N/E' : (17 + (Number(d.slice(8, 10)) / 100)).toFixed(4) });
  }
  return { ok: true, json: async () => ({ bmx: { series: [{ idSerie: 'SF60653', datos }] } }) };
};

process.env.BANXICO_TOKEN = 'tok-123456789';
assert.equal(fx.banxicoEnabled(), true);

// ③ 구간 동기화 → ECB 88.88 덮어씀, KRW 는 그대로
let r = await fx.syncBanxico('2026-03-01', '2026-03-31', { fetchImpl: mock, force: true });
assert.ok(r.ok && r.n === 22, JSON.stringify(r));        // 2026-03 평일 22일
assert.equal(calls[0].tok, 'tok-123456789', 'token in header');
assert.ok(!calls[0].url.includes('tok-'), 'token not in URL');
let row = (await query(`SELECT rate, source FROM fx_rates WHERE rate_date='2026-03-02' AND quote='MXN'`)).rows[0];
assert.equal(Number(row.rate), 17.02); assert.equal(row.source, fx.BANXICO_SOURCE);
row = (await query(`SELECT rate FROM fx_rates WHERE rate_date='2026-03-02' AND quote='KRW'`)).rows[0];
assert.equal(Number(row.rate), 1400, 'KRW untouched');

// ⑥ 주말(2026-03-07 토) → 직전 금요일 03-06 값
const sat = await fx.banxicoRateOn('2026-03-07', { fetchImpl: mock });
assert.deepEqual([sat.date, sat.rate], ['2026-03-06', 17.06]);
assert.equal(await fx.getRateForDate('2026-03-07'), 17.06);

// ⑦ 1년 초과 구간 → 366일 단위로 나눠 요청
calls = [];
r = await fx.syncBanxico('2024-01-01', '2025-12-31', { fetchImpl: mock, force: true });
assert.ok(r.ok && calls.length === 2, 'chunks ' + calls.length);
assert.ok(calls[0].url.endsWith('/2024-01-01/2024-12-31') && calls[1].url.endsWith('/2025-01-01/2025-12-31'), calls.map((c) => c.url).join(' '));

// ⑧ throttle: 같은 구간 30분 내 재호출 없음 / force 는 무시
calls = [];
assert.equal((await fx.syncBanxico('2024-01-01', '2025-12-31', { fetchImpl: mock })).reason, 'throttled');
assert.equal(calls.length, 0);
// 실패 → ok:false + reason, 기존 값 유지
fail = true;
r = await fx.syncBanxico('2026-04-01', '2026-04-10', { fetchImpl: mock, force: true });
assert.deepEqual([r.ok, r.reason], [false, 'http_401']);
fail = false;

// ⑤ 오늘 환율: 시장값(어제 99.99)이 있어도 Banxico 우선. getUsdMxnRate 는 기본 fetch 를 쓰므로 미리 동기화.
await fx.syncBanxico(addDays(today, -10), today, { fetchImpl: mock, force: true });
const t = await fx.getUsdMxnRate();
assert.equal(t.official, true); assert.equal(t.source, fx.BANXICO_SOURCE);
assert.ok(t.rate > 17 && t.rate < 18, 'rate ' + t.rate);
row = (await query(`SELECT source FROM fx_rates WHERE rate_date=$1 AND quote='MXN'`, [addDays(today, -1)])).rows[0];
const yW = new Date(addDays(today, -1) + 'T00:00:00Z').getUTCDay();
if (yW !== 0 && yW !== 6) assert.equal(row.source, fx.BANXICO_SOURCE, 'market value replaced on weekday');

// ④ 시장 환율 upsert 가 Banxico 행을 덮지 않음 (fetchExternalRates 와 같은 SQL)
await query(`INSERT INTO fx_rates (rate_date, base, quote, rate, source) VALUES ('2026-03-02','USD','MXN',55,'open.er-api.com')
  ON CONFLICT (rate_date, base, quote) DO UPDATE SET rate=EXCLUDED.rate, fetched_at=now()
  WHERE fx_rates.source IS NULL OR fx_rates.source NOT LIKE 'banxico%'`);
row = (await query(`SELECT rate FROM fx_rates WHERE rate_date='2026-03-02' AND quote='MXN'`)).rows[0];
assert.equal(Number(row.rate), 17.02, 'banxico kept');

// ensureFxHistory: 토큰 있으면 MXN 을 Banxico 로 채움(ECB 는 KRW 용으로 계속)
await query(`DELETE FROM fx_rates WHERE rate_date BETWEEN '2025-06-01' AND '2025-06-30'`);
let ecbCalls = 0;
const mixed = async (url, opts) => {
  if (url.includes('banxico')) return mock(url, opts);
  ecbCalls++;
  return { ok: true, json: async () => ({ rates: { '2025-06-02': { MXN: 99, KRW: 1350 } } }) };
};
const n = await fx.ensureFxHistory('2025-06-01', '2025-06-30', { fetchImpl: mixed });
assert.ok(n >= 21, 'n ' + n);
row = (await query(`SELECT rate, source FROM fx_rates WHERE rate_date='2025-06-02' AND quote='MXN'`)).rows[0];
assert.equal(row.source, fx.BANXICO_SOURCE, 'ECB MXN did not overwrite banxico'); assert.equal(Number(row.rate), 17.02);
row = (await query(`SELECT rate FROM fx_rates WHERE rate_date='2025-06-02' AND quote='KRW'`)).rows[0];
assert.equal(Number(row.rate), 1350, 'KRW from ECB');

console.log('BANXICO E2E OK');
await pool.end();
