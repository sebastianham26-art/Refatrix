// fx5y: 과거 5년 환율 백필 E2E — 실제 PostgreSQL 필요 (DATABASE_URL, 0019_fx_rates 적용된 빈 DB)
import assert from 'node:assert';
const { ensureFxHistory, getFxRange, fxMinDate, parseFrankfurter, getRateForDate } = await import('../src/fx.js');
const { query, pool } = await import('../src/db.js');
// 기존 실시간 값(ERP 사용 이후) — 덮어쓰면 안 됨
await query(`INSERT INTO fx_rates(rate_date,base,quote,rate,source) VALUES ('2026-12-01','USD','MXN',99.99,'open.er-api.com')`);
let calls=0, urls=[];
const mockFetch = async (url) => { calls++; urls.push(url);
  if (url.includes('frankfurter.dev')) return { ok:false, json: async()=>({}) }; // 1차 호스트 실패 → 2차로
  const m = url.match(/\/(\d{4}-\d{2}-\d{2})\.\.(\d{4}-\d{2}-\d{2})/); const rates={};
  for (let d=new Date(m[1]+'T00:00:00Z'); d<=new Date(m[2]+'T00:00:00Z'); d.setUTCDate(d.getUTCDate()+1)) {
    const w=d.getUTCDay(); if (w===0||w===6) continue;
    rates[d.toISOString().slice(0,10)] = { MXN: 18+Math.sin(d/1e10), KRW: 1300 };
  }
  return { ok:true, json: async()=>({ base:'USD', rates }) };
};
const from = fxMinDate(), to = new Date().toISOString().slice(0,10);
const n = await ensureFxHistory('2015-01-01', to, { fetchImpl: mockFetch });   // 5년 이전 요청 → 5년으로 잘림
assert.ok(n > 2500, 'inserted '+n);
assert.ok(urls[1].includes(from+'..'), 'clamped to 5y: '+urls[1]);
const s = await getFxRange(from, to, 'MXN');
assert.ok(s.length > 1250, 'series '+s.length); assert.ok(s[0].rate_date <= from.slice(0,8)+'31');
const keep = (await query(`SELECT rate FROM fx_rates WHERE rate_date='2026-12-01' AND quote='MXN'`)).rows[0];
assert.equal(Number(keep.rate), 99.99, 'live value preserved');
// 두 번째 호출: 커버리지 충분 → 외부 호출 없음
const c0=calls; assert.equal(await ensureFxHistory(from, to, { fetchImpl: mockFetch }), 0); assert.equal(calls, c0);
// 실패 throttle
await query(`DELETE FROM fx_rates WHERE source='frankfurter (ECB)' AND rate_date < '2023-01-01'`);
const bad = async()=>{ throw new Error('net'); };
assert.equal(await ensureFxHistory(from,'2022-12-31',{fetchImpl:bad}),0);
const c1=calls; assert.equal(await ensureFxHistory(from,'2022-12-31',{fetchImpl:mockFetch}),0); assert.equal(calls,c1,'throttled');
assert.ok(await ensureFxHistory(from,'2022-12-31',{fetchImpl:mockFetch, now:Date.now()+7*3600e3})>0,'retry after 6h');
// 과거 날짜 환율 조회가 백필 값 사용
const r = await getRateForDate('2023-06-15'); assert.ok(r>17 && r<19, 'rateForDate '+r);
assert.deepEqual(parseFrankfurter({rates:{'2024-01-02':{MXN:17,KRW:0},bad:{MXN:1}}}), {MXN:[['2024-01-02',17]],KRW:[]});
console.log('E2E OK', {n, series:s.length, first:s[0].rate_date});
await pool.end();
