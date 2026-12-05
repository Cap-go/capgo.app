-- Explicitly revoke EXECUTE from anon/authenticated on hardened functions whose
-- original migrations only ran `REVOKE ALL ... FROM PUBLIC`. When migrations run
-- as `postgres` (self-host setup, local-db, hosted `db push`), PostgreSQL's
-- default privileges for `postgres` in `public` grant EXECUTE to `anon` and
-- `authenticated` on newly created functions.

REVOKE ALL ON FUNCTION public.cleanup_expired_mcp_webhooks() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cleanup_expired_mcp_webhooks() TO service_role;

REVOKE ALL ON FUNCTION public.assert_principal_can_grant_org_role(uuid, uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.assert_principal_can_grant_org_role(uuid, uuid, text, text) TO service_role;

REVOKE ALL ON FUNCTION public.verify_email_otp_auth() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.verify_email_otp_auth() TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.is_active_platform_impersonation() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.is_active_platform_impersonation() TO service_role;

REVOKE ALL ON FUNCTION public.cleanup_expired_platform_impersonation_sessions(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cleanup_expired_platform_impersonation_sessions(integer) TO service_role;
