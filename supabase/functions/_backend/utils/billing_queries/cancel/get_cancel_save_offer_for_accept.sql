SELECT id::text, subscription_id, reason, offer_type, monthly_amount, currency, coupon_id, percent_off, duration_months, credits,
  org_id::text, outcome, credit_grant_id::text,
  to_char(discount_end AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS discount_end
FROM public.cancel_save_offers
WHERE id = :offerId::uuid AND customer_id = :customerId
