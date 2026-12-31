-- Zero-downtime production index rollout for migration
-- 20261230150100_usage_credit_ledger_org_join_and_cron_cleanup.sql.
-- That migration skips building idx_tmp_users_last_activity inline on large or
-- busy production tables so automated release deploys never take a write-blocking lock.
--
-- Requires a direct/session-mode DATABASE_URL (not a transaction pooler).
--
-- Run each statement individually (NOT wrapped in a transaction) via psql:
--   PGSSLROOTCERT=system psql "$DATABASE_URL" -X -v ON_ERROR_STOP=1 -f scripts/ops/tmp_users_concurrent_index.sql
--
-- Only missing or invalid indexes are built, so steady-state deploys take zero table locks.
-- Any INVALID index left behind by an earlier interrupted concurrent build is dropped
-- concurrently before retrying. An advisory lock prevents overlapping runs.

SET statement_timeout = 0;
SET lock_timeout = '90s';

DO $$
BEGIN
  IF NOT pg_catalog.pg_try_advisory_lock(pg_catalog.hashtextextended('capgo:tmp_users_concurrent_index', 0)) THEN
    RAISE EXCEPTION 'Another tmp_users_concurrent_index maintenance session is already running';
  END IF;
END
$$;

SELECT pg_catalog.format('DROP INDEX CONCURRENTLY public.%I;', c.relname)
FROM pg_catalog.pg_index AS i
JOIN pg_catalog.pg_class AS c ON c.oid = i.indexrelid
JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
WHERE n.nspname = 'public'
  AND NOT i.indisvalid
  AND c.relname = 'idx_tmp_users_last_activity'
\gexec

SELECT 'CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_tmp_users_last_activity ON public.tmp_users USING btree (GREATEST(updated_at, created_at));'
WHERE NOT EXISTS (
  SELECT 1
  FROM pg_catalog.pg_index AS i
  JOIN pg_catalog.pg_class AS c ON c.oid = i.indexrelid
  JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public'
    AND c.relname = 'idx_tmp_users_last_activity'
    AND i.indisvalid
)
\gexec

-- Guarded ANALYZE: keep the outer guard catalog-only so completed rollouts take zero locks
-- on public.tmp_users. Only when the expression index is valid and missing pg_stats
-- do we emit the DO block to check non-emptiness and run ANALYZE.
SELECT $do$DO $an$ BEGIN IF EXISTS (SELECT 1 FROM public.tmp_users LIMIT 1) THEN ANALYZE public.tmp_users; END IF; END $an$;$do$
WHERE EXISTS (
  SELECT 1
  FROM pg_catalog.pg_index AS i
  JOIN pg_catalog.pg_class AS c ON c.oid = i.indexrelid
  JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public'
    AND c.relname = 'idx_tmp_users_last_activity'
    AND i.indisvalid
)
AND NOT EXISTS (
  SELECT 1
  FROM pg_catalog.pg_stats
  WHERE schemaname = 'public'
    AND tablename = 'idx_tmp_users_last_activity'
)
\gexec

SELECT pg_catalog.pg_advisory_unlock(pg_catalog.hashtextextended('capgo:tmp_users_concurrent_index', 0));
