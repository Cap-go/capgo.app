-- Drop legacy SQL helpers and a table that nothing calls any more.
--
-- None of these objects is used by the console, the backend, the published CLI
-- (cli-8.42.3 and later only carry them in generated types), the admin
-- dashboard or other SQL functions:
-- - get_orgs_v6: replaced by get_orgs_v7. It is not in the legacy CLI REST
--   allowlist, so pre-8.90.1 CLIs cannot reach it either.
-- - count_all_plans_v2, count_all_need_upgrade, count_all_onboarded,
--   count_active_users: old admin metrics, superseded by the admin dashboard.
-- - convert_bytes_to_gb, convert_bytes_to_mb, convert_gb_to_bytes,
--   convert_mb_to_bytes: unit helpers with no callers.
-- - check_revert_to_builtin_version: builtin targets are now
--   channels.version = NULL.
-- - storage_usage: no writer; storage is billed from daily_storage_hourly.

DROP FUNCTION IF EXISTS public.get_orgs_v6();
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

DROP TABLE IF EXISTS public.storage_usage;
