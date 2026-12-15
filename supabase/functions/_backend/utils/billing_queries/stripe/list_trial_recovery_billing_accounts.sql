WITH input AS (
  SELECT :customerId::text AS customer_id
)
SELECT r.billing_account
FROM public.trial_schedule_recovery r
CROSS JOIN input
WHERE r.customer_id = input.customer_id
UNION
SELECT t.billing_account
FROM public.trial_activation_receipts t
CROSS JOIN input
WHERE t.customer_id = input.customer_id AND t.retry_at IS NOT NULL
