UPDATE public.cancel_save_offers
SET outcome = 'accepted', discount_start = :discountStart::timestamptz, discount_end = :discountEnd::timestamptz
WHERE id = :offerId::uuid AND outcome = 'accepting' AND discount_start IS NULL
