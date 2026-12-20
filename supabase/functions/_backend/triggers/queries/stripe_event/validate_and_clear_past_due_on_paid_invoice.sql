WITH input AS (
  SELECT :occurredAt::timestamptz AS occurred_at
),
prior AS (
  SELECT target.customer_id,
    (target.status = 'succeeded' AND target.past_due_at IS NOT NULL AND target.past_due_at <= input.occurred_at) AS cleared_past_due
  FROM public.stripe_info AS target, input
  WHERE target.customer_id = :customerId
    AND target.subscription_id = :subscriptionId
    AND (
      (target.status = 'succeeded' AND (target.past_due_at IS NULL OR target.past_due_at <= input.occurred_at) AND (:needsRecoveryValidation::boolean OR target.past_due_at IS NOT NULL))
      OR target.status = 'failed'
    )
  FOR UPDATE OF target
)
UPDATE public.stripe_info AS si
SET past_due_at = CASE
    WHEN prior.cleared_past_due THEN NULL
    ELSE si.past_due_at
  END,
  is_good_plan = CASE
    WHEN prior.cleared_past_due THEN true
    ELSE si.is_good_plan
  END,
  mau_exceeded = CASE
    WHEN prior.cleared_past_due THEN false
    ELSE si.mau_exceeded
  END,
  storage_exceeded = CASE
    WHEN prior.cleared_past_due THEN false
    ELSE si.storage_exceeded
  END,
  bandwidth_exceeded = CASE
    WHEN prior.cleared_past_due THEN false
    ELSE si.bandwidth_exceeded
  END,
  build_time_exceeded = CASE
    WHEN prior.cleared_past_due THEN false
    ELSE si.build_time_exceeded
  END,
  terminal_time_exceeded = CASE
    WHEN prior.cleared_past_due THEN false
    ELSE si.terminal_time_exceeded
  END,
  last_stripe_event_at = CASE
    WHEN prior.cleared_past_due
      THEN GREATEST(COALESCE(last_stripe_event_at, input.occurred_at), input.occurred_at)
    ELSE si.last_stripe_event_at
  END
FROM input, prior
WHERE si.customer_id = prior.customer_id
RETURNING si.status, prior.cleared_past_due
