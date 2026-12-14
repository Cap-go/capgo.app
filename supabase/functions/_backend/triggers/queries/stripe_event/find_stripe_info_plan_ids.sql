SELECT price_id, product_id
FROM public.stripe_info
WHERE customer_id = :customerId
LIMIT 2
