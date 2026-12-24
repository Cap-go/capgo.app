SELECT 1 AS found
FROM public.cancel_save_offers
WHERE customer_id = :customerId AND outcome IN ('accepting', 'accepted')
LIMIT 1
