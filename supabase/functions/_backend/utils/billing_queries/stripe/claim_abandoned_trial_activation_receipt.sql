UPDATE public.trial_activation_receipts
SET retry_at = pg_catalog.now() + interval '15 minutes'
WHERE attempt_id = :attemptId::uuid AND customer_id = :customerId AND (NOT committed OR deleted_at IS NOT NULL)
RETURNING deleted_at, billing_account
