INSERT INTO public.cancel_save_offers
  (org_id, customer_id, subscription_id, billing_account, reason, monthly_amount, currency, offer_type, coupon_id, percent_off, duration_months, credits)
VALUES (:orgId::uuid, :customerId, :subscriptionId, :billingAccount, :reason, :monthlyAmount, :currency, :offerType, :couponId::nullable(text), :percentOff::nullable(int4), :durationMonths::nullable(int4), :credits::nullable(numeric))
RETURNING id::text, subscription_id, reason, offer_type, monthly_amount, currency, coupon_id, percent_off, duration_months, credits
