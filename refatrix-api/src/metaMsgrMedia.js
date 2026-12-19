// =====================================================================
// Refatrix ERP · metaMsgrMedia.js — Facebook(Messenger) · Instagram 대화의 사진 · 스티커 · 파일 보기 (1219d · 2026-12-19)
//   ERP 는 사진을 저장하지 않는다. 화면이 열 때 Graph API 로 그 메시지의 첨부를 물어보고(10분 기억),
//   Meta CDN 에서 받아 그대로 넘긴다(브라우저 1일 캐시).
//     GET /{message-id}?fields=sticker,attachments{mime_type,name,size,image_data,video_data,file_url}
// =====================================================================
import { resolvePage, metaGraphGet } from './metaLeads.js';

const apiVer = () => process.env.META_GRAPH_VERSION || process.env.WHATSAPP_API_VERSION || 'v20.0';
export const MSGR_MID_RE = /^[A-Za-z0-9_\-.:=+]{5,400}$/;
export const MAX_BYTES = 25 * 1024 * 1024;
const TTL = 10 * 60000;
const cache = new Map();   // mid → {at, items}

let bytesOverride = null;   // 시험용 — (url) => {ok, status, mime, bytes}
export function setMsgrBytesFetch(fn) { bytesOverride = fn || null; }
export function resetMsgrMediaCache() { cache.clear(); }

const kindOf = (mime, a) => {
  const m = String(mime || '').toLowerCase();
  if (a.image_data || m.startsWith('image/')) return 'image';
  if (a.video_data || m.startsWith('video/')) return 'video';
  if (m.startsWith('audio/')) return 'audio';
  return 'file';
};
// Graph 답 → [{i, kind, mime, name, url}]
export function shapeAttachments(j) {
  const out = [];
  const list = (j && j.attachments && Array.isArray(j.attachments.data)) ? j.attachments.data : [];
  for (const a of list) {
    const url = (a.image_data && (a.image_data.url || a.image_data.preview_url)) || (a.video_data && a.video_data.url) || a.file_url || null;
    if (!url) continue;
    out.push({ i: out.length, kind: kindOf(a.mime_type, a), mime: a.mime_type || null, name: a.name || null, url });
  }
  if (!out.length && j && j.sticker) out.push({ i: 0, kind: 'image', mime: 'image/png', name: 'sticker', url: String(j.sticker) });
  return out;
}

export async function msgrAttachments(mid) {
  if (!MSGR_MID_RE.test(String(mid || ''))) return { ok: false, status: 400, error: 'bad_mid' };
  const c = cache.get(mid);
  if (c && Date.now() - c.at < TTL) return { ok: true, items: c.items };
  const pg = await resolvePage();
  if (!pg || pg.error) return { ok: false, status: 503, error: (pg && pg.error) || 'no_token' };
  const r = await metaGraphGet(`https://graph.facebook.com/${apiVer()}/${encodeURIComponent(mid)}?fields=sticker,attachments{mime_type,name,size,image_data,video_data,file_url}&access_token=${encodeURIComponent(pg.token)}`);
  if (!r.ok) { const e = (r.json && r.json.error) || {}; return { ok: false, status: 502, error: 'graph_failed', detail: `${e.code ? '#' + e.code + ' ' : ''}${e.message || 'http_' + r.status}`.slice(0, 200) }; }
  const items = shapeAttachments(r.json || {});
  if (cache.size > 300) cache.delete(cache.keys().next().value);
  cache.set(mid, { at: Date.now(), items });
  return { ok: true, items };
}

async function getBytes(url) {
  if (bytesOverride) return bytesOverride(url);
  const ctrl = new AbortController(); const t = setTimeout(() => ctrl.abort(), 30000);
  try {
    const r = await fetch(url, { signal: ctrl.signal });
    if (!r.ok) return { ok: false, status: r.status };
    const len = Number(r.headers.get('content-length') || 0);
    if (len > MAX_BYTES) return { ok: false, status: 413 };
    const bytes = Buffer.from(await r.arrayBuffer());
    if (bytes.length > MAX_BYTES) return { ok: false, status: 413 };
    return { ok: true, status: 200, mime: r.headers.get('content-type') || null, bytes };
  } catch (_) { return { ok: false, status: 0 }; } finally { clearTimeout(t); }
}

export async function msgrMediaBytes(mid, i) {
  const a = await msgrAttachments(mid);
  if (!a.ok) return a;
  const it = a.items[Number(i) || 0];
  if (!it) return { ok: false, status: 404, error: 'no_attachment' };
  let b = await getBytes(it.url);
  if (!b.ok && b.status === 403) { cache.delete(mid); const a2 = await msgrAttachments(mid); const it2 = a2.ok && a2.items[Number(i) || 0]; if (it2) b = await getBytes(it2.url); }   // CDN 주소가 만료
  if (!b.ok) return { ok: false, status: b.status === 413 ? 413 : 502, error: b.status === 413 ? 'too_large' : 'download_failed' };
  return { ok: true, mime: it.mime || b.mime || 'application/octet-stream', name: it.name || null, kind: it.kind, bytes: b.bytes };
}
