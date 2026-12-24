SELECT id, name, created_by, created_at, updated_at, logo, management_email, customer_id, website, email_preferences,
  enforcing_2fa, enforce_hashed_api_keys, require_apikey_expiration, max_apikey_expiration_days, enforce_encrypted_bundles,
  required_encryption_key, password_policy_config, signup_plugin, default_channels_enabled, support_channel_type,
  support_channel_url, support_channel_set_at
FROM public.orgs
