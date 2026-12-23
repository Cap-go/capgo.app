UPDATE public.stripe_info
SET storage_exceeded = :disabled
WHERE customer_id = :customerId
RETURNING customer_id
