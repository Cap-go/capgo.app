WITH input AS (
  SELECT :productId::text AS product_id
)
SELECT p.price_m_id, p.price_m_id_us, p.credit_id
FROM public.plans p
CROSS JOIN input
WHERE p.credit_id = input.product_id OR p.credit_id_us = input.product_id
ORDER BY p.price_m ASC
LIMIT 1
