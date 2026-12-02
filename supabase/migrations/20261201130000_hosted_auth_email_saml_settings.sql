-- Two more switches for scripts/hosted-auth-signups.ts, run by the production
-- deploy (job sync_hosted_auth_signups). Through the Management API they control,
-- on the hosted Supabase Auth:
--   SUPABASE_HOSTED_GOTRUE_EMAIL_PROVIDER_ENABLED  the Email provider (external_email_enabled)
--   SUPABASE_HOSTED_GOTRUE_SAML_ENABLED            SAML (saml_enabled)
-- Same values as SUPABASE_HOSTED_GOTRUE_NEW_SIGNUPS_ENABLED:
--   skip_dont_read  not read from the Management API
--   skip            report the current value, change nothing
--   true            turn it on, if it is off
--   false           turn it off, if it is on
-- Default 'skip': read-only. An existing value is kept.
INSERT INTO private.settings (name, value)
VALUES
  ('SUPABASE_HOSTED_GOTRUE_EMAIL_PROVIDER_ENABLED', 'skip'),
  ('SUPABASE_HOSTED_GOTRUE_SAML_ENABLED', 'skip')
ON CONFLICT (name) DO NOTHING;
