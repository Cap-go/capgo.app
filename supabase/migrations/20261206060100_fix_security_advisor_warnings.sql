-- Supabase Security Advisor warnings:
-- 1. "Function Search Path Mutable" on auth_cf.uid/role/email/jwt. GoTrue created these helpers
--    in its auth_cf schema (owned by gotrue_cf, which postgres is a member of). Their bodies only
--    call pg_catalog functions, so an empty search_path is safe.
-- 2. "Extension in Public" on pg_buffercache. Nothing in the code uses it; it moves to the
--    extensions schema like the other extensions.
-- Both steps check that the objects exist: auth_cf only has these functions where GoTrue ran.

DO $$
DECLARE
  fn regprocedure;
BEGIN
  FOR fn IN
    SELECT p.oid::regprocedure
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'auth_cf'
      AND p.proname IN ('uid', 'role', 'email', 'jwt')
      AND p.prokind = 'f'
      AND p.pronargs = 0
  LOOP
    EXECUTE format('ALTER FUNCTION %s SET search_path = %L', fn, '');
  END LOOP;
END
$$;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_extension
    WHERE extname = 'pg_buffercache'
      AND extnamespace = 'public'::regnamespace
  ) THEN
    DROP EXTENSION pg_buffercache;
    CREATE EXTENSION pg_buffercache WITH SCHEMA extensions;
  END IF;
END
$$;
