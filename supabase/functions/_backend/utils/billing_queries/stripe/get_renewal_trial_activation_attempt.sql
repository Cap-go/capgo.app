SELECT r.attempt_id
FROM public.trial_activation_receipts r
JOIN public.stripe_info s ON s.customer_id = r.customer_id
WHERE r.customer_id = :customerId AND r.committed AND r.deleted_at IS NULL AND s.paid_at IS NULL AND s.subscription_id IS NULL
LIMIT 2
