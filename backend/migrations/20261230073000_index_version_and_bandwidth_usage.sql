-- Add missing composite and timestamp indexes on public.version_usage and
-- public.bandwidth_usage for release live series, version/bandwidth usage RPCs,
-- update health stats, and cron active-app scans.
--
-- Companion zero-downtime concurrent index rollout for large production tables:
--   scripts/ops/top_queries_concurrent_indexes.sql
-- On empty/small databases (local, CI, fresh self-hosted installs), the indexes
-- build inline with a 5s lock_timeout; on large production tables they emit a
-- NOTICE and skip so release deploys never block writes.

DO $$
DECLARE
  v_item record;
  v_rows bigint;
  v_bytes bigint;
  v_valid boolean;
BEGIN
  SET LOCAL lock_timeout = '5s';

  FOR v_item IN
    SELECT *
    FROM (VALUES
      (
        'version_usage',
        'idx_version_usage_app_version_time',
        250000::bigint,
        33554432::bigint,
        'CREATE INDEX IF NOT EXISTS idx_version_usage_app_version_time ON public.version_usage USING btree (app_id, version_name, "timestamp")'
      ),
      (
        'version_usage',
        'idx_version_usage_app_time_version',
        250000::bigint,
        33554432::bigint,
        'CREATE INDEX IF NOT EXISTS idx_version_usage_app_time_version ON public.version_usage USING btree (app_id, "timestamp", version_name)'
      ),
      (
        'version_usage',
        'idx_version_usage_timestamp',
        250000::bigint,
        33554432::bigint,
        'CREATE INDEX IF NOT EXISTS idx_version_usage_timestamp ON public.version_usage USING btree ("timestamp")'
      ),
      (
        'bandwidth_usage',
        'idx_bandwidth_usage_app_time',
        250000::bigint,
        33554432::bigint,
        'CREATE INDEX IF NOT EXISTS idx_bandwidth_usage_app_time ON public.bandwidth_usage USING btree (app_id, "timestamp")'
      )
    ) AS t(table_name, index_name, max_inline_rows, max_inline_bytes, create_sql)
  LOOP
    -- Remove any INVALID leftover from an interrupted concurrent build before checking.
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
    ELSE
      BEGIN
        EXECUTE v_item.create_sql;
      EXCEPTION WHEN lock_not_available THEN
        RAISE NOTICE 'Skipping inline build of %.% because lock acquisition timed out; build concurrently via scripts/ops/top_queries_concurrent_indexes.sql',
          v_item.table_name, v_item.index_name;
      END;
    END IF;
  END LOOP;
END
$$;
