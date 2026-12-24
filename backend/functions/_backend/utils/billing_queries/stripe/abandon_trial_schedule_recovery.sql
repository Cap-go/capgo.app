WITH abandoned AS (
  DELETE FROM public.trial_schedule_recovery
  WHERE customer_id = :customerId
    AND attempt_id = :attemptId::uuid
    AND activation IS NULL
    AND (NOT :noOrphans::boolean OR verify_empty_after <= pg_catalog.now())
  RETURNING customer_id, attempt_id, billing_account
)
INSERT INTO public.trial_activation_receipts (customer_id, attempt_id, billing_account, committed)
SELECT customer_id, attempt_id, billing_account, false FROM abandoned
