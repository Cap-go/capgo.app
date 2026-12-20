#!/usr/bin/env bash
# Close hosted PostgREST to API clients (anon, authenticated) on the Capgo cloud
# database: only the secret key (service_role) passes. Runs in the production
# release after the snippet deploy, which moves old supabase-js CLIs off
# PostgREST. Idempotent. Rollback:
#   ALTER ROLE authenticator RESET pgrst.db_pre_request; NOTIFY pgrst, 'reload config';
set -euo pipefail
: "${DATABASE_URL:?DATABASE_URL is required}"

psql "$DATABASE_URL" -X -q -v ON_ERROR_STOP=1 <<'SQL'
DO $$
BEGIN
  IF to_regprocedure('public.postgrest_pre_request()') IS NULL THEN
    RAISE EXCEPTION 'public.postgrest_pre_request() is missing: apply the migrations first';
  END IF;
END
$$;
ALTER ROLE authenticator SET pgrst.db_pre_request TO 'public.postgrest_pre_request';
NOTIFY pgrst, 'reload config';
SELECT 'pgrst.db_pre_request is ' || coalesce((
  SELECT option_value FROM pg_catalog.pg_options_to_table((SELECT rolconfig FROM pg_catalog.pg_roles WHERE rolname = 'authenticator'))
  WHERE option_name = 'pgrst.db_pre_request'
), 'unset') AS status;
SQL
