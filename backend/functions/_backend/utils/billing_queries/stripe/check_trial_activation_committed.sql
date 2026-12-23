SELECT 1 AS found
FROM public.trial_activation_receipts
WHERE attempt_id = :attemptId::uuid AND customer_id = :customerId AND committed AND deleted_at IS NULL
