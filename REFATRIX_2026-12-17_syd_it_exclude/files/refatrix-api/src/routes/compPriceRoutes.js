// =====================================================================
// Refatrix ERP · compPriceRoutes.js  (2026-12-16 · 0394)
// 제품·마케팅 › 가격 마스터 › ⑤-3 경쟁사 BAW · GROB — 권한은 가격 마스터와 같다(pricemaster 열람 · 수정).
//
//   GET    /api/price-master/comp/status                       브랜드별 최신 리스트(기준일 · 코드 수)
//   POST   /api/price-master/comp/lists                        {brand, list_date, file_name, note, rows:[{code, price, familia, descripcion}]}
//   GET    /api/price-master/comp/lists?brand=                 올린 리스트 목록
//   GET    /api/price-master/comp/items?brand=&list_id=&q=&familia=&view=&sort=&dir=&offset=&limit=
//            코드별 가격표 — 앞 리스트 비교 · CTR 연결(크로스레퍼런스 마스터 + 교차참조) · 우리 List · CTR ÷ 브랜드
//            view: linked · unlinked · up · down · new · same
//   GET    /api/price-master/comp/items/history?brand=&code=   그 코드의 리스트별 가격 + 연결 CTR
//   DELETE /api/price-master/comp/lists/:id                    {pin}
//   POST   /api/price-master/comp/adjust                       {brand(SYD·BAW·GROB), pct(+5 · −3), effective_date(오늘 이후 가능), note, pin}
//            1216f · 기준 리스트 × (1+%) 로 그 날짜 리스트를 만든다 — 미래 날짜면 그날부터 앱 · 견적 비교에 쓰임(예약)
//   GET    /api/price-master/comp/compare?codes=CTR1,CTR2&brands=BAW,GROB
//            CTR 별 CTR List · SYD List · 브랜드별 최신 리스트 가격 — 가격 비교 앱용
//
//   📱 간편 모드 「Comparar precios」(2026-12-16b) — 권한: pricecompare · pricemaster · quote · sales 중 하나(FOB·원가 없음)
//   GET    /api/price-compare/search?q=   CTR · SYD · 경쟁사(BAW·GROB…) 코드 → CTR 제품(최대 20) + 적용차종 + CTR·SYD·BAW·GROB 리스트가
//   GET    /api/price-compare/discounts   브랜드별 할인률(회사 공통 고정값) · PUT 은 디렉터만 — 바꾸기 전까지 그대로 유지(1216c)
// =====================================================================
import { query, withTx } from '../db.js';
import { authGuard, requirePage, requirePageEdit, requirePageAny, requireDirector } from '../middleware/authGuard.js';
import { verifyPin } from '../auth.js';
import { logEvent } from '../audit.js';
import { mxToday, isYmd } from '../priceMaster.js';
import { normCode, activeVersionId, bridgeCodes } from '../xrefMaster.js';
import {
  COMP_PRICE_BRANDS, compBrand, compPriceReady, parseCompRows, prevCompList, latestCompListId,
  compareCompCounts, compLinks, compPricesFor, currentCompListId, adjBrand, adjustCompetitorPrices,
} from '../compPrice.js';

