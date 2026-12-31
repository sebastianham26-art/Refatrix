// =====================================================================
// Refatrix ERP · quotePromo.js  (0414 · 2026-12-31)
//   판촉물(promocional 머천다이즈) 견적의 공용 규칙.
//
//   디렉터 요구: 판촉물도 고객별 포장·기록·재고 차감이 필요하지만 매출은 아니다 —
//   견적 단계에서 체크해 매출내역·수금 절차에 섞이지 않게 한다.
//
//   · 판촉물 견적에는 PRO… 품목만 담는다(부품까지 열면 판매용 재고가 매출 없이 나간다).
//   · 단가는 전부 0. 부족분·개발요청·영업 단계·WhatsApp 알림·견적 집계에 들어가지 않는다.
//   · 매출 전환 대신 「판촉 출고 확정」(promoQuoteRoutes) — 인보이스를 **만들지 않는다**.
//   · 0414 마이그레이션 전에는 기능만 쉬고 나머지는 예전처럼 돈다.
// =====================================================================
import { query } from './db.js';
import { isPromoCode } from './noPrice.js';

/** 집계에서 판촉물 견적을 빼는 조건. to_jsonb 로 읽어 0414 전이어도 쿼리가 깨지지 않는다. */
export const notPromoSql = (a = 'q') => `COALESCE((to_jsonb(${a})->>'is_promo')::boolean, false) = false`;
export const isPromoSel = (a = 'q') => `COALESCE((to_jsonb(${a})->>'is_promo')::boolean, false)`;

let ready = false; let probedAt = 0;
export async function promoReady() {
  if (ready) return true;
  if (Date.now() - probedAt < 5000) return false;
  probedAt = Date.now();
  try {
    ready = (await query(
      `SELECT 1 FROM information_schema.columns
        WHERE table_schema=current_schema() AND table_name='quotes' AND column_name='is_promo'`)).rows.length > 0;
  } catch (_) { ready = false; }
  return ready;
}

/** 판촉물 견적에 담을 수 없는 줄(미등록·다중매칭·PRO 가 아닌 제품) → 코드 목록 */
export function promoBadCodes(lines) {
  return (lines || [])
    .filter((l) => !l.product_id || !isPromoCode(l.ctr_code))
    .map((l) => l.ctr_code || l.input_code || '—');
}

/** 저장용 줄의 금액을 전부 0으로 */
export function zeroPromoLines(lines) {
  return (lines || []).map((l) => ({ ...l, list_price: 0, discount_rate: 0, final_price: 0, line_subtotal: 0, line_iva: 0, line_total: 0 }));
}

export const PROMO_ONLY_NOTE = '판촉물 견적에는 PRO 로 시작하는 판촉물만 담을 수 있습니다. 부품은 일반 견적으로 작성하세요. · Solo artículos promocionales (PRO…).';
export const PROMO_MIGRATION_NOTE = '판촉물 기능은 서버 마이그레이션(0414) 후에 쓸 수 있습니다. Railway 콘솔에서 npm run migrate 를 실행하세요.';

export class PromoError extends Error {
  constructor(status, body) { super(body.error); this.promo = { status, body }; }
}
/** 견적 저장 경로(작성·수정·복제)가 함께 쓰는 관문 — 규칙 위반이면 던진다(트랜잭션 취소). */
export function preparePromoLines(lines) {
  const bad = promoBadCodes(lines);
  if (!lines.length) throw new PromoError(400, { error: 'promo_no_lines', note: '판촉물 품목을 한 줄 이상 넣으세요.' });
  if (bad.length) throw new PromoError(400, { error: 'promo_only_pro', codes: bad, note: `${PROMO_ONLY_NOTE} [ ${bad.join(', ')} ]` });
  return zeroPromoLines(lines);
}
/** 라우트의 catch 에서: 판촉 규칙 위반이면 응답, 아니면 그대로 던진다 */
export function promoFail(reply, e) {
  if (e && e.promo) return reply.code(e.promo.status).send(e.promo.body);
  throw e;
}
