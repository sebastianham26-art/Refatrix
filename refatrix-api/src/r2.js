// =====================================================================
// 2026-10-23 · Cloudflare R2 쓰기(S3 호환 PUT · AWS Signature V4) — SDK 없이 node:crypto 만
//   환경변수(Railway): R2_ACCOUNT_ID · R2_ACCESS_KEY_ID · R2_SECRET_ACCESS_KEY · R2_BUCKET · R2_PUBLIC_BASE
//   지금 쓰는 곳: VIO 프로모션 키트 사진 products/K0001/K0001_1.webp (키트 코드 폴더만 — 기존 제품 사진은 안 건드림)
//   2026-12-31 · PRO* 제품 사진(productPhotos.js) — 목록 · 삭제 · 복사(r2List · r2Delete · r2Copy) 추가. r2Put 은 ifNoneMatch 옵션만 늘었다.
// =====================================================================
import crypto from 'node:crypto';

const sha256 = (b) => crypto.createHash('sha256').update(b).digest('hex');
const hmac = (k, s) => crypto.createHmac('sha256', k).update(s).digest();
// S3 경로 인코딩: / 는 그대로, 나머지 RFC 3986
const encPath = (p) => String(p).split('/').map((x) => encodeURIComponent(x).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase())).join('/');

export function r2Config(env = process.env) {
  const c = {
    account: String(env.R2_ACCOUNT_ID || '').trim(), key: String(env.R2_ACCESS_KEY_ID || '').trim(),
    secret: String(env.R2_SECRET_ACCESS_KEY || '').trim(), bucket: String(env.R2_BUCKET || '').trim(),
    publicBase: String(env.R2_PUBLIC_BASE || 'https://pub-d34920cb200c42ce91c5cbda135f16d6.r2.dev').trim().replace(/\/+$/, ''),
    endpoint: String(env.R2_ENDPOINT || '').trim().replace(/\/+$/, ''),   // 시험용(없으면 계정 주소)
  };
  c.ready = !!(c.account && c.key && c.secret && c.bucket);
  c.missing = ['R2_ACCOUNT_ID', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY', 'R2_BUCKET'].filter((k, i) => ![c.account, c.key, c.secret, c.bucket][i]);
  return c;
}

/**
 * AWS SigV4 서명 — { method, host, path, query?, headers{소문자 키}, payloadHash, amzDate(YYYYMMDDTHHMMSSZ), region, service, key, secret }
 * → { authorization, signature, canonicalRequest, stringToSign }
 */
export function sigV4({ method, host, path, query = '', headers = {}, payloadHash, amzDate, region = 'auto', service = 's3', key, secret }) {
  const h = { ...headers, host };
  const names = Object.keys(h).map((k) => k.toLowerCase()).sort();
  const lower = Object.fromEntries(Object.entries(h).map(([k, v]) => [k.toLowerCase(), String(v).trim().replace(/\s+/g, ' ')]));
  const canonicalHeaders = names.map((k) => k + ':' + lower[k] + '\n').join('');
  const signedHeaders = names.join(';');
  const canonicalRequest = [method, path, query, canonicalHeaders, signedHeaders, payloadHash].join('\n');
  const date = amzDate.slice(0, 8);
  const scope = `${date}/${region}/${service}/aws4_request`;
  const stringToSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256(canonicalRequest)].join('\n');
  const kSign = hmac(hmac(hmac(hmac('AWS4' + secret, date), region), service), 'aws4_request');
  const signature = crypto.createHmac('sha256', kSign).update(stringToSign).digest('hex');
  return { authorization: `AWS4-HMAC-SHA256 Credential=${key}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`, signature, canonicalRequest, stringToSign };
}

/**
 * 실패 사유를 사람 말로 — Cloudflare 가 돌려준 XML 에서 Code 를 뽑아 무엇을 고쳐야 하는지 적는다. (10-23)
 */
export function r2Why(r) {
  if (!r || r.ok) return '';
  if (r.error === 'r2_not_configured') return `Railway 환경변수가 없습니다: ${(r.missing || []).join(' · ')}`;
  if (r.error === 'r2_unreachable') return `R2 에 닿지 못했습니다 — 계정 주소(R2_ACCOUNT_ID)나 네트워크. ${r.detail || ''}`;
  const code = (/<Code>([^<]+)<\/Code>/.exec(String(r.detail || '')) || [])[1] || '';
  const guia = {
    SignatureDoesNotMatch: '열쇠(R2_SECRET_ACCESS_KEY)가 맞지 않습니다 — 토큰을 다시 만들어 넣으세요.',
    InvalidAccessKeyId: 'R2_ACCESS_KEY_ID 가 이 계정의 것이 아닙니다.',
    AccessDenied: '토큰에 쓰기(Object Read & Write) 권한이 없습니다 — Cloudflare 에서 권한을 올리세요.',
    NoSuchBucket: `버킷 이름이 틀렸습니다(R2_BUCKET).`,
    Unauthorized: '토큰이 이 버킷에 접근할 수 없습니다 — 토큰의 버킷 범위를 확인하세요.',
  }[code];
  return `${r.status ? 'HTTP ' + r.status + ' ' : ''}${code || ''}${guia ? ' — ' + guia : (r.detail ? ' — ' + String(r.detail).slice(0, 160) : '')}`.trim();
}

