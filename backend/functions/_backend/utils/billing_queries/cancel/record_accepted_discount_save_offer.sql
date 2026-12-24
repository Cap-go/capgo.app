UPDATE public.cancel_save_offers
SET outcome = 'accepted', responded_at = COALESCE(responded_at, now()), discount_start = :discountStart::timestamptz, discount_end = :discountEnd::timestamptz
WHERE id = :offerId::uuid AND customer_id = :customerId AND outcome IN ('offered', 'accepting', 'accepted')
RETURNING 1 AS ok
