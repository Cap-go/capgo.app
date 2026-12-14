UPDATE public.cancel_save_offers
SET reason = :reason, monthly_amount = :monthlyAmount, currency = :currency, credits = :credits::nullable(numeric)
WHERE id = (
  SELECT id FROM public.cancel_save_offers
  WHERE customer_id = :customerId AND subscription_id = :subscriptionId AND outcome = 'offered' AND offer_type = :offerType
    AND COALESCE(coupon_id, '') = COALESCE(:couponId::nullable(text), '')
    AND created_at > now() - make_interval(hours => :reuseHours::int)
  ORDER BY created_at DESC LIMIT 1
)
  AND outcome = 'offered'
RETURNING id::text, subscription_id, reason, offer_type, monthly_amount, currency, coupon_id, percent_off, duration_months, credits
