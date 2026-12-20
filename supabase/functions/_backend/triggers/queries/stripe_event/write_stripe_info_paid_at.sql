WITH input AS (
  SELECT :occurredAt::timestamptz AS occurred_at
)
UPDATE public.stripe_info
SET paid_at = LEAST(COALESCE(paid_at, input.occurred_at), input.occurred_at)
FROM input
WHERE customer_id = :customerId
