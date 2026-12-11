// fxbmx 화면 — 재무 › 환율: 출처 표시 · Banxico 다시 받기 상자(디렉터 전용) · POST 호출. jsdom + fetch 스텁(서버 불필요)
//   실행: node test/fx_banxico_front.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { JSDOM } from 'jsdom';

const HERE = dirname(fileURLToPath(import.meta.url));
const FIN = readFileSync(join(HERE, '..', '..', 'refatrix-finance.html'), 'utf8');
assert.match(FIN, /<title>[^<]*fin-1211fxbmx<\/title>/);
const blk = FIN.slice(FIN.indexOf('fxbmx: 환율 출처 표시'), FIN.indexOf('function renderFxToday'));
assert.doesNotMatch(blk, /\son(click|change|input)=/i, 'no inline handlers');

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const token = 'h.' + b64({ sub: 1, exp: Math.floor(Date.now() / 1000) + 3600 }) + '.s';

async function boot(role, fxResp) {
  const posts = [];
  const dom = new JSDOM(FIN.replace(/<script src="refatrix-nav\.js[^"]*"><\/script>/, ''), {
    url: 'http://erp.test/refatrix-finance.html', runScripts: 'dangerously', pretendToBeVisual: true,
    beforeParse(w) {
      w.sessionStorage.setItem('refatrix_session', JSON.stringify({ token, api: '', user: { name: 'T', role } }));
      w.fetch = async (url, opts = {}) => {
        const u = String(url);
        let body = {};
        if (u.endsWith('/api/fx/usd-mxn')) body = fxResp;
        else if (u.endsWith('/api/fx/krw')) body = { rate: 1400, asOf: '2026-12-11', stale: false };
        else if (u.endsWith('/api/fx/banxico/sync')) { posts.push(JSON.parse(opts.body)); body = { ok: true, from: '2026-01-01', to: '2026-12-11', n: 240 }; }
        else if (/\/api\/(categories|accounts|transactions)/.test(u)) body = { items: [] };
        return { ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) };
      };
      w.scrollTo = () => {};
    },
  });
  const w = dom.window, $ = (id) => w.document.getElementById(id);
  // 포털 세션이 있으면 로그인 버튼 → 자동 로그인
  await new Promise((r) => setTimeout(r, 50));
  if ($('loginCard') && !$('loginCard').classList.contains('hidden')) { $('lid').value = 'x'; $('pin').value = '1'; $('go').click(); }
  const t0 = Date.now(); while (Date.now() - t0 < 4000 && $('fxTodayMeta').textContent === '') await new Promise((r) => setTimeout(r, 25));
  $('tabFx').click();
  await new Promise((r) => setTimeout(r, 50));
  return { w, $, posts, dom };
}

// 1) 디렉터 · Banxico 활성 → 공식 표시 + 상자 보임 + POST
{
  const { $, posts, dom } = await boot('director', { rate: 17.9640, asOf: '2026-12-11', stale: false, source: 'banxico SF60653 (DOF)', official: true, banxico_enabled: true });
  assert.match($('fxTodayMeta').textContent, /Banxico 공식\(DOF\)/, $('fxTodayMeta').textContent);
  assert.equal($('bmxBox').classList.contains('hidden'), false, 'box visible for director');
  assert.equal($('bmxGo').disabled, false);
  $('bmxFrom').value = '2026-01-01'; $('bmxTo').value = '2026-12-11';
  $('bmxGo').click();
  const t0 = Date.now(); while (Date.now() - t0 < 3000 && !$('bmxMsg').textContent) await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(posts, [{ from: '2026-01-01', to: '2026-12-11' }]);
  assert.match($('bmxMsg').textContent, /240일치/);
  dom.window.close();
}
// 2) 디렉터 · 토큰 없음 → 시장 환율 + 미설정 안내 · 버튼 비활성
{
  const { $, dom } = await boot('director', { rate: 18.01, asOf: '2026-12-11', stale: false, source: 'open.er-api.com', banxico_enabled: false });
  assert.match($('fxTodayMeta').textContent, /시장 환율\(open\.er-api\.com\) — Banxico 토큰 미설정/);
  assert.equal($('bmxGo').disabled, true);
  assert.match($('bmxNote').textContent, /외부 서비스 키/);
  dom.window.close();
}
// 3) 재무담당(비디렉터) → 상자 숨김, 출처는 보임
{
  const { $, dom } = await boot('treasury', { rate: 17.9640, asOf: '2026-12-11', stale: false, source: 'banxico SF60653 (DOF)', banxico_enabled: true });
  assert.equal($('bmxBox').classList.contains('hidden'), true, 'hidden for non-director');
  assert.match($('fxTodayMeta').textContent, /Banxico 공식/);
  dom.window.close();
}
console.log('FX BANXICO FRONT OK');
process.exit(0);
