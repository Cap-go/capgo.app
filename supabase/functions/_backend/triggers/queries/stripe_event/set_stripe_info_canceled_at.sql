UPDATE public.stripe_info
SET canceled_at = :canceledAt
WHERE customer_id = :customerId
