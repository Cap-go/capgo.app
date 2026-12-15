WITH input AS (
  SELECT :occurredAt::timestamptz AS occurred_at
)
UPDATE public.stripe_info
SET past_due_at = NULL,
  last_stripe_event_at = GREATEST(COALESCE(last_stripe_event_at, input.occurred_at), input.occurred_at)
FROM input
WHERE customer_id = :customerId