/** R2 에 올린다 → { ok, key, url, status } (설정 없으면 { ok:false, error:'r2_not_configured', missing }) */
export async function r2Put(objectKey, body, { contentType = 'application/octet-stream', cacheControl = 'public, max-age=300', ifNoneMatch = '', env = process.env, fetchImpl = globalThis.fetch, now = new Date() } = {}) {
  const c = r2Config(env);
  if (!c.ready) return { ok: false, error: 'r2_not_configured', missing: c.missing };
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(body);
  const base = c.endpoint || `https://${c.account}.r2.cloudflarestorage.com`;
  const u = new URL(base);
  const path = (u.pathname.replace(/\/+$/, '') || '') + '/' + encPath(c.bucket) + '/' + encPath(objectKey);
  const amzDate = now.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  const payloadHash = sha256(buf);
  const headers = { 'content-type': contentType, 'cache-control': cacheControl, 'x-amz-content-sha256': payloadHash, 'x-amz-date': amzDate };
  if (ifNoneMatch) headers['if-none-match'] = ifNoneMatch;   // '*' = 그 자리에 이미 파일이 있으면 412(덮어쓰지 않음)
  const { authorization } = sigV4({ method: 'PUT', host: u.host, path, headers, payloadHash, amzDate, key: c.key, secret: c.secret });
  let res;
  try {
    res = await fetchImpl(u.origin + path, { method: 'PUT', headers: { ...headers, authorization, 'content-length': String(buf.length) }, body: buf, signal: AbortSignal.timeout(20000) });
  } catch (e) { return { ok: false, error: 'r2_unreachable', detail: String(e && e.message || e).slice(0, 200) }; }
  if (!res.ok) { let t = ''; try { t = (await res.text()).slice(0, 300); } catch (_) {} return { ok: false, error: 'r2_put_failed', status: res.status, detail: t }; }
  return { ok: true, key: objectKey, url: c.publicBase + '/' + encPath(objectKey), status: res.status };
}

// ───────── 2026-12-31 · 본문 없는 요청(목록 · 삭제 · 복사) 공통 ─────────
const encQ = (v) => encodeURIComponent(v).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
async function r2Call(method, objectKey, { query = {}, headers: extra = {}, env = process.env, fetchImpl = globalThis.fetch, now = new Date() } = {}) {
  const c = r2Config(env);
  if (!c.ready) return { ok: false, error: 'r2_not_configured', missing: c.missing };
  const u = new URL(c.endpoint || `https://${c.account}.r2.cloudflarestorage.com`);
  const path = u.pathname.replace(/\/+$/, '') + '/' + encPath(c.bucket) + (objectKey ? '/' + encPath(objectKey) : '');
  const qs = Object.keys(query).sort().map((k) => encQ(k) + '=' + encQ(String(query[k]))).join('&');
  const amzDate = now.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  const payloadHash = sha256('');
  const headers = { ...extra, 'x-amz-content-sha256': payloadHash, 'x-amz-date': amzDate };
  const { authorization } = sigV4({ method, host: u.host, path, query: qs, headers, payloadHash, amzDate, key: c.key, secret: c.secret });
  let res, text = '';
  try {
    res = await fetchImpl(u.origin + path + (qs ? '?' + qs : ''), { method, headers: { ...headers, authorization }, signal: AbortSignal.timeout(20000) });
    text = await res.text();
  } catch (e) { return { ok: false, error: 'r2_unreachable', detail: String(e && e.message || e).slice(0, 200) }; }
  // CopyObject 는 200 으로 답하면서 본문에 <Error> 를 실을 수 있다
  if (!res.ok || /<Error>/.test(text)) return { ok: false, error: 'r2_request_failed', status: res.status, detail: text.slice(0, 300) };
  return { ok: true, status: res.status, text };
}
const unXml = (s) => String(s).replace(/&quot;/g, '"').replace(/&#34;/g, '"').replace(/&apos;|&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

/** 접두어 아래 파일 목록(최대 1000) → { ok, items:[{ key, etag, size }] } */
export async function r2List(prefix, opt = {}) {
  const r = await r2Call('GET', '', { ...opt, query: { 'list-type': '2', prefix } });
  if (!r.ok) return r;
  const tag = (x, t) => unXml((new RegExp(`<${t}>([\\s\\S]*?)</${t}>`).exec(x) || [])[1] || '');
  const items = [...r.text.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)].map((m) => ({
    key: tag(m[1], 'Key'), etag: tag(m[1], 'ETag').replace(/"/g, ''), size: Number(tag(m[1], 'Size')) || 0 }));
  return { ok: true, items };
}
export const r2Delete = (objectKey, opt = {}) => r2Call('DELETE', objectKey, opt);
/** 같은 버킷 안 복사(형식 · 캐시 설정도 그대로 따라간다) */
export const r2Copy = (fromKey, toKey, opt = {}) =>
  r2Call('PUT', toKey, { ...opt, headers: { 'x-amz-copy-source': '/' + encPath(r2Config(opt.env || process.env).bucket) + '/' + encPath(fromKey) } });
