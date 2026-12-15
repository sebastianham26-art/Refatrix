// =====================================================================
// server_sample_track_guard.test.mjs — 2026-12-15
//   12-15 「재무보고」(137a6dc)가 옛 server.js 로 덮어 창고 샘플 API(0383)가 빠졌던 사고의 재발 방지.
//   server.js 에 샘플 라우트 import · register · 재시도 큐 시작이 모두 있어야 하고, 실제 서버에 경로가 열려 있어야 한다.
//   (다른 작업 패키지가 server.js 를 다시 옛 사본으로 덮으면 이 시험이 실패한다)
// =====================================================================
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const src = fs.readFileSync(new URL('../src/server.js', import.meta.url), 'utf8');

test('G1. server.js — 샘플 라우트 import · register · 워커', () => {
  assert.match(src, /import sampleTrackRoutes from '\.\/routes\/sampleTrackRoutes\.js'/);
  assert.match(src, /import \{ startSampleTrackWorker \} from '\.\/sampleTrack\.js'/);
  assert.match(src, /^\s*app\.register\(sampleTrackRoutes\);/m);
  assert.match(src, /^\s*startSampleTrackWorker\(app\);/m);
});

test('G2. 실제 서버에 /api/warehouse/samples 경로가 열려 있다(404 아님)', async () => {
  process.env.JWT_SECRET = process.env.JWT_SECRET || 'guard-secret';
  process.env.NODE_ENV = 'test';
  if (!process.env.DATABASE_URL) process.env.DATABASE_URL = process.env.TEST_PG_URL || 'postgresql://localhost/none';
  const { buildApp } = await import('../src/server.js');
  const app = buildApp(); await app.ready();
  try {
    for (const [m, u] of [['GET', '/api/warehouse/samples'], ['GET', '/api/warehouse/samples/records'], ['POST', '/api/warehouse/samples/records'], ['GET', '/api/warehouse/samples/state']]) {
      const r = await app.inject({ method: m, url: u, payload: m === 'POST' ? {} : undefined });
      assert.equal(r.statusCode, 401, `${m} ${u} → ${r.statusCode} (401 = 경로 있음 · 로그인 필요)`);
    }
  } finally { await app.close(); setTimeout(() => process.exit(process.exitCode || 0), 200); }
});
