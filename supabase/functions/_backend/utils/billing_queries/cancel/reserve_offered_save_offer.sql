UPDATE public.cancel_save_offers
SET outcome = 'accepting', responded_at = now()
WHERE id = :offerId::uuid AND customer_id = :customerId AND outcome = 'offered'
