-- =====================================================================
-- baw_existing_count.sql — 2026-12-14 · [REFATRIX-BAW-COLUMN] 4번 「이미 ERP 에 있는 BAW 정보」 건수 (읽기 전용 · 아무것도 바꾸지 않음)
--   Railway › Postgres › Query 에 그대로 붙여넣어 실행 → 결과 표를 플랫폼에 회신
--   ① 제품 교차참조 product_xref_codes(brand BAW)   : CTR 에 직접 연결된 BAW — 옮겨 담기 대상(제안)
--   ② 크로스레퍼런스 마스터(활성 판) BAW             : BAW → 같은 행 SYD → ERP SYD → CTR 로 추정 연결 — 옮기지 않음(참고)
--   ③ 새 baw 칸(0385) 현재 상태
-- =====================================================================
SELECT '① product_xref_codes BAW' AS src,
       count(*)::int AS rows, count(DISTINCT x.product_id)::int AS ctr, count(DISTINCT x.norm_code)::int AS baw_codes,
       count(DISTINCT x.product_id) FILTER (WHERE btrim(COALESCE(p.baw,'')) = '')::int AS ctr_baw_empty
  FROM product_xref_codes x JOIN products p ON p.id = x.product_id AND p.deleted_at IS NULL
 WHERE upper(btrim(COALESCE(x.brand,''))) = 'BAW'
UNION ALL
SELECT '② xref_master BAW (활성 판 · SYD 로 CTR 연결되는 것)',
       count(*)::int, count(DISTINCT s.product_id)::int, count(DISTINCT b.norm_code)::int, NULL
  FROM xref_master_versions v
  JOIN xref_master_codes b ON b.version_id = v.id AND b.brand = 'BAW'
  JOIN xref_master_codes y ON y.version_id = v.id AND y.row_no = b.row_no AND y.brand = 'SYD'
  JOIN product_syd_codes s ON regexp_replace(upper(s.syd_code), '[^A-Z0-9]', '', 'g') = y.norm_code
  JOIN products p ON p.id = s.product_id AND p.deleted_at IS NULL
 WHERE v.is_active
UNION ALL
SELECT '② xref_master BAW (활성 판 · 전체 코드)', count(*)::int, NULL, count(DISTINCT b.norm_code)::int, NULL
  FROM xref_master_versions v JOIN xref_master_codes b ON b.version_id = v.id AND b.brand = 'BAW'
 WHERE v.is_active
UNION ALL
SELECT '③ products.baw (새 칸 · 채워진 CTR)', count(*)::int, count(*)::int, NULL, NULL
  FROM products p WHERE p.deleted_at IS NULL AND btrim(COALESCE(p.baw,'')) <> '';
