-- Guarded composite indexes for public.stats, public.audit_logs,
-- public.build_requests, and public.devices.
--
-- Companion zero-downtime index script for large production tables:
--   scripts/ops/top_queries_concurrent_indexes.sql
--
-- On empty/small databases (local, CI), the indexes below build inline with a
-- 5s lock_timeout; on large production tables (> 100,000 estimated rows or
-- > 16 MiB relation size) they emit a NOTICE and skip so release deploys never
-- block writes. Superseded prefix indexes are dropped only after their
-- replacement index exists and is valid. The full devices (app_id, updated_at DESC)
-- index supersedes the partial idx_devices_app_onboarding_signals_updated_at, so the
-- partial one is dropped the same way to keep device upserts at one index.
--
-- The stats and audit_logs builds are opt-in in the ops script
-- (include_heavy_indexes) and run from apply_heavy_concurrent_indexes.yml, outside the
-- 30-minute deploy job, so an interrupted build never restarts in a loop.

DO $$
DECLARE
  v_rows bigint;
  v_bytes bigint;
  v_valid boolean;
  v_item record;
  v_cleanup record;
BEGIN
  SET LOCAL lock_timeout = '5s';

  FOR v_item IN
    SELECT *
    FROM (VALUES
      (
        'stats',
        'idx_stats_app_id_action_created_at',
        100000::bigint,
        16777216::bigint,
        'CREATE INDEX IF NOT EXISTS idx_stats_app_id_action_created_at ON public.stats USING btree (app_id, action, created_at)'
      ),
      (
        'stats',
        'idx_stats_app_id_version_name_created_at',
        100000::bigint,
        16777216::bigint,
        'CREATE INDEX IF NOT EXISTS idx_stats_app_id_version_name_created_at ON public.stats USING btree (app_id, version_name, created_at)'
      ),
      (
        'audit_logs',
        'idx_audit_logs_table_record_created_at',
        100000::bigint,
        16777216::bigint,
        'CREATE INDEX IF NOT EXISTS idx_audit_logs_table_record_created_at ON public.audit_logs USING btree (table_name, record_id, created_at DESC)'
      ),
      (
        'audit_logs',
        'idx_audit_logs_org_table_operation_created_at',
        100000::bigint,
        16777216::bigint,
        'CREATE INDEX IF NOT EXISTS idx_audit_logs_org_table_operation_created_at ON public.audit_logs USING btree (org_id, table_name, operation, created_at DESC)'
      ),
      (
        'build_requests',
        'idx_build_requests_owner_org_created_at',
        100000::bigint,
        16777216::bigint,
        'CREATE INDEX IF NOT EXISTS idx_build_requests_owner_org_created_at ON public.build_requests USING btree (owner_org, created_at DESC)'
      ),
      (
        'devices',
        'idx_devices_app_id_updated_at',
        100000::bigint,
        16777216::bigint,
        'CREATE INDEX IF NOT EXISTS idx_devices_app_id_updated_at ON public.devices USING btree (app_id, updated_at DESC)'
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

  -- Drop strictly superseded leading-prefix indexes only once their replacement is valid.
  FOR v_cleanup IN
    SELECT *
    FROM (VALUES
      ('idx_stats_app_id_action', 'idx_stats_app_id_action_created_at'),
      ('idx_stats_app_id_version_name', 'idx_stats_app_id_version_name_created_at'),
      ('idx_audit_logs_table_name', 'idx_audit_logs_table_record_created_at'),
      ('idx_build_requests_org', 'idx_build_requests_owner_org_created_at'),
      -- Same keys as the full index, which covers every row of the partial one.
      ('idx_devices_app_onboarding_signals_updated_at', 'idx_devices_app_id_updated_at')
    ) AS pairs(old_idx, replacement_idx)
  LOOP
    IF EXISTS (
      SELECT 1
      FROM pg_catalog.pg_class AS idx
      JOIN pg_catalog.pg_namespace AS ns ON ns.oid = idx.relnamespace
      JOIN pg_catalog.pg_index AS i ON i.indexrelid = idx.oid
      WHERE ns.nspname = 'public'
        AND idx.relname = v_cleanup.replacement_idx
        AND i.indisvalid
    ) AND EXISTS (
      SELECT 1
      FROM pg_catalog.pg_class AS c
      JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public'
        AND c.relname = v_cleanup.old_idx
    ) THEN
      BEGIN
        EXECUTE pg_catalog.format('DROP INDEX IF EXISTS public.%I', v_cleanup.old_idx);
      EXCEPTION WHEN lock_not_available THEN
        RAISE NOTICE 'Skipping inline drop of % because lock acquisition timed out; drop concurrently via scripts/ops/top_queries_concurrent_indexes.sql',
          v_cleanup.old_idx;
      END;
    END IF;
  END LOOP;
END
$$;
