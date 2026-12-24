UPDATE public.cancel_save_offers
SET outcome = 'declined', responded_at = COALESCE(responded_at, now())
WHERE id = :offerId::uuid AND customer_id = :customerId AND outcome = 'offered'
