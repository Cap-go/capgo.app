SELECT status, past_due_at, subscription_id, subscription_anchor_end
FROM public.stripe_info
WHERE customer_id = :customerId
LIMIT 2
