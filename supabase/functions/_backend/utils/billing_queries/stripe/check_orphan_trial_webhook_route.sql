WITH input AS (
  SELECT
    :attemptId::uuid AS attempt_id,
    :customerId::text AS customer_id,
    :billingAccount::text AS billing_account
)
SELECT 1 AS found
FROM public.trial_schedule_recovery r
CROSS JOIN input
WHERE r.attempt_id = input.attempt_id AND r.customer_id = input.customer_id AND r.billing_account = input.billing_account
UNION ALL
SELECT 1 AS found
FROM public.trial_activation_receipts t
CROSS JOIN input
WHERE t.attempt_id = input.attempt_id AND t.customer_id = input.customer_id AND t.billing_account = input.billing_account
  AND (NOT t.committed OR t.deleted_at IS NOT NULL)
