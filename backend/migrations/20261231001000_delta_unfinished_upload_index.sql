-- delta_app_has_upload_in_progress checks each claimed path's app. Keep the
-- rolling one-day cutoff in the query, since it changes without any writes.
-- Builds on populated installations run separately in the post-deploy psql
-- job. Self-hosters can run scripts/ops/top_queries_concurrent_indexes.sql.
DO $$
BEGIN
  -- Leave invalid builds to the concurrent repair path too.
  IF pg_catalog.to_regclass('public.idx_app_versions_unfinished_upload') IS NOT NULL THEN
    RETURN;
  END IF;

  IF pg_catalog.pg_relation_size('public.app_versions') > 8388608
     OR (SELECT reltuples FROM pg_catalog.pg_class WHERE oid = 'public.app_versions'::regclass) > 10000 THEN
    RAISE NOTICE 'Build idx_app_versions_unfinished_upload via scripts/ops/top_queries_concurrent_indexes.sql';
    RETURN;
  END IF;

  -- Never queue behind writers, even on a small table.
  LOCK TABLE public.app_versions IN SHARE MODE NOWAIT;
  CREATE INDEX IF NOT EXISTS idx_app_versions_unfinished_upload
    ON public.app_versions (app_id)
    WHERE storage_provider = 'r2-direct' AND deleted = false;
EXCEPTION WHEN lock_not_available THEN
  RAISE NOTICE 'Busy app_versions, build idx_app_versions_unfinished_upload via scripts/ops/top_queries_concurrent_indexes.sql';
END
$$;
