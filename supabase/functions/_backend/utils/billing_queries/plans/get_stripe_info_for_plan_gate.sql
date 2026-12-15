SELECT status, is_good_plan, product_id, subscription_id, past_due_at, billing_account
FROM public.stripe_info
WHERE customer_id = :customerId
LIMIT 2
