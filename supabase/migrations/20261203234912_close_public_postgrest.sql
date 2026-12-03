-- Hosted PostgREST is closed to API clients: only internal requests, made with
-- the secret key (service_role), pass. Old supabase-js CLIs (before 8.90.1) reach
-- the tables and RPCs they need through the sb.capgo.app snippet and
-- /private/legacy_cli/rest, which runs SQL over Hyperdrive, not PostgREST.
--
-- The block starts one hour after this migration applies. Migrations run before
-- the API and snippet deploys of the same release, and those deploys are what
-- move the old CLI calls off PostgREST.
DO $migration$
BEGIN
  EXECUTE format(
    $function$
      CREATE OR REPLACE FUNCTION public.postgrest_public_closed_at()
      RETURNS timestamptz
      LANGUAGE sql
      IMMUTABLE
      SET search_path = ''
      AS $body$ SELECT %L::timestamptz $body$
    $function$,
    now() + interval '1 hour'
  );
END
$migration$;

CREATE OR REPLACE FUNCTION public.postgrest_pre_request()
RETURNS void
LANGUAGE plpgsql
STABLE
SET search_path = ''
AS $$
BEGIN
  IF current_user NOT IN ('anon', 'authenticated') OR now() < public.postgrest_public_closed_at() THEN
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
  'PostgREST db_pre_request: refuses anon and authenticated requests once postgrest_public_closed_at() has passed. Rollback: ALTER ROLE authenticator RESET pgrst.db_pre_request; NOTIFY pgrst, ''reload config'';';

-- PostgREST calls the pre-request function as the request role.
REVOKE ALL ON FUNCTION public.postgrest_public_closed_at() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.postgrest_pre_request() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.postgrest_public_closed_at() TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.postgrest_pre_request() TO anon, authenticated, service_role;

ALTER ROLE authenticator SET pgrst.db_pre_request TO 'public.postgrest_pre_request';
NOTIFY pgrst, 'reload config';
