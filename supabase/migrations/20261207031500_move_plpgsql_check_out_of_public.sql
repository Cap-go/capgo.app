-- Supabase Security Advisor "Extension in Public": production has plpgsql_check in public, while the
-- baseline and local setups install it in extensions. It is not relocatable, so drop and recreate it.
-- Nothing in production calls it or depends on it (checked 2026-12-07); it is only used by the CI SQL
-- lint (extensions.plpgsql_check_function_tb). Environments that already have it elsewhere are skipped.

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_extension
    WHERE extname = 'plpgsql_check'
      AND extnamespace = 'public'::regnamespace
  ) THEN
    DROP EXTENSION plpgsql_check;
    CREATE EXTENSION plpgsql_check WITH SCHEMA extensions;
  END IF;
END
$$;
