SELECT attempt_id
FROM public.trial_activation_receipts
WHERE customer_id = :customerId AND retry_at IS NOT NULL
ORDER BY retry_at, attempt_id
LIMIT 4
