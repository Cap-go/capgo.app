SELECT id, name, created_by, created_at, management_email, customer_id, has_usage_credits, auto_top_up_enabled,
  auto_top_up_threshold, auto_top_up_monthly_limit, auto_top_up_last_attempt_at, stats_updated_at, last_stats_updated_at,
  stats_refresh_requested_at, enforcing_2fa, enforce_hashed_api_keys, require_apikey_expiration, max_apikey_expiration_days,
  enforce_encrypted_bundles, password_policy_config
FROM public.orgs
