-- delta_app_has_upload_in_progress checks each claimed path's app. Keep the
-- rolling one-day cutoff in the query, since it changes without any writes.
-- Builds on populated installations run separately in the post-deploy psql
-- job. Self-hosters can run scripts/ops/top_queries_concurrent_indexes.sql.
DO $$
BEGIN
  SET LOCAL lock_timeout = '1s';
  -- The maintenance job verifies existing indexes and reports invalid builds.
  IF pg_catalog.to_regclass('public.idx_app_versions_unfinished_upload') IS NOT NULL THEN
    RETURN;
  END IF;

  -- Only bootstrap a fresh heap. Even a single allocated page goes through
  -- the concurrent job, regardless of row estimates or visibility.
  IF pg_catalog.pg_relation_size('public.app_versions') <> 0 THEN
    RAISE NOTICE 'Build idx_app_versions_unfinished_upload via scripts/ops/top_queries_concurrent_indexes.sql';
    RETURN;
  END IF;

  -- Close the race with a first insert without queuing behind writers.
  LOCK TABLE public.app_versions IN SHARE MODE NOWAIT;
  IF pg_catalog.pg_relation_size('public.app_versions') <> 0 THEN
    -- Roll back the subtransaction to release SHARE immediately.
    RAISE lock_not_available;
  END IF;

  CREATE INDEX IF NOT EXISTS idx_app_versions_unfinished_upload
    ON public.app_versions (app_id)
    WHERE storage_provider = 'r2-direct' AND deleted = false;
EXCEPTION WHEN lock_not_available THEN
  RAISE NOTICE 'Busy app_versions, build idx_app_versions_unfinished_upload via scripts/ops/top_queries_concurrent_indexes.sql';
END
$$;
