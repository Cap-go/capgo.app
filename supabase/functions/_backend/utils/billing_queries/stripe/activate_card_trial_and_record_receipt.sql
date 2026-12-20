WITH input AS (
  SELECT
    :customerId::text AS customer_id,
    :orgId::uuid AS org_id,
    :attemptId::uuid AS attempt_id
), activated AS (
  UPDATE public.stripe_info s
  SET product_id = :productId, trial_at = :trialStart::timestamptz, canceled_at = NULL, status = NULL, is_good_plan = true
  FROM public.orgs o, input
  WHERE s.customer_id = input.customer_id
    AND o.id = input.org_id
    AND o.customer_id = s.customer_id
    AND s.paid_at IS NULL
    AND s.subscription_id IS NULL
    AND s.status IS DISTINCT FROM 'deleted'
    AND s.status IS DISTINCT FROM 'succeeded'
    AND (s.canceled_at IS NULL OR (s.status = 'canceled' AND s.canceled_at = s.trial_at))
    AND (ABS(EXTRACT(EPOCH FROM (s.trial_at - o.created_at))) <= 300
      OR (o.created_by = :createdBy::nullable(uuid) AND s.trial_at = :expectedTrialAt::nullable(timestamptz) AND s.trial_at > o.created_at + interval '5 minutes'
        AND s.trial_at BETWEEN s.created_at - interval '5 minutes' AND s.created_at))
    AND EXISTS (SELECT 1 FROM public.trial_schedule_recovery WHERE customer_id = input.customer_id AND attempt_id = input.attempt_id FOR UPDATE)
  RETURNING s.customer_id
), receipt AS (
  INSERT INTO public.trial_activation_receipts (customer_id, attempt_id, billing_account, org_id)
  SELECT activated.customer_id, input.attempt_id, :billingAccount, input.org_id
  FROM activated
  CROSS JOIN input
  RETURNING customer_id
)
UPDATE public.trial_schedule_recovery r
SET activation = :activation::jsonb
FROM receipt
WHERE r.customer_id = receipt.customer_id
RETURNING r.customer_id
