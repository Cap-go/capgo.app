WITH input AS (
  SELECT :productIds::text[] AS product_ids
)
SELECT p.price_m, p.price_amounts, p.regional_price_ids
FROM public.plans p
CROSS JOIN input
WHERE p.stripe_id = ANY(input.product_ids) OR p.stripe_id_us = ANY(input.product_ids)
ORDER BY p.price_m DESC
LIMIT 1
