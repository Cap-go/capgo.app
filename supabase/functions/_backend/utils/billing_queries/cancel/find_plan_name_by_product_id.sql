WITH input AS (
  SELECT :productId::text AS product_id
)
SELECT p.name
FROM public.plans p
CROSS JOIN input
WHERE p.stripe_id = input.product_id OR p.stripe_id_us = input.product_id
LIMIT 1
