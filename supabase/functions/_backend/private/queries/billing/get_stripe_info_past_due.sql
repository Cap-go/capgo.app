SELECT status, past_due_at, billing_account
FROM public.stripe_info
WHERE customer_id = :customerId
