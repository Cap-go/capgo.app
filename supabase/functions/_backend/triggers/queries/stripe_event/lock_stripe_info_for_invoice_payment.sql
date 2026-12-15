SELECT last_stripe_event_at, past_due_at, status, subscription_id, price_id, paid_at
FROM public.stripe_info
WHERE customer_id = :customerId
FOR UPDATE
