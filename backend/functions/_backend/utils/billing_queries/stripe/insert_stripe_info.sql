INSERT INTO public.stripe_info (product_id, customer_id, trial_at, billing_account)
VALUES (:productId, :customerId, :trialAt::timestamptz, :billingAccount)