const PAGE = 'pricemaster';
const READ = { preHandler: [authGuard, requirePage(PAGE)] };
const WRITE = { preHandler: [authGuard, requirePageEdit(PAGE)] };
const num = (v) => (v == null ? null : Number(v));
// 간편 모드 가격 비교 — 견적을 쓰는 영업사원도 볼 수 있게(리스트가만 · FOB·원가 없음). 따로 주려면 사용자·권한 › 「가격 비교」.
export const COMPARE_PAGES = ['pricecompare', 'pricemaster', 'quote', 'sales'];
const CMP = { preHandler: [authGuard, requirePageAny(COMPARE_PAGES)] };
const SEARCH_MAX = 20;
// 1216f · 예약된 경쟁사 가격 변경(기준일 > 오늘) — 브랜드마다 가장 가까운 것 하나
async function upcomingChanges() {
  const today = mxToday(); const out = [];
  try {
    const c = (await query(`SELECT DISTINCT ON (brand) brand, to_char(list_date,'YYYY-MM-DD') AS d, adj_pct FROM comp_price_lists
                              WHERE list_date > $1::date ORDER BY brand, list_date, id`, [today])).rows;
    const sy = (await query(`SELECT to_char(list_date,'YYYY-MM-DD') AS d, adj_pct FROM syd_price_lists WHERE list_date > $1::date ORDER BY list_date, id LIMIT 1`, [today])).rows;
    for (const r of sy) out.push({ brand: 'SYD', date: r.d, adj_pct: r.adj_pct == null ? null : Number(r.adj_pct) });
    for (const r of c) out.push({ brand: r.brand, date: r.d, adj_pct: r.adj_pct == null ? null : Number(r.adj_pct) });
  } catch (_) { /* 0394 전 */ }
  return out;
}
// 1216c · 브랜드별 할인률 — price_master_settings(cmp_disc_*) 에 저장. 표/값이 없으면 이 기본값.
export const CMP_DISC_DEFAULT = { SYD: 23, BAW: 10, GROB: 30, CTR: 49 };
const DISC_BRANDS = Object.keys(CMP_DISC_DEFAULT);
async function getCmpDiscounts() {
  const out = { ...CMP_DISC_DEFAULT, updated_at: null, by_name: null, stored: false };
  try {
    const rows = (await query(
      `SELECT s.key, s.num_value, s.updated_at, u.name AS by_name FROM price_master_settings s LEFT JOIN users u ON u.id = s.updated_by
        WHERE s.key = ANY($1::text[])`, [DISC_BRANDS.map((b) => 'cmp_disc_' + b)])).rows;
    let last = null;
    for (const r of rows) {
      const b = r.key.slice(9); if (r.num_value != null) { out[b] = Number(r.num_value); out.stored = true; }
      if (r.updated_at && (!last || r.updated_at > last.updated_at)) last = r;
    }
    if (last) { out.updated_at = last.updated_at; out.by_name = last.by_name || null; }
  } catch (_) { /* 0231 미적용 → 기본값 */ }
  return out;
}
const r4 = (v) => Math.round(v * 10000) / 10000;

async function pinOk(perm, pin) {
  const r = (await query(`SELECT pin_hash FROM users WHERE id=$1`, [perm.userId])).rows[0];
  return verifyPin(String(pin || ''), r && r.pin_hash);
}

// 리스트별 CTR 연결 — 페이지 넘길 때마다 다시 찾지 않게 60초 보관(올리기 · 삭제 때 비움)
const linkCache = new Map();
export function clearCompLinkCache() { linkCache.clear(); }
async function linksForList(brand, listId, norms) {
  const vid = await activeVersionId();
  const key = listId + ':' + (vid || 0);
  const hit = linkCache.get(key);
  if (hit && Date.now() - hit.at < 60000) return hit.map;
  const map = await compLinks(brand, norms);
  linkCache.set(key, { at: Date.now(), map });
  if (linkCache.size > 20) linkCache.delete(linkCache.keys().next().value);
  return map;
}

