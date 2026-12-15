UPDATE public.cancel_save_offers
SET outcome = 'offered', responded_at = NULL
WHERE id = ANY(:offerIds::uuid[]) AND outcome = 'accepting' AND discount_start IS NULL AND credit_grant_id IS NULL
  AND responded_at < now() - make_interval(mins => :staleMinutes::int)
