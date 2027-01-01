-- Add composite pagination/scope indexes on public.webhook_deliveries and
-- public.deploy_history so paginated webhook delivery listings/counts,
-- release live candidate lookups, previous deploy lookups, and native observe
-- release marker queries avoid full-table/cross-tenant scans and top-N sorts.
--
-- Once a replacement is valid, drop the older indexes whose columns are now a
-- leading prefix of a new composite index (fewer btrees to maintain per write):
--   webhook_deliveries_webhook_id_idx (webhook_id)
--     -> idx_webhook_deliveries_webhook_created_at (webhook_id, created_at DESC)
--   deploy_history_app_id_idx (app_id)
--     -> idx_deploy_history_app_deployed_at_id (app_id, deployed_at DESC, id DESC)
--   deploy_history_channel_app_idx (channel_id, app_id)
--     -> idx_deploy_history_channel_app_created_at_id (channel_id, app_id, created_at DESC, id DESC)
-- None are unique or back a constraint; the FK columns (webhook_id, app_id,
-- channel_id) stay covered as leading columns of the replacements.
-- On large tables the drop is left to scripts/ops/top_queries_concurrent_indexes.sql
-- (DROP INDEX CONCURRENTLY after the replacement is valid).
--
-- Companion zero-downtime index rollout for large production tables:
--   scripts/ops/top_queries_concurrent_indexes.sql
-- On empty/small databases (local, CI, small installs), these indexes build
-- inline with a 5s lock_timeout; on large production tables they log a NOTICE
-- and skip so release migrations never take a write-blocking lock.

DO $$
DECLARE
  v_rows bigint;
  v_bytes bigint;
  v_valid boolean;
  v_item record;
BEGIN
  SET LOCAL lock_timeout = '5s';

  FOR v_item IN
    SELECT *
    FROM (VALUES
      (
        'webhook_deliveries',
        'idx_webhook_deliveries_webhook_created_at',
        100000::bigint,
        16777216::bigint,
        'CREATE INDEX IF NOT EXISTS idx_webhook_deliveries_webhook_created_at ON public.webhook_deliveries USING btree (webhook_id, created_at DESC)'
      ),
      (
        'webhook_deliveries',
        'idx_webhook_deliveries_webhook_status_created_at',
        100000::bigint,
        16777216::bigint,
        'CREATE INDEX IF NOT EXISTS idx_webhook_deliveries_webhook_status_created_at ON public.webhook_deliveries USING btree (webhook_id, status, created_at DESC)'
      ),
      (
        'deploy_history',
        'idx_deploy_history_channel_deployed_at_id',
        100000::bigint,
        16777216::bigint,
        'CREATE INDEX IF NOT EXISTS idx_deploy_history_channel_deployed_at_id ON public.deploy_history USING btree (channel_id, deployed_at DESC, id DESC)'
      ),
      (
        'deploy_history',
        'idx_deploy_history_app_deployed_at_id',
        100000::bigint,
        16777216::bigint,
        'CREATE INDEX IF NOT EXISTS idx_deploy_history_app_deployed_at_id ON public.deploy_history USING btree (app_id, deployed_at DESC, id DESC)'
      ),
      (
        'deploy_history',
        'idx_deploy_history_channel_app_created_at_id',
        100000::bigint,
        16777216::bigint,
        'CREATE INDEX IF NOT EXISTS idx_deploy_history_channel_app_created_at_id ON public.deploy_history USING btree (channel_id, app_id, created_at DESC, id DESC)'
      )
    ) AS t(table_name, index_name, max_inline_rows, max_inline_bytes, create_sql)
  LOOP
    -- Remove any INVALID leftover from an earlier interrupted concurrent build.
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

  -- Guarded cleanup of superseded indexes: only when the replacement is valid
  -- and the table is small enough for a brief inline lock.
  FOR v_item IN
    SELECT *
    FROM (VALUES
      ('webhook_deliveries', 'webhook_deliveries_webhook_id_idx', 'idx_webhook_deliveries_webhook_created_at', 100000::bigint, 16777216::bigint),
      ('deploy_history', 'deploy_history_app_id_idx', 'idx_deploy_history_app_deployed_at_id', 100000::bigint, 16777216::bigint),
      ('deploy_history', 'deploy_history_channel_app_idx', 'idx_deploy_history_channel_app_created_at_id', 100000::bigint, 16777216::bigint)
    ) AS t(table_name, old_index_name, cover_index_name, max_inline_rows, max_inline_bytes)
  LOOP
    IF pg_catalog.to_regclass(pg_catalog.format('public.%I', v_item.old_index_name)) IS NULL THEN
      CONTINUE;
    END IF;

    IF NOT EXISTS (
      SELECT 1
      FROM pg_catalog.pg_class AS idx
      JOIN pg_catalog.pg_namespace AS ns ON ns.oid = idx.relnamespace
      JOIN pg_catalog.pg_index AS i ON i.indexrelid = idx.oid
      WHERE ns.nspname = 'public'
        AND idx.relname = v_item.cover_index_name
        AND i.indisvalid
    ) THEN
      RAISE NOTICE 'Keeping %.% until % is valid; dropped later via scripts/ops/top_queries_concurrent_indexes.sql',
        v_item.table_name, v_item.old_index_name, v_item.cover_index_name;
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
      RAISE NOTICE 'Skipping inline drop of %.% on a large table; drop concurrently via scripts/ops/top_queries_concurrent_indexes.sql',
        v_item.table_name, v_item.old_index_name;
    ELSE
      BEGIN
        EXECUTE pg_catalog.format('DROP INDEX IF EXISTS public.%I', v_item.old_index_name);
      EXCEPTION WHEN lock_not_available THEN
        RAISE NOTICE 'Skipping inline drop of %.% because lock acquisition timed out; drop concurrently via scripts/ops/top_queries_concurrent_indexes.sql',
          v_item.table_name, v_item.old_index_name;
      END;
    END IF;
  END LOOP;
END
$$;
