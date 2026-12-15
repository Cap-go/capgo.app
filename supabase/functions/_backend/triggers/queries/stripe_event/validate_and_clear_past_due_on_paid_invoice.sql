WITH input AS (
  SELECT :occurredAt::timestamptz AS occurred_at
)
UPDATE public.stripe_info
SET past_due_at = CASE
    WHEN status = 'succeeded' AND past_due_at IS NOT NULL AND past_due_at <= input.occurred_at THEN NULL
    ELSE past_due_at
  END,
  last_stripe_event_at = CASE
    WHEN status = 'succeeded' AND past_due_at IS NOT NULL AND past_due_at <= input.occurred_at
      THEN GREATEST(COALESCE(last_stripe_event_at, input.occurred_at), input.occurred_at)
    ELSE last_stripe_event_at
  END
FROM input
WHERE customer_id = :customerId
  AND subscription_id = :subscriptionId
  AND (
    (status = 'succeeded' AND (past_due_at IS NULL OR past_due_at <= input.occurred_at) AND (:needsRecoveryValidation::boolean OR past_due_at IS NOT NULL))
    OR status = 'failed'
  )
RETURNING status
