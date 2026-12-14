SELECT subscription_id, status
FROM public.stripe_info
WHERE customer_id = :customerId
LIMIT 2
