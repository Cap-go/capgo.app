UPDATE public.cancel_save_offers
SET outcome = 'offered', responded_at = NULL
WHERE id = :offerId::uuid AND customer_id = :customerId AND outcome = 'accepting' AND credit_grant_id IS NULL
