SELECT id::text, subscription_id, offer_type, duration_months
FROM public.cancel_save_offers
WHERE customer_id = :customerId AND outcome = 'accepting' AND discount_start IS NULL AND credit_grant_id IS NULL
  AND responded_at < now() - make_interval(mins => :staleMinutes::int)
