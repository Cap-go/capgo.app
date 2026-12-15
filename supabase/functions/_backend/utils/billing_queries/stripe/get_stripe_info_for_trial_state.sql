SELECT product_id, trial_at, status, subscription_id
FROM public.stripe_info
WHERE customer_id = :customerId
LIMIT 2
