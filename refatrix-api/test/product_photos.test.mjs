// 2026-12-31 · PRO* 제품 사진 — 서명 · 올리기 · 목록 · 삭제(대표 승계) · 권한 · PRO 아닌 제품 거부
//   실행: DATABASE_URL=… node --import ./test/helpers/stub-auth.mjs --test test/product_photos.test.mjs
//   R2 는 같은 프로세스의 작은 S3 대역. S3_ENDPOINT 를 주면 그 서버(moto 등)로 시험한다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
import Fastify from 'fastify';
import { r2List, r2Delete, r2Copy } from '../src/r2.js';
import { isProCode, decodeImage, listPhotos, addPhoto } from '../src/productPhotos.js';

const ENV = { R2_ACCOUNT_ID: 'acct123', R2_ACCESS_KEY_ID: 'AKIDTEST', R2_SECRET_ACCESS_KEY: 'SECRETTEST/abc+123', R2_BUCKET: 'my-bucket' };
const jpg = (s) => 'data:image/jpeg;base64,' + Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.from(String(s).repeat(200))]).toString('base64');

test('목록 · 삭제 · 복사 서명 = botocore 값', async () => {
  const sig = [];
  const o = { env: ENV, now: new Date('2026-12-31T16:30:00Z'), fetchImpl: async (u, x) => { sig.push(x.headers.authorization.split('Signature=')[1]); return { ok: true, status: 200, text: async () => '' }; } };
  await r2List('products/PRO A(1)/PRO A(1)_', o);
  await r2Delete('products/PRO1/PRO1_2.webp', o);
  await r2Copy('products/PRO1/PRO1_2.webp', 'products/PRO1/PRO1_1.webp', o);
  assert.deepEqual(sig, ['f1794eaeacf1a5aba35f10744071521a3092e39970ae893cb4bc990e268f3bf3', '9400ab2971514865e49a6eb161f4d3e799b7aef85434cce736d558bfccef6d09', 'e1dbfc58af9989e8a5403803bfd336bef595b96cebad857b5506266adfaab1e7']);
});

test('PRO 코드 · 사진 검사 · 복사가 200 + <Error> 면 실패', async () => {
  for (const c of ['PRO001', 'pro-cap', ' PRO1']) assert.ok(isProCode(c), c);
  for (const c of ['CB0336', 'XPRO1', '', null]) assert.ok(!isProCode(c), String(c));
  assert.equal(decodeImage(jpg('a')).mime, 'image/jpeg');
  assert.equal(decodeImage('').status, 400);
  assert.equal(decodeImage('data:image/gif;base64,AAAA').status, 415);
  assert.equal(decodeImage(jpg('a').replace('jpeg', 'webp')).status, 415, '내용과 형식이 다름');
  assert.equal(decodeImage('data:image/jpeg;base64,' + Buffer.alloc(5 * 1024 * 1024 + 1).toString('base64')).status, 413);
  const r = await r2Copy('a', 'b', { env: ENV, fetchImpl: async () => ({ ok: true, status: 200, text: async () => '<Error><Code>InternalError</Code></Error>' }) });
  assert.equal(r.ok, false);
});

// 작은 S3 대역 — PUT(If-None-Match · copy-source) · GET ?list-type=2 · DELETE
function fakeS3() {
  const store = new Map();
  const srv = http.createServer((q, s) => {
    const u = new URL(q.url, 'http://x'); const key = decodeURIComponent(u.pathname).split('/').slice(2).join('/');
    const chunks = []; q.on('data', (c) => chunks.push(c)); q.on('end', () => {
      const put = (b, t) => { const etag = crypto.createHash('md5').update(b).digest('hex'); store.set(key, { b, t, etag }); s.setHeader('etag', `"${etag}"`); s.end('<CopyObjectResult/>'); };
      if (q.method === 'GET') {
        const p = u.searchParams.get('prefix');
        return s.end('<ListBucketResult>' + [...store].filter(([k]) => k.startsWith(p)).map(([k, v]) => `<Contents><Key>${k.replace(/&/g, '&amp;')}</Key><ETag>&quot;${v.etag}&quot;</ETag><Size>${v.b.length}</Size></Contents>`).join('') + '</ListBucketResult>');
      }
      if (q.method === 'DELETE') { store.delete(key); s.statusCode = 204; return s.end(); }
      const src = q.headers['x-amz-copy-source'];
      if (src) { const o = store.get(decodeURIComponent(src).split('/').slice(2).join('/')); return put(o.b, o.t); }
      if (q.headers['if-none-match'] === '*' && store.has(key)) { s.statusCode = 412; return s.end('<Error><Code>PreconditionFailed</Code></Error>'); }
      put(Buffer.concat(chunks), q.headers['content-type']);
    });
  });
  return new Promise((r) => srv.listen(0, '127.0.0.1', () => r({ store, url: 'http://127.0.0.1:' + srv.address().port, close: () => srv.close() })));
}

