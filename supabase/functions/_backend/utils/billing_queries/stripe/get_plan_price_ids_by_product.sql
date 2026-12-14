WITH input AS (
  SELECT :productId::text AS product_id
)
SELECT p.price_m_id, p.price_y_id, p.price_m_id_us, p.price_y_id_us, p.stripe_id, p.stripe_id_us, p.regional_price_ids
FROM public.plans p
CROSS JOIN input
WHERE p.stripe_id = input.product_id OR p.stripe_id_us = input.product_id
LIMIT 2
