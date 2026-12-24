SELECT 1 AS found
FROM public.orgs o
JOIN public.trial_activation_receipts r ON r.customer_id = o.customer_id AND r.committed
WHERE o.created_by = :userId::uuid
LIMIT 1
