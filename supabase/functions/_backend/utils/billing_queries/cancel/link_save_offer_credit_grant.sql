UPDATE public.cancel_save_offers
SET credit_grant_id = :grantId::uuid
WHERE id = :offerId::uuid
