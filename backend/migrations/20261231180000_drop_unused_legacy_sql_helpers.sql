-- Drop legacy SQL helpers and a table that nothing calls any more.
--
-- None of these objects is used by the console, the backend, the published CLI
-- (cli-8.42.3 and later only carry them in generated types), the admin
-- dashboard or other SQL functions:
-- - count_all_plans_v2, count_all_need_upgrade, count_all_onboarded,
--   count_active_users: old admin metrics, superseded by the admin dashboard.
-- - convert_bytes_to_gb, convert_bytes_to_mb, convert_gb_to_bytes,
--   convert_mb_to_bytes: unit helpers with no callers.
-- - check_revert_to_builtin_version: builtin targets are now
--   channels.version = NULL.
-- - storage_usage: no writer; storage is billed from daily_storage_hourly.

DROP FUNCTION IF EXISTS public.count_all_plans_v2();
DROP FUNCTION IF EXISTS public.count_all_need_upgrade();
DROP FUNCTION IF EXISTS public.count_all_onboarded();
DROP FUNCTION IF EXISTS public.count_active_users(character varying[]);
DROP FUNCTION IF EXISTS public.convert_bytes_to_gb(double precision);
DROP FUNCTION IF EXISTS public.convert_bytes_to_mb(double precision);
DROP FUNCTION IF EXISTS public.convert_gb_to_bytes(double precision);
DROP FUNCTION IF EXISTS public.convert_mb_to_bytes(double precision);
DROP FUNCTION IF EXISTS
public.check_revert_to_builtin_version(character varying);

-- Local and test databases also hold seed-only stats helpers (supabase/seed.sql
-- creates them once per database) whose bodies still touch storage_usage.
-- Strip those statements from the stored definitions before dropping the
-- table. Production has none of these functions, so this is a no-op there.
DO $$
DECLARE
  v_signature text;
  v_definition text;
BEGIN
  FOREACH v_signature IN ARRAY ARRAY[
    'public.reset_and_seed_stats_data()',
    'public.reset_app_stats_data(character varying)',
    'public.reset_and_seed_app_stats_data(character varying)'
  ] LOOP
    IF pg_catalog.to_regprocedure(v_signature) IS NULL THEN
      CONTINUE;
    END IF;

    v_definition := pg_catalog.pg_get_functiondef(
      pg_catalog.to_regprocedure(v_signature)
    );
    v_definition := replace(
      v_definition,
      'public.daily_version, public.storage_usage, public.version_usage',
      'public.daily_version, public.version_usage'
    );
    v_definition := regexp_replace(
      v_definition,
      '\n[ \t]*-- Seed data for storage_usage\n[ \t]*FOR i IN 1\.\.20 LOOP\n[^\n]*\n[^\n]*storage_usage[^\n]*\n[ \t]*END LOOP;\n',
      E'\n'
    );
    v_definition := regexp_replace(
      v_definition,
      '\n[^\n]*public\.storage_usage[^\n]*;',
      '',
      'g'
    );

    IF strpos(v_definition, 'storage_usage') > 0 THEN
      RAISE NOTICE
        '% still references storage_usage; run bun run db:down && bun run db:up',
        v_signature;
    ELSE
      EXECUTE v_definition;
    END IF;
  END LOOP;
END;
$$;

DROP TABLE IF EXISTS public.storage_usage;
