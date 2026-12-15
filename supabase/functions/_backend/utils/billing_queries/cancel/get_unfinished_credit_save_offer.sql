SELECT id::text, subscription_id, reason, offer_type, monthly_amount, currency, coupon_id, percent_off, duration_months, credits
FROM public.cancel_save_offers
WHERE customer_id = :customerId AND subscription_id = :subscriptionId AND credit_grant_id IS NOT NULL
  AND outcome IN ('offered', 'accepting')
ORDER BY created_at DESC
LIMIT 1
