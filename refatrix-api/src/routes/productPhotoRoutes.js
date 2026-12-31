// =====================================================================
// 2026-12-31 · PRO* 제품 사진 (제품·마케팅 › 제품 찾기 › 드릴다운 › 📷 사진)
//   GET    /api/products/:id/photos           제품 화면 권한 — 목록 + 이 사용자가 올릴 수 있는지
//   POST   /api/products/:id/photos           제품 화면 「수정」 권한 — { image: dataURL } 한 장
//   DELETE /api/products/:id/photos/:n?etag=  디렉터
//   PRO 로 시작하지 않는 제품은 409(not_pro) — CTR 제품 사진은 이 길로 바뀌지 않는다.
// =====================================================================
import { query } from '../db.js';
import { authGuard, requirePage, requirePageEdit, requireDirector } from '../middleware/authGuard.js';
import { logEvent } from '../audit.js';
import { r2Config, r2Why } from '../r2.js';
import { isProCode, decodeImage, listPhotos, addPhoto, removePhoto, MAX_PHOTOS } from '../productPhotos.js';

const NOTE = {
  not_pro: '사진 올리기는 PRO 로 시작하는 제품에만 쓸 수 있습니다.',
  image_required: '사진이 비어 있습니다.', bad_image_type: 'JPG · PNG · WEBP 사진만 올릴 수 있습니다.', image_too_large: '사진이 너무 큽니다(5MB 이하).',
  too_many_photos: `사진은 제품당 ${MAX_PHOTOS}장까지입니다. 필요 없는 사진을 먼저 삭제하세요.`,
  photo_not_found: '이미 삭제된 사진입니다.', photo_changed: '그새 사진이 바뀌었습니다. 다시 확인하고 삭제하세요.',
};
const STATUS = { r2_not_configured: 503, too_many_photos: 409, photo_not_found: 404, photo_changed: 409 };

export default async function productPhotoRoutes(app) {
  async function proProduct(req, reply) {
    const id = Number(req.params.id);
    const p = Number.isSafeInteger(id) && id > 0
      ? (await query(`SELECT id, code FROM products WHERE id = $1 AND deleted_at IS NULL`, [id])).rows[0] : null;
    if (!p) { reply.code(404).send({ error: 'not_found' }); return null; }
    if (!isProCode(p.code)) { reply.code(409).send({ error: 'not_pro', note: NOTE.not_pro }); return null; }
    return p;
  }
  function fail(req, reply, code, r) {
    if (!NOTE[r.error]) req.log.error({ code, error: r.error, status: r.status, detail: r.detail }, '[r2] PRO 제품 사진 실패');
    return reply.code(STATUS[r.error] || 502).send({ error: r.error, note: NOTE[r.error] || ('사진 저장소(R2) 오류 — ' + (r2Why(r) || r.error)) });
  }

  app.get('/api/products/:id/photos', { preHandler: [authGuard, requirePage('products')] }, async (req, reply) => {
    const p = await proProduct(req, reply); if (!p) return reply;
    const perm = req.ctx.perm; const isDir = perm.role === 'director';
    const lvl = (perm.pageAccess && perm.pageAccess.products) || 'edit';   // requirePageEdit 과 같은 규칙
    const out = { code: p.code, max: MAX_PHOTOS, can_upload: isDir || lvl === 'edit', can_delete: isDir };
    const c = r2Config();
    if (!c.ready) return { ...out, ready: false, note: r2Why({ error: 'r2_not_configured', missing: c.missing }), photos: [] };
    const r = await listPhotos(p.code);
    if (!r.ok) return fail(req, reply, p.code, r);
    return { ...out, ready: true, photos: r.photos };
  });

  app.post('/api/products/:id/photos', { preHandler: [authGuard, requirePageEdit('products')], bodyLimit: 8 * 1024 * 1024 }, async (req, reply) => {
    const p = await proProduct(req, reply); if (!p) return reply;
    const im = decodeImage(req.body && req.body.image);
    if (im.error) return reply.code(im.status).send({ error: im.error, note: NOTE[im.error] });
    const r = await addPhoto(p.code, im.buf, im.mime);
    if (!r.ok) return fail(req, reply, p.code, r);
    await logEvent({ userId: req.ctx.perm.userId, action: 'update', target: 'product_photo:' + p.code, detail: { product_id: Number(p.id), n: r.n, bytes: im.buf.length, mime: im.mime } });
    return { ok: true, n: r.n };
  });

  app.delete('/api/products/:id/photos/:n', { preHandler: [authGuard, requireDirector] }, async (req, reply) => {
    const p = await proProduct(req, reply); if (!p) return reply;
    const n = Number(req.params.n);
    const r = await removePhoto(p.code, n, String((req.query && req.query.etag) || ''));
    if (!r.ok) return fail(req, reply, p.code, r);
    await logEvent({ userId: req.ctx.perm.userId, action: 'delete', target: 'product_photo:' + p.code, detail: { product_id: Number(p.id), n, promoted: r.promoted } });
    return { ok: true, promoted: r.promoted };
  });
}
