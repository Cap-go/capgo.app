UPDATE public.stripe_info
SET mau_exceeded = :disabled
WHERE customer_id = :customerId
RETURNING customer_id
