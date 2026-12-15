SELECT attempt_id, committed AND deleted_at IS NULL AS committed
FROM public.trial_activation_receipts
WHERE customer_id = :customerId AND attempt_id = ANY(:attemptIds::uuid[])
