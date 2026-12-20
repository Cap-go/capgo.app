UPDATE public.stripe_info
SET canceled_at = NULL
WHERE customer_id = :customerId
