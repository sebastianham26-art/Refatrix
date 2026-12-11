// fxcmp: 특정일 환율 조회(휴일→직전 영업일) E2E — 실제 PostgreSQL 필요 (DATABASE_URL, 0019 적용된 빈 DB)
import assert from 'node:assert';
const { getUsdRatesOn } = await import('../src/fx.js');
const { pool } = await import('../src/db.js');
let calls=0;
const mock=async(url)=>{calls++;const m=url.match(/\/(\d{4}-\d{2}-\d{2})\.\.(\d{4}-\d{2}-\d{2})/);const rates={};
 for(let d=new Date(m[1]+'T00:00:00Z');d<=new Date(m[2]+'T00:00:00Z');d.setUTCDate(d.getUTCDate()+1)){const w=d.getUTCDay();if(w===0||w===6)continue;rates[d.toISOString().slice(0,10)]={MXN:20,KRW:1250};}
 return {ok:true,json:async()=>({rates})};};
const r=await getUsdRatesOn('2025-12-13',{fetchImpl:mock});   // 토요일 → 금요일 값
assert.equal(r.MXN.date,'2025-12-12');assert.equal(r.KRW.rate,1250);assert.equal(r.MXN.source,'frankfurter (ECB)');
const c=calls; const r2=await getUsdRatesOn('2025-12-12',{fetchImpl:mock}); assert.equal(calls,c,'no refetch'); assert.equal(r2.MXN.date,'2025-12-12');
const r3=await getUsdRatesOn('2023-03-01',{fetchImpl:async()=>{throw new Error('x')}}); assert.equal(r3.MXN,null);
console.log('CMP E2E OK');await pool.end();
