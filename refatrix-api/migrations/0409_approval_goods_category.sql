-- 0409 · 전자결재 「물품구매비용」 카테고리 (디렉터 2026-12-21)
--   재무 과목 5010 에 연결. 작성할 때 5030·5040 처럼 수입 인보이스를 고른다(코드: approvalCostLink.js).
--   같은 이름이 이미 있으면 과목이 비어 있을 때만 5010 으로 채우고, 5010 에 연결된 카테고리가 이미 있으면 새로 만들지 않는다. 재실행 안전.
UPDATE approval_categories SET fin_category_code = '5010'
 WHERE name = '물품구매비용' AND fin_category_code IS NULL
   AND EXISTS (SELECT 1 FROM categories WHERE code = '5010');

INSERT INTO approval_categories (name, fin_category_code, active, sort_order)
SELECT '물품구매비용', '5010', true, COALESCE((SELECT MAX(sort_order) FROM approval_categories), 0) + 10
 WHERE EXISTS (SELECT 1 FROM categories WHERE code = '5010')
   AND NOT EXISTS (SELECT 1 FROM approval_categories WHERE name = '물품구매비용' OR fin_category_code = '5010');
