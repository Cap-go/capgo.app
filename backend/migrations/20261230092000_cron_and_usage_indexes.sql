-- Add guarded covering indexes for daily cron and usage aggregation queries:
-- 1. idx_daily_build_time_date_app_id_cover:
--    Covering (date) INCLUDE (app_id) index for process_cron_stats_jobs()
--    30-day build-time active-app discovery (Index-Only Scan, 1 index descent).
-- 2. idx_daily_mau_date_positive_cover:
--    Partial covering (date) INCLUDE (app_id) WHERE (mau > 0) index for
--    process_cron_stats_jobs() 30-day MAU active-app discovery.
-- 3. idx_daily_version_date_app_id_cover:
--    Covering (date, app_id) INCLUDE (install, fail) index for
--    process_daily_fail_ratio_email() and date-scoped daily_version scans
--    (Index-Only Scan + streaming GroupAggregate without per-app skip scans).
-- 4. idx_device_usage_timestamp_app_id_cover:
--    Covering ("timestamp") INCLUDE (app_id) index for
--    process_cron_stats_jobs() 30-day device-usage active-app discovery.
--
-- Purely additive: existing app_id-leading primary and composite indexes
-- remain intact. All target queries in process_daily_fail_ratio_email() and
-- process_cron_stats_jobs() already emit sargable index conditions matching
-- these indexes, so no function rewrites are required.
--
-- Companion zero-downtime index rollout for large production tables:
--   scripts/ops/top_queries_concurrent_indexes.sql
-- On empty/small databases (local, CI, small self-hosted installs), the
-- indexes build inline with a 5s lock_timeout in deterministic table-name
-- order; on large production tables they emit a NOTICE and skip so release
-- deploys never take a write-blocking lock.

DO $$
DECLARE
  v_item record;
  v_rows bigint;
  v_bytes bigint;
  v_valid boolean;
BEGIN
  SET LOCAL lock_timeout = '5s';

  -- Iterate in deterministic alphabetical table order to avoid multi-table lock-order cycles.
  FOR v_item IN
    SELECT *
    FROM (VALUES
      (
        'daily_build_time',
        'idx_daily_build_time_date_app_id_cover',
        100000::bigint,
        16777216::bigint,
        'CREATE INDEX IF NOT EXISTS idx_daily_build_time_date_app_id_cover ON public.daily_build_time USING btree (date) INCLUDE (app_id)'
      ),
      (
        'daily_mau',
        'idx_daily_mau_date_positive_cover',
        100000::bigint,
        16777216::bigint,
        'CREATE INDEX IF NOT EXISTS idx_daily_mau_date_positive_cover ON public.daily_mau USING btree (date) INCLUDE (app_id) WHERE (mau > 0)'
      ),
      (
        'daily_version',
        'idx_daily_version_date_app_id_cover',
        100000::bigint,
        16777216::bigint,
        'CREATE INDEX IF NOT EXISTS idx_daily_version_date_app_id_cover ON public.daily_version USING btree (date, app_id) INCLUDE (install, fail)'
      ),
      (
        'device_usage',
        'idx_device_usage_timestamp_app_id_cover',
        100000::bigint,
        16777216::bigint,
        'CREATE INDEX IF NOT EXISTS idx_device_usage_timestamp_app_id_cover ON public.device_usage USING btree ("timestamp") INCLUDE (app_id)'
      )
    ) AS t(table_name, index_name, max_inline_rows, max_inline_bytes, create_sql)
  LOOP
    SELECT EXISTS (
      SELECT 1
      FROM pg_catalog.pg_class AS idx
      JOIN pg_catalog.pg_namespace AS ns ON ns.oid = idx.relnamespace
      JOIN pg_catalog.pg_index AS i ON i.indexrelid = idx.oid
      WHERE ns.nspname = 'public'
        AND idx.relname = v_item.index_name
        AND i.indisvalid
    ) INTO v_valid;

    IF v_valid THEN
      CONTINUE;
    END IF;

    SELECT
      CASE
        WHEN c.reltuples >= 0 THEN c.reltuples::bigint
        ELSE COALESCE(s.n_live_tup, 0)::bigint
      END,
      pg_catalog.pg_relation_size(c.oid)
    INTO v_rows, v_bytes
    FROM pg_catalog.pg_class AS c
    JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
    LEFT JOIN pg_catalog.pg_stat_user_tables AS s ON s.relid = c.oid
    WHERE n.nspname = 'public'
      AND c.relname = v_item.table_name;

    IF COALESCE(v_rows, 0) > v_item.max_inline_rows
       OR COALESCE(v_bytes, 0) > v_item.max_inline_bytes THEN
      RAISE NOTICE 'Skipping inline build of %.% (% est. rows > % or % bytes > %). Build concurrently via scripts/ops/top_queries_concurrent_indexes.sql',
        v_item.table_name, v_item.index_name, v_rows, v_item.max_inline_rows, v_bytes, v_item.max_inline_bytes;
      CONTINUE;
    END IF;

    -- On small tables, remove any INVALID leftover from an interrupted concurrent build
    -- before recreating the index inline.
    IF EXISTS (
      SELECT 1
      FROM pg_catalog.pg_class AS idx
      JOIN pg_catalog.pg_namespace AS ns ON ns.oid = idx.relnamespace
      JOIN pg_catalog.pg_index AS i ON i.indexrelid = idx.oid
      WHERE ns.nspname = 'public'
        AND idx.relname = v_item.index_name
        AND NOT i.indisvalid
    ) THEN
      BEGIN
        EXECUTE pg_catalog.format('DROP INDEX public.%I', v_item.index_name);
      EXCEPTION WHEN lock_not_available THEN
        RAISE NOTICE 'Skipping inline drop of invalid index %.% because lock acquisition timed out; handle via scripts/ops/top_queries_concurrent_indexes.sql',
          v_item.table_name, v_item.index_name;
        CONTINUE;
      END;
    END IF;

    BEGIN
      EXECUTE v_item.create_sql;
    EXCEPTION WHEN lock_not_available THEN
      RAISE NOTICE 'Skipping inline build of %.% because lock acquisition timed out; build concurrently via scripts/ops/top_queries_concurrent_indexes.sql',
        v_item.table_name, v_item.index_name;
    END;
  END LOOP;
END
$$;
