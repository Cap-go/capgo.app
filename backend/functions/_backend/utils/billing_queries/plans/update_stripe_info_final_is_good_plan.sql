WITH input AS (
  SELECT :isGoodPlan::boolean AS is_good_plan
)
UPDATE public.stripe_info AS si
SET is_good_plan = input.is_good_plan
FROM input
WHERE si.customer_id = :customerId
  AND si.product_id IS NOT DISTINCT FROM :productId::nullable(text)
  AND si.price_id IS NOT DISTINCT FROM :priceId::nullable(text)
  AND si.is_good_plan IS DISTINCT FROM input.is_good_plan