export default async function compPriceRoutes(app) {
  async function gate(reply) {
    if (await compPriceReady()) return true;
    reply.code(503).send({ error: 'migration_required', detail: '서버 마이그레이션(0394) 후에 쓸 수 있습니다.' });
    return false;
  }
  const badBrand = (reply) => reply.code(400).send({ error: 'bad_brand', brands: COMP_PRICE_BRANDS });

  app.get('/api/price-master/comp/status', READ, async () => {
    const ready = await compPriceReady();
    if (!ready) return { ready: false, brands: COMP_PRICE_BRANDS.map((b) => ({ brand: b, list_id: null })) };
    const rows = (await query(
      `SELECT DISTINCT ON (brand) brand, id, to_char(list_date,'YYYY-MM-DD') AS d, code_count, (SELECT COUNT(*) FROM comp_price_lists x WHERE x.brand = l.brand)::int AS lists
         FROM comp_price_lists l WHERE list_date <= $1::date ORDER BY brand, list_date DESC, id DESC`, [mxToday()])).rows;   // 1216f · 지금 유효한 리스트
    const by = new Map(rows.map((r) => [r.brand, r]));
    return { ready: true, brands: COMP_PRICE_BRANDS.map((b) => {
      const r = by.get(b);
      return r ? { brand: b, list_id: Number(r.id), list_date: r.d, codes: r.code_count, lists: r.lists } : { brand: b, list_id: null, lists: 0 };
    }) };
  });

  app.post('/api/price-master/comp/lists', WRITE, async (req, reply) => {
    if (!(await gate(reply))) return;
    const { perm } = req.ctx; const b = req.body || {};
    const brand = compBrand(b.brand); if (!brand) return badBrand(reply);
    const listDate = String(b.list_date || '');
    if (!isYmd(listDate)) return reply.code(400).send({ error: 'bad_date' });
    if (listDate > mxToday()) return reply.code(400).send({ error: 'future_date' });
    const { items, dup, errors } = parseCompRows(b.rows);
    if (!items.length) return reply.code(400).send({ error: 'no_rows', errors: errors.slice(0, 200) });
    const out = await withTx(async (c) => {
      const q = c.query.bind(c);
      const id = Number((await q(
        `INSERT INTO comp_price_lists (brand, list_date, file_name, code_count, dup_count, note, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
        [brand, listDate, String(b.file_name || '').slice(0, 200) || null, items.length, dup, String(b.note || '').slice(0, 300) || null, perm.userId])).rows[0].id);
      for (let i = 0; i < items.length; i += 2000) {
        const part = items.slice(i, i + 2000);
        await q(
          `INSERT INTO comp_price_items (list_id, code_norm, code, price, familia, descripcion)
           SELECT $1, x.n, x.c, x.p, x.f, x.d FROM unnest($2::text[], $3::text[], $4::numeric[], $5::text[], $6::text[]) AS x(n, c, p, f, d)`,
          [id, part.map((x) => x.norm), part.map((x) => x.code), part.map((x) => x.price), part.map((x) => x.familia), part.map((x) => x.descripcion)]);
      }
      const prev = await prevCompList(q, id);
      const cmp = await compareCompCounts(q, id, prev);
      await q(`UPDATE comp_price_lists SET prev_list_id=$2, up_count=$3, down_count=$4, same_count=$5, new_count=$6, gone_count=$7 WHERE id=$1`,
        [id, prev, cmp.up, cmp.down, cmp.same, cmp.new, cmp.gone]);
      // 바로 뒤(더 최신) 리스트가 이미 있으면 그 비교 대상도 이 리스트로 다시 맞춘다(옛 리스트를 나중에 올린 경우)
      const next = (await q(
        `SELECT n.id FROM comp_price_lists n, comp_price_lists c WHERE c.id=$1 AND n.brand=c.brand AND n.id<>c.id
            AND (n.list_date, n.id) > (c.list_date, c.id) ORDER BY n.list_date, n.id LIMIT 1`, [id])).rows[0];
      if (next) {
        const nid = Number(next.id); const nc = await compareCompCounts(q, nid, id);
        await q(`UPDATE comp_price_lists SET prev_list_id=$2, up_count=$3, down_count=$4, same_count=$5, new_count=$6, gone_count=$7 WHERE id=$1`,
          [nid, id, nc.up, nc.down, nc.same, nc.new, nc.gone]);
      }
      const latest = await latestCompListId(q, brand);
      return { id, prev, cmp, is_latest: latest === id };
    });
    clearCompLinkCache();
    const links = await compLinks(brand, items.map((x) => x.norm));
    await logEvent({ userId: perm.userId, action: 'create', target: `comp_list:${out.id}`, detail: { brand, list_date: listDate, codes: items.length, ...out.cmp } });
    return { ok: true, id: out.id, brand, list_date: listDate, codes: items.length, dup, error_count: errors.length, errors: errors.slice(0, 200),
      prev_list_id: out.prev, up: out.cmp.up, down: out.cmp.down, same: out.cmp.same, new: out.cmp.new, gone: out.cmp.gone,
      linked: links.size, is_latest: out.is_latest };
  });

  app.get('/api/price-master/comp/lists', READ, async (req, reply) => {
    if (!(await gate(reply))) return;
    const brand = compBrand(req.query && req.query.brand); if (!brand) return badBrand(reply);
    const rows = (await query(
      `SELECT l.*, to_char(l.list_date,'YYYY-MM-DD') AS d, u.name AS by_name, to_char(pl.list_date,'YYYY-MM-DD') AS prev_date
         FROM comp_price_lists l LEFT JOIN users u ON u.id = l.created_by LEFT JOIN comp_price_lists pl ON pl.id = l.prev_list_id
        WHERE l.brand = $1 ORDER BY l.list_date DESC, l.id DESC LIMIT 100`, [brand])).rows;
    return { brand, items: rows.map((r) => ({ id: Number(r.id), brand: r.brand, list_date: r.d, file_name: r.file_name, code_count: r.code_count,
      prev_list_id: num(r.prev_list_id), prev_date: r.prev_date, up: r.up_count, down: r.down_count, same: r.same_count,
      new: r.new_count, gone: r.gone_count, dup: r.dup_count, by_name: r.by_name, created_at: r.created_at,
      adj_pct: r.adj_pct == null ? null : Number(r.adj_pct), base_list_id: num(r.base_list_id), scheduled: r.d > mxToday(), note: r.note || null })) };
  });

  app.get('/api/price-master/comp/items', READ, async (req, reply) => {
    if (!(await gate(reply))) return;
    const qv = req.query || {};
    const brand = compBrand(qv.brand); if (!brand) return badBrand(reply);
    const listId = Number(qv.list_id) > 0 ? Number(qv.list_id) : ((await currentCompListId(query, brand)) || (await latestCompListId(query, brand)));   // 1216f · 기본 = 지금 유효한 리스트
    if (!listId) return { brand, list: null, familias: [], kpi: null, rows: [], total: 0 };
    const L = (await query(`SELECT id, brand, to_char(list_date,'YYYY-MM-DD') AS d, file_name FROM comp_price_lists WHERE id=$1`, [listId])).rows[0];
    if (!L || L.brand !== brand) return reply.code(404).send({ error: 'not_found' });
    const prev = await prevCompList(query, listId);
    const prevD = prev ? (await query(`SELECT to_char(list_date,'YYYY-MM-DD') AS d FROM comp_price_lists WHERE id=$1`, [prev])).rows[0].d : null;
    const items = (await query(`SELECT code_norm, code, price, familia, descripcion FROM comp_price_items WHERE list_id=$1`, [listId])).rows;
    const prevMap = new Map(prev ? (await query(`SELECT code_norm, price FROM comp_price_items WHERE list_id=$1`, [prev])).rows
      .map((r) => [r.code_norm, Number(r.price)]) : []);
    const links = await linksForList(brand, listId, items.map((r) => r.code_norm));
    let rows = items.map((r) => {
      const p = Number(r.price); const pp = prevMap.has(r.code_norm) ? prevMap.get(r.code_norm) : null;
      const lk = links.get(r.code_norm) || [];
      const lists = lk.map((x) => x.list_price).filter((v) => v > 0);
      const lst = lists.length ? Math.max(...lists) : null;
      return { code: r.code, code_norm: r.code_norm, price: p, familia: r.familia || null, descripcion: r.descripcion || null,
        prev_price: pp, change: pp > 0 ? r4((p - pp) / pp) : null, is_new: !!prev && pp == null,
        ctr_codes: lk.map((x) => x.code), via: [...new Set(lk.map((x) => x.via))], ctr_list: lst,
        ratio: lst > 0 && p > 0 ? r4(lst / p) : null };
    });
    const familias = (() => {
      const m = new Map(); for (const r of rows) { const k = r.familia || '__none__'; m.set(k, (m.get(k) || 0) + 1); }
      return [...m].sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0]))).map(([v, n]) => ({ v, n }));
    })();
    const q = String(qv.q || '').trim().slice(0, 100);
    if (q) {
      const lo = q.toLowerCase(); const qn = normCode(q);
      rows = rows.filter((r) => (qn && r.code_norm.includes(qn)) || String(r.code).toLowerCase().includes(lo)
        || String(r.descripcion || '').toLowerCase().includes(lo) || String(r.familia || '').toLowerCase().includes(lo)
        || r.ctr_codes.some((c) => String(c).toLowerCase().includes(lo)));
    }
    if (qv.familia) rows = rows.filter((r) => (qv.familia === '__none__' ? !r.familia : r.familia === String(qv.familia)));
    const view = String(qv.view || '');
    const V = { linked: (r) => r.ctr_codes.length > 0, unlinked: (r) => !r.ctr_codes.length,
      up: (r) => r.prev_price != null && r.price > r.prev_price, down: (r) => r.prev_price != null && r.price < r.prev_price,
      same: (r) => r.prev_price != null && r.price === r.prev_price, new: (r) => r.is_new };
    if (V[view]) rows = rows.filter(V[view]);
    const kpi = { codes: rows.length, linked: rows.filter(V.linked).length,
      avg_price: rows.length ? Math.round(rows.reduce((s, r) => s + r.price, 0) / rows.length * 100) / 100 : null,
      up: rows.filter(V.up).length, down: rows.filter(V.down).length, new: prev ? rows.filter(V.new).length : null };
    const SORT = { code: (r) => r.code, desc: (r) => String(r.descripcion || '').toUpperCase(), familia: (r) => String(r.familia || '').toUpperCase(),
      price: (r) => r.price, prev: (r) => r.prev_price, chg: (r) => r.change, ctr: (r) => r.ctr_codes[0] || null, list: (r) => r.ctr_list, ratio: (r) => r.ratio };
    const DEF = { code: 'asc', desc: 'asc', familia: 'asc', price: 'desc', prev: 'desc', chg: 'desc', ctr: 'asc', list: 'desc', ratio: 'desc' };
    const sk = SORT[qv.sort] ? qv.sort : 'code';
    const dir = qv.dir === 'asc' || qv.dir === 'desc' ? qv.dir : DEF[sk];
    const f = SORT[sk]; const sg = dir === 'asc' ? 1 : -1;
    rows.sort((a, b) => {
      const x = f(a), y = f(b);
      const xn = x == null || x === '', yn = y == null || y === '';
      if (xn || yn) return xn && yn ? String(a.code).localeCompare(String(b.code)) : (xn ? 1 : -1);   // 빈 값은 항상 뒤
      const c = typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y));
      return c ? c * sg : String(a.code).localeCompare(String(b.code));
    });
    const limit = Math.min(Math.max(Number(qv.limit) || 200, 1), 50000);
    const offset = Math.max(Number(qv.offset) || 0, 0);
    return {
      brand, list: { id: Number(L.id), date: L.d, file_name: L.file_name, prev_id: prev, prev_date: prevD, scheduled: L.d > mxToday() },
      familias, kpi, total: rows.length, offset, limit, rows: rows.slice(offset, offset + limit),
    };
  });

  app.get('/api/price-master/comp/items/history', READ, async (req, reply) => {
    if (!(await gate(reply))) return;
    const brand = compBrand(req.query && req.query.brand); if (!brand) return badBrand(reply);
    const n = normCode(req.query && req.query.code);
    if (!n) return reply.code(400).send({ error: 'bad_code' });
    const rows = (await query(
      `SELECT l.id, to_char(l.list_date,'YYYY-MM-DD') AS d, i.code, i.price, i.familia, i.descripcion
         FROM comp_price_lists l LEFT JOIN comp_price_items i ON i.list_id = l.id AND i.code_norm = $2
        WHERE l.brand = $1 ORDER BY l.list_date DESC, l.id DESC LIMIT 100`, [brand, n])).rows;
    const lk = (await compLinks(brand, [n])).get(n) || [];
    return {
      brand, code: (rows.find((r) => r.code) || {}).code || req.query.code, norm: n,
      history: rows.map((r) => ({ list_id: Number(r.id), list_date: r.d, price: num(r.price), familia: r.familia || null, descripcion: r.descripcion || null })),
      ctr: lk.map((x) => ({ code: x.code, name: x.name, list_price: x.list_price, via: x.via })),
    };
  });

  app.delete('/api/price-master/comp/lists/:id', WRITE, async (req, reply) => {
    if (!(await gate(reply))) return;
    const { perm } = req.ctx;
    if (!(await pinOk(perm, req.body && req.body.pin))) return reply.code(403).send({ error: 'bad_pin' });
    const id = Number(req.params.id);
    const out = await withTx(async (c) => {
      const q = c.query.bind(c);
      const L = (await q(`SELECT brand FROM comp_price_lists WHERE id=$1`, [id])).rows[0];
      if (!L) return null;
      const after = (await q(`SELECT id FROM comp_price_lists WHERE prev_list_id=$1`, [id])).rows.map((r) => Number(r.id));
      await q(`DELETE FROM comp_price_lists WHERE id=$1`, [id]);
      // 이 리스트를 비교 대상으로 쓰던 리스트는 그 앞 리스트와 다시 비교
      for (const nid of after) {
        const p = await prevCompList(q, nid); const nc = await compareCompCounts(q, nid, p);
        await q(`UPDATE comp_price_lists SET prev_list_id=$2, up_count=$3, down_count=$4, same_count=$5, new_count=$6, gone_count=$7 WHERE id=$1`,
          [nid, p, nc.up, nc.down, nc.same, nc.new, nc.gone]);
      }
      return { brand: L.brand, latest: await latestCompListId(q, L.brand) };
    });
    if (!out) return reply.code(404).send({ error: 'not_found' });
    clearCompLinkCache();
    await logEvent({ userId: perm.userId, action: 'delete', target: `comp_list:${id}`, detail: { brand: out.brand } });
    return { ok: true, ...out };
  });

  // 1216f · 일괄 % 인상·인하(적용일 예약) — SYD · BAW · GROB
  app.post('/api/price-master/comp/adjust', WRITE, async (req, reply) => {
    if (!(await gate(reply))) return;
    const { perm } = req.ctx; const b = req.body || {};
    const brand = adjBrand(b.brand); if (!brand) return reply.code(400).send({ error: 'bad_brand', brands: ['SYD', 'BAW', 'GROB'] });
    const pct = Math.round(Number(b.pct) * 100) / 100;
    if (!Number.isFinite(pct) || pct === 0 || pct < -50 || pct > 100) return reply.code(400).send({ error: 'bad_pct' });
    const today = mxToday(); const eff = String(b.effective_date || today);
    if (!isYmd(eff)) return reply.code(400).send({ error: 'bad_date' });
    if (eff < today) return reply.code(400).send({ error: 'past_date', today });
    const mig = (await query(`SELECT COUNT(*)::int AS n FROM information_schema.columns WHERE table_schema='public' AND column_name='adj_pct' AND table_name IN ('comp_price_lists','syd_price_lists')`)).rows[0].n;
    if (mig < 2) return reply.code(503).send({ error: 'migration_required', detail: '서버 마이그레이션(0395) 후에 쓸 수 있습니다 — npm run migrate' });   // 반쪽 배포 안전
    if (!(await pinOk(perm, b.pin))) return reply.code(403).send({ error: 'bad_pin' });
    const out = await withTx((c) => adjustCompetitorPrices(c, { brand, pct, eff, note: String(b.note || '').trim().slice(0, 200) || null, userId: perm.userId, today }));
    if (out.error) return reply.code(400).send(out);
    clearCompLinkCache();
    await logEvent({ userId: perm.userId, action: 'create', target: `${brand === 'SYD' ? 'syd' : 'comp'}_list:${out.id}`, detail: { adjust: pct, brand, effective_date: eff, base: out.base_list_id } });
    return { ok: true, ...out };
  });

  // 가격 비교 앱용 — CTR 별 CTR List · SYD List · 브랜드 최신 리스트 가격(코드 여럿이면 가장 높은 값)
  app.get('/api/price-master/comp/compare', READ, async (req, reply) => {
    if (!(await gate(reply))) return;
    const codes = [...new Set(String((req.query && req.query.codes) || '').split(/[,\s]+/).map((s) => s.trim()).filter(Boolean))].slice(0, 200);
    if (!codes.length) return reply.code(400).send({ error: 'no_codes' });
    const brands = String((req.query && req.query.brands) || 'BAW,GROB').split(',').map(compBrand).filter(Boolean);
    const prods = (await query(
      `SELECT id, code, name, list_price, list_price_syd FROM products WHERE deleted_at IS NULL AND upper(code) = ANY($1::text[])`,
      [codes.map((c) => c.toUpperCase())])).rows;
    const found = prods.map((p) => p.code);
    const cp = await compPricesFor(found, brands);
    return {
      brands,
      items: prods.sort((a, b) => String(a.code).localeCompare(String(b.code))).map((p) => ({
        code: p.code, name: p.name || null, list_price: num(p.list_price), list_price_syd: num(p.list_price_syd),
        competitors: cp.get(p.code) || {},
      })),
      not_found: codes.filter((c) => !found.some((f) => String(f).toUpperCase() === c.toUpperCase())),
    };
  });

  // 📱 간편 모드 가격 비교 — 코드 하나로 CTR 제품 찾기(+ 4개 브랜드 리스트가)
  //   찾는 순서: ① CTR 코드(앞부분 일치) ② SYD 대응품번 ③ 크로스레퍼런스 마스터(전 브랜드) ④ 제품 교차참조. 정규화(대문자+영숫자) 기준.
  app.get('/api/price-compare/search', CMP, async (req, reply) => {
    const raw = String((req.query && req.query.q) || '').trim().slice(0, 60);
    const n = normCode(raw);
    if (n.length < 3) return reply.code(400).send({ error: 'short_query' });
    const hits = new Map();   // product_id → {via, brand, code}
    const add = (pid, m) => { pid = Number(pid); if (!hits.has(pid) && hits.size < SEARCH_MAX) hits.set(pid, m); };
    const NS = (c) => `regexp_replace(upper(COALESCE(${c},'')),'[^A-Z0-9]','','g')`;
    const ctr = (await query(
      `SELECT id, code FROM products WHERE deleted_at IS NULL AND ${NS('code')} LIKE $1
        ORDER BY (${NS('code')} = $2) DESC, length(code), code LIMIT ${SEARCH_MAX}`, [n + '%', n])).rows;
    for (const r of ctr) add(r.id, { via: 'ctr', brand: 'CTR', code: r.code });
    const syd = (await query(
      `SELECT DISTINCT s.product_id, s.syd_code FROM product_syd_codes s JOIN products p ON p.id = s.product_id AND p.deleted_at IS NULL
        WHERE ${NS('s.syd_code')} = $1 LIMIT ${SEARCH_MAX}`, [n])).rows;
    for (const r of syd) add(r.product_id, { via: 'syd', brand: 'SYD', code: r.syd_code });
    if (hits.size < SEARCH_MAX) {
      const m = await bridgeCodes([raw]);
      for (const h of (m.get(n) || [])) for (const p of h.products) add(p.product_id, { via: 'xref', brand: h.brand, code: h.code });
    }
    if (hits.size < SEARCH_MAX) {
      try {
        const xr = (await query(
          `SELECT x.product_id, x.brand, x.xref_code FROM product_xref_codes x JOIN products p ON p.id = x.product_id AND p.deleted_at IS NULL
            WHERE x.norm_code = $1 LIMIT ${SEARCH_MAX}`, [n])).rows;
        for (const r of xr) add(r.product_id, { via: 'xref', brand: String(r.brand || '').toUpperCase().replace(/[0-9]+$/, ''), code: r.xref_code });
      } catch (_) { /* 0130 미적용 */ }
    }
    if (!hits.size) return { q: raw, items: [], ready: await compPriceReady(), discounts: await getCmpDiscounts(), upcoming: await upcomingChanges() };
    const ids = [...hits.keys()];
    const prods = (await query(
      `SELECT p.id, p.code, p.name, p.list_price, p.list_price_syd, p.is_active,
              (SELECT string_agg(DISTINCT s.syd_code, ' / ') FROM product_syd_codes s WHERE s.product_id = p.id
                  AND regexp_replace(upper(s.syd_code),'[^A-Z0-9]','','g') !~ '([^K]|^)IT$') AS syd_codes,   -- 1217 IT 접미사 코드는 표시 · 비교 제외
              (SELECT string_agg(a.app_text, ' // ' ORDER BY a.id) FROM (SELECT id, app_text FROM product_applications WHERE product_id = p.id ORDER BY id LIMIT 4) a) AS apps
         FROM products p WHERE p.id = ANY($1::bigint[])`, [ids])).rows;
    const ready = await compPriceReady();
    const cp = ready ? await compPricesFor(prods.map((p) => p.code), ['BAW', 'GROB']) : new Map();
    const order = new Map(ids.map((id, i) => [id, i]));
    return {
      q: raw, ready, discounts: await getCmpDiscounts(), upcoming: await upcomingChanges(),
      items: prods.sort((a, b) => order.get(Number(a.id)) - order.get(Number(b.id))).map((p) => ({
        code: p.code, name: p.name || null, active: p.is_active !== false, aplicacion: p.apps || null,
        match: hits.get(Number(p.id)), syd_codes: p.syd_codes || null,
        prices: {
          CTR: num(p.list_price), SYD: num(p.list_price_syd),
          BAW: ((cp.get(p.code) || {}).BAW || {}).price ?? null, GROB: ((cp.get(p.code) || {}).GROB || {}).price ?? null,
        },
        competitors: cp.get(p.code) || {},
      })),
    };
  });

  // 1216c · 브랜드별 할인률(회사 공통) — 누구나 읽고, 디렉터만 바꾼다. 바꾼 값은 다음에 바꿀 때까지 모두에게 그대로.
  app.get('/api/price-compare/discounts', CMP, async (req) => {
    const d = await getCmpDiscounts();
    return { ...d, can_edit: req.ctx.perm.role === 'director' };
  });
  app.put('/api/price-compare/discounts', { preHandler: [authGuard, requireDirector] }, async (req, reply) => {
    const b = req.body || {}; const vals = {};
    for (const k of DISC_BRANDS) {
      if (b[k] == null || b[k] === '') continue;
      const v = Number(b[k]);
      if (!Number.isFinite(v) || v < 0 || v > 90) return reply.code(400).send({ error: 'bad_discount', brand: k });
      vals[k] = Math.round(v * 10) / 10;
    }
    if (!Object.keys(vals).length) return reply.code(400).send({ error: 'no_values' });
    try {
      await withTx(async (c) => {
        for (const [k, v] of Object.entries(vals)) {
          await c.query(
            `INSERT INTO price_master_settings (key, num_value, updated_by, updated_at) VALUES ($1, $2, $3, now())
             ON CONFLICT (key) DO UPDATE SET num_value = EXCLUDED.num_value, updated_by = EXCLUDED.updated_by, updated_at = now()`,
            ['cmp_disc_' + k, v, req.ctx.perm.userId]);
        }
      });
    } catch (e) { return reply.code(503).send({ error: 'migration_required', detail: '서버 마이그레이션(0231) 후에 저장할 수 있습니다.' }); }
    await logEvent({ userId: req.ctx.perm.userId, action: 'update', target: 'price_compare_discounts', detail: vals });
    return { ok: true, ...(await getCmpDiscounts()), can_edit: true };
  });
}
