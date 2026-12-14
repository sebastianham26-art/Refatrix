// =====================================================================
// Refatrix ERP · bawCodes.js — 제품(CTR) BAW 코드 칸 (0385 · 2026-12-14)
//
//   products.baw (원문 · ' // ' 구분) + product_baw_codes (색인 · baw_norm)
//   규칙은 SYD(scode · product_syd_codes)와 같다: 원문을 고치면 색인을 지우고 다시 넣는다.
//
//   쓰는 곳: 플랫폼 카탈로그 확정(pfCatalog.confirmItem) · 신규 CTR(pfCatalogCreate) · ERP 제품 수정(productRoutes)
//            견적 코드 해석(quoteBuild.resolveCode) · 제품 검색 · 제품찾기(finder) · 개발요청 자동 매칭(devMatchSweep)
//
//   반쪽배포 안전장치(oeCodes.oeReady 와 같은 방식): 0385 전에는 BAW 기능만 쉬고 나머지는 예전처럼 돈다.
//   긍정은 영구 캐시, 부정은 30초마다 다시 본다.
// =====================================================================
import { query } from './db.js';

/** 매칭 키 — 대문자 + 영숫자만. 'ba-582 e' → 'BA582E' */
export const normBaw = (s) => String(s == null ? '' : s).toUpperCase().replace(/[^A-Z0-9]/g, '');

/** 원문 → 코드 목록(표시 모양 · 중복 제거). 구분: '//' · 줄바꿈 · ';' · ','. 코드 안의 하이픈 · 공백은 그대로 둔다(대문자로). */
export function splitBaw(raw) {
  if (raw == null) return [];
  const out = []; const seen = new Set();
  for (const part of String(raw).split(/\/\/|\r?\n|;|,/)) {
    const t = part.replace(/\s+/g, ' ').trim().toUpperCase();
    const n = normBaw(t);
    if (!n || seen.has(n)) continue;
    seen.add(n); out.push(t);
  }
  return out;
}

/** 저장 모양 — 'BA582 // BA582E'. 없으면 ''. */
export const formatBaw = (raw) => splitBaw(raw).join(' // ');

let readyFlag = false; let probeAt = 0;
export async function bawReady(exec = query) {
  if (readyFlag) return true;
  if (Date.now() - probeAt < 30000) return false;
  probeAt = Date.now();
  try {
    const r = await exec(
      `SELECT to_regclass('public.product_baw_codes') IS NOT NULL AS t,
              EXISTS (SELECT 1 FROM information_schema.columns
                       WHERE table_schema = 'public' AND table_name = 'products' AND column_name = 'baw') AS c`);
    readyFlag = !!(r.rows[0] && r.rows[0].t && r.rows[0].c);
  } catch (_) { readyFlag = false; }
  return readyFlag;
}
/** 지금 알고 있는 상태(조회하지 않음) — SQL 조각을 동기로 만들 때. */
export const bawReadyCached = () => readyFlag;
export function setBawReady(v) { readyFlag = !!v; probeAt = Date.now(); }

/** 색인 다시 쓰기 — c 는 트랜잭션 클라이언트(또는 query 를 가진 것). */
export async function syncBaw(c, productId, raw) {
  const pid = Number(productId);
  await c.query(`DELETE FROM product_baw_codes WHERE product_id = $1`, [pid]);
  for (const code of splitBaw(raw)) {
    await c.query(
      `INSERT INTO product_baw_codes (product_id, baw_code, baw_norm) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
      [pid, code, normBaw(code)]);
  }
}

/** BAW 코드 → 그 BAW 가 붙은 제품(삭제 제외). 정확일치(정규화). */
export async function productsByBaw(code, exec = query) {
  const n = normBaw(code);
  if (!n || !(await bawReady(exec))) return [];
  return (await exec(
    `SELECT p.id, p.code, p.name, p.app, p.list_price, p.is_active, b.baw_code
       FROM product_baw_codes b JOIN products p ON p.id = b.product_id AND p.deleted_at IS NULL
      WHERE b.baw_norm = $1 ORDER BY p.code`, [n])).rows;
}
