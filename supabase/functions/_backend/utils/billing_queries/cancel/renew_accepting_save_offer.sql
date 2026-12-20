UPDATE public.cancel_save_offers
SET responded_at = now()
WHERE id = :offerId::uuid AND customer_id = :customerId AND outcome = 'accepting'
RETURNING 1 AS ok