test('동시에 올려도 서로 덮어쓰지 않는다 · 12장 한도', async () => {
  const s3 = await fakeS3(); const env = { ...ENV, R2_ENDPOINT: process.env.S3_ENDPOINT || s3.url };
  const code = 'PRO&' + Date.now();
  try {
    const rs = await Promise.all([1, 2, 3, 4].map((i) => addPhoto(code, Buffer.from('foto' + i), 'image/jpeg', { env })));
    assert.deepEqual(rs.map((r) => r.n).sort(), [1, 2, 3, 4], JSON.stringify(rs));
    const l = await listPhotos(code, { env });
    assert.equal(new Set(l.photos.map((p) => p.etag)).size, 4);
    for (let i = 5; i <= 12; i++) assert.equal((await addPhoto(code, Buffer.from('f' + i), 'image/jpeg', { env })).n, i);
    assert.equal((await addPhoto(code, Buffer.from('x'), 'image/jpeg', { env })).error, 'too_many_photos');
  } finally { s3.close(); }
});

test('라우트 — 권한 · 올리기 · 목록 · 삭제', { skip: !process.env.DATABASE_URL }, async () => {
  const s3 = await fakeS3();
  for (const k of Object.keys(ENV)) delete process.env[k];
  const { query, pool } = await import('../src/db.js');
  const { default: routes } = await import('../src/routes/productPhotoRoutes.js');
  const T = String(Date.now()).slice(-6);
  const mk = async (c) => Number((await query(`INSERT INTO products (code, name) VALUES ($1,'TEST') RETURNING id`, [c])).rows[0].id);
  const pro = await mk('PRO' + T), pro2 = await mk('PRO' + T + '0'), cb = await mk('CB' + T);
  const app = Fastify(); await app.register(routes); await app.ready();
  const D = { 'x-test-user': '1:director' }, S = { 'x-test-user': '2:sales' };
  const call = async (method, url, headers, payload) => { const r = await app.inject({ method, url: '/api/products/' + url, headers, payload }); return { s: r.statusCode, d: r.json() }; };
  try {
    let r = await call('GET', pro + '/photos', D);
    assert.equal(r.s, 200); assert.equal(r.d.ready, false); assert.match(r.d.note, /R2_BUCKET/);
    assert.equal((await call('POST', pro + '/photos', D, { image: jpg('a') })).s, 503);
    Object.assign(process.env, ENV, { R2_ENDPOINT: process.env.S3_ENDPOINT || s3.url });

    // PRO 가 아닌 제품은 어떤 길로도 안 된다
    for (const [m, u] of [['GET', cb + '/photos'], ['POST', cb + '/photos'], ['DELETE', cb + '/photos/1']]) {
      r = await call(m, u, D, m === 'POST' ? { image: jpg('a') } : undefined); assert.equal(r.s, 409); assert.equal(r.d.error, 'not_pro');
    }
    assert.equal((await call('GET', '999999999/photos', D)).s, 404); assert.equal((await call('GET', 'abc/photos', D)).s, 404);
    assert.equal((await call('POST', pro + '/photos', D, {})).s, 400);

    for (const [i, h] of [[1, S], [2, D], [3, D]]) { r = await call('POST', pro + '/photos', h, { image: jpg(i) }); assert.equal(r.s, 200, JSON.stringify(r.d)); assert.equal(r.d.n, i); }
    await call('POST', pro2 + '/photos', D, { image: jpg('otro') });
    r = await call('GET', pro + '/photos', S);
    assert.deepEqual(r.d.photos.map((p) => p.n), [1, 2, 3], '이름이 비슷한 다른 제품 사진은 섞이지 않는다');
    assert.equal(r.d.can_upload, true); assert.equal(r.d.can_delete, false);
    assert.match(r.d.photos[0].url, new RegExp(`/products/PRO${T}/PRO${T}_1\\.webp\\?v=[0-9a-f]{12}$`));
    const [p1, p2, p3] = r.d.photos;

    assert.equal((await call('DELETE', `${pro}/photos/1?etag=${p1.etag}`, S)).s, 403);
    assert.equal((await call('DELETE', `${pro}/photos/1?etag=otro`, D)).s, 409);
    r = await call('DELETE', `${pro}/photos/1?etag=${p1.etag}`, D); assert.equal(r.s, 200, JSON.stringify(r.d)); assert.equal(r.d.promoted, 2);
    r = await call('GET', pro + '/photos', D);
    assert.deepEqual(r.d.photos.map((p) => [p.n, p.etag]), [[1, p2.etag], [3, p3.etag]], '2번이 대표가 된다');
    assert.equal((await call('POST', pro + '/photos', D, { image: jpg('z') })).d.n, 2, '빈 번호부터 채운다');
    assert.equal((await call('DELETE', `${pro}/photos/9?etag=x`, D)).s, 404);
    if (!process.env.S3_ENDPOINT) assert.equal(s3.store.get(`products/PRO${T}/PRO${T}_1.webp`).t, 'image/jpeg');
  } finally {
    await query(`DELETE FROM products WHERE id = ANY($1::bigint[])`, [[pro, pro2, cb]]).catch(() => {});
    await app.close(); s3.close(); await pool.end();
  }
});
