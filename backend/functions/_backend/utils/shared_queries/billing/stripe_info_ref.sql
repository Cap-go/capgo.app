SELECT id, customer_id, subscription_id, product_id, price_id, status, is_good_plan, is_above_plan, billing_account,
  billing_currency, customer_country, trial_at, paid_at, canceled_at, upgraded_at, past_due_at, last_stripe_event_at,
  subscription_anchor_start, subscription_anchor_end, mau_exceeded, storage_exceeded, bandwidth_exceeded,
  build_time_exceeded, terminal_time_exceeded, plan_usage, extra_mau, created_at, updated_at
FROM public.stripe_info
