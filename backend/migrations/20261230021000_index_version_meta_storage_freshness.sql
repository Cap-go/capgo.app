-- read_storage_hourly_refreshed_at checks when an event was recorded, even
-- when the event itself is backdated. Seek recent writes for this app and
-- check the event timestamp without scanning its entire storage history.
-- Large or busy tables and interrupted builds go through the post-deploy
-- concurrent index job in scripts/ops/top_queries_concurrent_indexes.sql.
DO $$
BEGIN
  SET LOCAL lock_timeout = '5s';

  IF pg_catalog.to_regclass('public.idx_version_meta_app_id_recorded_at') IS NOT NULL THEN
    IF EXISTS (
      SELECT 1
      FROM pg_catalog.pg_index AS i
      WHERE i.indexrelid = pg_catalog.to_regclass('public.idx_version_meta_app_id_recorded_at')
        AND NOT i.indisvalid
    ) THEN
      RAISE NOTICE 'Invalid idx_version_meta_app_id_recorded_at, rebuild via scripts/ops/top_queries_concurrent_indexes.sql';
    END IF;
    RETURN;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_catalog.pg_class AS c
    WHERE c.oid = 'public.version_meta'::regclass
      AND (c.reltuples > 100000
        OR pg_catalog.pg_stat_get_live_tuples(c.oid) > 100000
        OR pg_catalog.pg_relation_size(c.oid) > 16777216)
  ) THEN
    RAISE NOTICE 'Large version_meta table, build idx_version_meta_app_id_recorded_at via scripts/ops/top_queries_concurrent_indexes.sql';
    RETURN;
  END IF;

  CREATE INDEX IF NOT EXISTS idx_version_meta_app_id_recorded_at
    ON public.version_meta (app_id, recorded_at) INCLUDE ("timestamp");
EXCEPTION WHEN lock_not_available THEN
  RAISE NOTICE 'Lock timeout on version_meta, build idx_version_meta_app_id_recorded_at via scripts/ops/top_queries_concurrent_indexes.sql';
END
$$;
