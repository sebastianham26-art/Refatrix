// =====================================================================
// sampleResultRoutes.js — 2026-12-14 · ERP 화면용 샘플 판정 결과 읽기 (0389)
//   받는 쪽(플랫폼 → ERP)은 pfCatalogRoutes.js 의 POST /api/pf-catalog/sample-results.
//   여기는 ERP 로그인 사용자가 보는 읽기 전용 API — 쓰기 없음(판정은 플랫폼에서만 바뀐다).
//   권한 = 개발요청과 같다(devrequest · quote · sales · products · marketing 중 하나). 디렉터 통과.
//
//   GET /api/sample-results                 목록 ?result=new,alt&from=YYYY-MM-DD&to=&by=&q=&limit=
//   GET /api/sample-results/badges          개발요청 배지 — {norm: {result, ctr, label, kind, id}}
//   GET /api/sample-results/product/:id     제품 상세 「샘플 판정」 — 이 CTR 로 판정된 샘플 + 샘플 신규 생성 출처
//   GET /api/sample-results/:id/history     같은 샘플의 판정 이력(지금 값 + 바뀌기 전 값들)
// =====================================================================
import { authGuard } from '../middleware/authGuard.js';
import { pageAllowed } from '../permissions.js';
import { listSampleResults, historyOf, forProduct, badgeIndex, sampleResultsReady } from '../pfSampleResults.js';

function requireDevAccess() {
  return async (req, reply) => {
    const { perm, isRegistered } = req.ctx;
    const ok = ['devrequest', 'quote', 'sales', 'products', 'marketing'].some((k) => pageAllowed(perm, k, isRegistered));
    if (!ok) return reply.code(403).send({ error: 'forbidden' });
  };
}
const MIG = { error: 'migration_required', note: '0389 마이그레이션이 필요합니다 — Railway 콘솔에서 npm run migrate.' };

export default async function sampleResultRoutes(app) {
  const G = { preHandler: [authGuard, requireDevAccess()] };
  const ready = async (reply) => { if (await sampleResultsReady()) return true; reply.code(503).send(MIG); return false; };

  app.get('/api/sample-results', G, async (req, reply) => {
    if (!(await ready(reply))) return;
    const q = req.query || {};
    return listSampleResults({ result: q.result, from: q.from, to: q.to, by: q.by, q: String(q.q || '').slice(0, 80), limit: q.limit });
  });

  app.get('/api/sample-results/badges', G, async (req, reply) => {
    if (!(await sampleResultsReady())) return { ready: false, items: {} };   // 개발요청 화면은 배지 없이 그대로
    return { ready: true, items: await badgeIndex() };
  });

  app.get('/api/sample-results/product/:id', G, async (req, reply) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) return reply.code(400).send({ error: 'bad_id' });
    if (!(await sampleResultsReady())) return { ready: false, code: null, items: [], created: null };
    const r = await forProduct(id);
    if (!r) return reply.code(404).send({ error: 'not_found' });
    return { ready: true, ...r };
  });

  app.get('/api/sample-results/:id/history', G, async (req, reply) => {
    if (!(await ready(reply))) return;
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) return reply.code(400).send({ error: 'bad_id' });
    const r = await historyOf(id);
    if (!r) return reply.code(404).send({ error: 'not_found' });
    return r;
  });
}
