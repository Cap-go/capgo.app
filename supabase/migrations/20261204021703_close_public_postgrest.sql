-- Hosted PostgREST is closed to API clients: only internal requests, made with
-- the secret key (service_role), pass. Old supabase-js CLIs (before 8.90.1) reach
-- the tables and RPCs they need through the sb.capgo.app snippet and
-- /private/legacy_cli/rest, which runs SQL over Hyperdrive, not PostgREST.
--
-- This only defines the check. The production release turns it on
-- (scripts/close-public-postgrest.sh, after the snippet deploy), so self-hosted
-- installs, which have no snippet in front of PostgREST, keep their PostgREST.
CREATE OR REPLACE FUNCTION public.postgrest_pre_request()
RETURNS void
LANGUAGE plpgsql
STABLE
SET search_path = ''
AS $$
BEGIN
  IF current_user NOT IN ('anon', 'authenticated') THEN
    RETURN;
  END IF;

  RAISE SQLSTATE 'PGRST' USING
    message = json_build_object(
      'code', '42501',
      'message', 'This API is not public. Upgrade to the latest CLI by running the same command with npx @capgo/cli@latest.',
      'details', NULL,
      'hint', NULL
    )::text,
    detail = json_build_object('status', 403, 'headers', json_build_object())::text;
END;
$$;

COMMENT ON FUNCTION public.postgrest_pre_request() IS
  'PostgREST db_pre_request of the Capgo cloud (set by scripts/close-public-postgrest.sh): refuses anon and authenticated. Rollback: ALTER ROLE authenticator RESET pgrst.db_pre_request; NOTIFY pgrst, ''reload config'';';

-- PostgREST calls the pre-request function as the request role.
REVOKE ALL ON FUNCTION public.postgrest_pre_request() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.postgrest_pre_request() TO anon, authenticated, service_role;
