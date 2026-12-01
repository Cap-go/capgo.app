-- Switch for scripts/hosted-auth-signups.ts, run by the production deploy
-- (job sync_hosted_auth_signups). It controls new sign-ups on the hosted
-- Supabase Auth through the Management API:
--   skip_dont_read  no Management API call at all
--   skip            report the token's role and the current value, change nothing
--   true            turn sign-ups on, if they are off
--   false           turn sign-ups off, if they are on
-- Default 'skip': read-only. An existing value is kept.
INSERT INTO private.settings (name, value)
VALUES ('SUPABASE_HOSTED_GOTRUE_NEW_SIGNUPS_ENABLED', 'skip')
ON CONFLICT (name) DO NOTHING;
