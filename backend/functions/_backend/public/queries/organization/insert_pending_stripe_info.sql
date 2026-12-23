INSERT INTO public.stripe_info (customer_id, product_id, billing_account, trial_at, status, is_good_plan)
VALUES (:customerId, :productId, :billingAccount, :trialAt::timestamptz, NULL, true)
