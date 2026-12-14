-- =====================================================================
-- baw_backfill_from_xref.sql — 2026-12-14 · [REFATRIX-BAW-COLUMN] 4번 옮겨 담기 (제안 · 승인 전 실행 금지)
--   대상: product_xref_codes 의 brand BAW(= CTR 에 직접 붙은 BAW) → products.baw + product_baw_codes
--   규칙: · baw 칸이 **비어 있는** CTR 만 채운다(플랫폼 · ERP 에서 이미 넣은 값은 건드리지 않음)
--         · 코드는 대문자 · 정규화 중복 제거 · ' // ' 로 이음
--         · 제품 이력 1건씩(source 'baw_backfill' · from '' → to …) — ERP 제품 이력 화면에 보인다
--         · product_xref_codes 는 그대로 둔다(지우지 않음)
--         · 크로스레퍼런스 마스터(SYD 경유 추정)는 옮기지 않는다 — 플랫폼 BAW 카탈로그가 baw_xref 로 보고 판정
--   실행 전: baw_existing_count.sql ① 의 ctr_baw_empty 건수를 플랫폼에 알리고 승인 받기
--   실행: Railway › Postgres › Query 에 전체 붙여넣기(한 트랜잭션). 마지막 SELECT 가 옮긴 건수.
--   CRM 전송: 이 스크립트는 CRM 에 보내지 않는다(BAW 는 CRM 칸이 아님).
-- =====================================================================
BEGIN;
CREATE TEMP TABLE _baw_fill ON COMMIT DROP AS
SELECT p.id AS product_id, p.code,
       string_agg(t.code, ' // ' ORDER BY t.first_id) AS baw
  FROM products p
  JOIN (SELECT DISTINCT ON (x.product_id, x.norm_code) x.product_id, x.norm_code, upper(btrim(x.xref_code)) AS code, x.id AS first_id
          FROM product_xref_codes x
         WHERE upper(btrim(COALESCE(x.brand,''))) = 'BAW' AND x.norm_code <> ''
         ORDER BY x.product_id, x.norm_code, x.id) t ON t.product_id = p.id
 WHERE p.deleted_at IS NULL AND btrim(COALESCE(p.baw,'')) = ''
 GROUP BY p.id, p.code;

UPDATE products p SET baw = f.baw, updated_by = NULL FROM _baw_fill f WHERE p.id = f.product_id;

INSERT INTO product_baw_codes (product_id, baw_code, baw_norm)
SELECT DISTINCT ON (x.product_id, x.norm_code) x.product_id, upper(btrim(x.xref_code)), x.norm_code
  FROM product_xref_codes x JOIN _baw_fill f ON f.product_id = x.product_id
 WHERE upper(btrim(COALESCE(x.brand,''))) = 'BAW' AND x.norm_code <> ''
 ORDER BY x.product_id, x.norm_code, x.id
ON CONFLICT DO NOTHING;

INSERT INTO product_change_log (product_id, code, action, source, changes, changed_by)
SELECT f.product_id, f.code, 'update', 'baw_backfill',
       jsonb_build_object('baw', jsonb_build_object('from', '', 'to', f.baw),
                          '_note', jsonb_build_object('from', NULL, 'to', '교차참조(product_xref_codes) BAW → BAW 칸 옮겨 담기 2026-12-14')),
       NULL
  FROM _baw_fill f;

SELECT count(*)::int AS ctr_filled, sum(array_length(string_to_array(baw, ' // '), 1))::int AS baw_codes FROM _baw_fill;
COMMIT;
