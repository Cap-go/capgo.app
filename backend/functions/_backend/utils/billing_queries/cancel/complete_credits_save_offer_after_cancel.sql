UPDATE public.cancel_save_offers
SET outcome = 'accepted', responded_at = COALESCE(responded_at, now())
WHERE id = :offerId::uuid AND customer_id = :customerId AND credit_grant_id IS NOT NULL AND outcome IN ('offered', 'accepting')
