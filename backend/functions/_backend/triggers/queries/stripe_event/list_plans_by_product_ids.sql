WITH input AS (
  SELECT :productIds::varchar[] AS product_ids
)
SELECT p.name, p.stripe_id, p.stripe_id_us, p.price_y_id, p.price_y_id_us, p.alt_price_y_ids
FROM input
CROSS JOIN public.plans p
WHERE p.stripe_id = ANY(input.product_ids) OR p.stripe_id_us = ANY(input.product_ids)
