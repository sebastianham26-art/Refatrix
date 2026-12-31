// =====================================================================
// 2026-12-31 · PRO* 제품(마케팅 상품) 사진 — R2 products/{코드}/{코드}_{1~12}.webp
//   제품찾기 · 견적 · 창고 화면이 이미 읽는 주소 규칙 그대로라서, 올리면 그 화면들에도 나온다. _1 이 대표 사진.
//   ⚠ PRO 로 시작하는 코드에만 쓴다 — CTR 제품 사진은 건드리지 않는다.
//   DB 표 없음(목록은 R2 에서 직접 읽는다) → 마이그레이션 없음.
// =====================================================================
import { r2Config, r2Put, r2List, r2Delete, r2Copy } from './r2.js';

export const MAX_PHOTOS = 12;                    // 화면이 _1 ~ _12 까지만 찾는다
export const MAX_BYTES = 5 * 1024 * 1024;
export const isProCode = (code) => /^PRO/i.test(String(code || '').trim());

const norm = (code) => String(code || '').trim();
export const photoKey = (code, n) => `products/${norm(code)}/${norm(code)}_${n}.webp`;   // 확장자는 기존 규칙 그대로(실제 형식은 Content-Type)
const encKey = (k) => k.split('/').map(encodeURIComponent).join('/');

const SIG = { 'image/webp': [0x52, 0x49, 0x46, 0x46], 'image/png': [0x89, 0x50, 0x4e, 0x47], 'image/jpeg': [0xff, 0xd8, 0xff] };
/** data URL → { buf, mime } 또는 { error, status } */
export function decodeImage(dataUrl) {
  const m = /^data:(image\/[a-z]+);base64,([A-Za-z0-9+/=\s]+)$/.exec(String(dataUrl || ''));
  if (!m) return { error: 'image_required', status: 400 };
  const sig = SIG[m[1]];
  if (!sig) return { error: 'bad_image_type', status: 415 };
  const buf = Buffer.from(m[2], 'base64');
  if (buf.length < 100) return { error: 'image_required', status: 400 };
  if (buf.length > MAX_BYTES) return { error: 'image_too_large', status: 413 };
  if (!sig.every((x, i) => buf[i] === x)) return { error: 'bad_image_type', status: 415 };
  return { buf, mime: m[1] };
}

/** → { ok, photos:[{ n, url, etag, size }] } — 번호순. url 의 ?v= 는 사진이 바뀌면 브라우저 캐시를 피하기 위한 것 */
export async function listPhotos(code, opt = {}) {
  const base = photoKey(code, '').replace(/\.webp$/, '');
  const r = await r2List(base, opt);
  if (!r.ok) return r;
  const pub = r2Config(opt.env || process.env).publicBase;
  const photos = [];
  for (const it of r.items) {
    const m = it.key.startsWith(base) && /^(\d{1,2})\.webp$/.exec(it.key.slice(base.length));
    const n = m ? Number(m[1]) : 0;
    if (n < 1 || n > MAX_PHOTOS || String(n) !== m[1]) continue;
    photos.push({ n, url: `${pub}/${encKey(it.key)}?v=${encodeURIComponent(it.etag.slice(0, 12))}`, etag: it.etag, size: it.size });
  }
  photos.sort((a, b) => a.n - b.n);
  return { ok: true, photos };
}

/** 비어 있는 가장 앞 번호에 올린다. 두 사람이 동시에 올려도 서로 덮어쓰지 않는다(If-None-Match) */
export async function addPhoto(code, buf, mime, opt = {}) {
  const cur = await listPhotos(code, opt);
  if (!cur.ok) return cur;
  const used = new Set(cur.photos.map((p) => p.n));
  for (let n = 1; n <= MAX_PHOTOS; n++) {
    if (used.has(n)) continue;
    const r = await r2Put(photoKey(code, n), buf, { ...opt, contentType: mime, ifNoneMatch: '*' });
    if (r.ok) return { ok: true, n, key: r.key };
    if (r.status !== 412) return r;
  }
  return { ok: false, error: 'too_many_photos', max: MAX_PHOTOS };
}

/** 삭제. 대표(_1)를 지우면 다음 사진을 _1 로 옮긴다 — 다른 화면은 _1 만 본다. etag 가 다르면(그새 바뀜) 지우지 않는다 */
export async function removePhoto(code, n, etag, opt = {}) {
  const cur = await listPhotos(code, opt);
  if (!cur.ok) return cur;
  const hit = cur.photos.find((p) => p.n === n);
  if (!hit) return { ok: false, error: 'photo_not_found' };
  if (hit.etag !== etag) return { ok: false, error: 'photo_changed' };
  const next = n === 1 ? cur.photos.find((p) => p.n > 1) : null;
  if (next) {
    const c = await r2Copy(photoKey(code, next.n), photoKey(code, 1), opt);
    if (!c.ok) return c;
  }
  const d = await r2Delete(photoKey(code, next ? next.n : n), opt);
  if (!d.ok) return d;
  return { ok: true, promoted: next ? next.n : null };
}
