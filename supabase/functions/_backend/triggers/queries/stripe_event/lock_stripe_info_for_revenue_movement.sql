SELECT last_stripe_event_at, past_due_at, status, paid_at, subscription_anchor_end, subscription_id
FROM public.stripe_info
WHERE customer_id = :customerId
FOR UPDATE
