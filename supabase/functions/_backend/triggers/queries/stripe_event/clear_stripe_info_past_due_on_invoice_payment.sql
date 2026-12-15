WITH input AS (
  SELECT :occurredAt::timestamptz AS occurred_at
)
UPDATE public.stripe_info
SET past_due_at = NULL,
  is_good_plan = true,
  mau_exceeded = false,
  storage_exceeded = false,
  bandwidth_exceeded = false,
  build_time_exceeded = false,
  terminal_time_exceeded = false,
  last_stripe_event_at = GREATEST(COALESCE(last_stripe_event_at, input.occurred_at), input.occurred_at)
FROM input
WHERE customer_id = :customerId
