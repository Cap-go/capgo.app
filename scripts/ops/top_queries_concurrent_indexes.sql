-- Zero-downtime production index rollout for migrations
-- 20261225120000_optimize_top_postgres_queries.sql,
-- 20261229171500_fix_channel_devices_normalized_index.sql and
-- 20261231001000_delta_unfinished_upload_index.sql.
-- Those migrations skip building these indexes inline on large production tables so automated
-- release deploys never take a write-blocking lock.
--
-- The bounded 23505 retry in persistVersionManifestEntries for concurrent delta_files
-- unique-index builds shipped in capgo-32.3.14; prefer running manual reruns during low
-- upload traffic. Requires a direct/session-mode DATABASE_URL (not a transaction pooler).
--
-- Run each statement individually (NOT wrapped in a transaction) via psql:
--   PGSSLROOTCERT=system psql "$DATABASE_URL" -X -v ON_ERROR_STOP=1 -f scripts/ops/top_queries_concurrent_indexes.sql
--
-- Only missing or invalid indexes are built, so steady-state deploys take zero table locks.
-- Any INVALID index left behind by an earlier interrupted concurrent build is dropped
-- concurrently before retrying. A 90s lock_timeout exceeds the 45s default statement_timeout
-- during WaitForVirtualLocks while bounding stalls; reruns are safe and self-healing.
-- An advisory lock prevents automated deploys and manual reruns from overlapping.

SET statement_timeout = 0;
SET lock_timeout = '90s';

DO $$
BEGIN
  IF NOT pg_catalog.pg_try_advisory_lock(pg_catalog.hashtextextended('capgo:top_queries_concurrent_indexes', 0)) THEN
    RAISE EXCEPTION 'Another top_queries_concurrent_indexes maintenance session is already running';
  END IF;
END
$$;

SELECT pg_catalog.format('DROP INDEX CONCURRENTLY public.%I;', c.relname)
FROM pg_catalog.pg_index AS i
JOIN pg_catalog.pg_class AS c ON c.oid = i.indexrelid
JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
WHERE n.nspname = 'public'
  AND NOT i.indisvalid
  AND c.relname IN (
    'delta_files_entry_key_cover_idx',
    'delta_files_path_key_cover_idx',
    'idx_devices_app_onboarding_signals_updated_at',
    'idx_daily_version_app_id_date_installed',
    'idx_channel_devices_normalized_device_id_app',
    'idx_channel_devices_app_normalized_device_id'
  )
ORDER BY c.relname
\gexec

-- Guarded creation: emit CREATE INDEX CONCURRENTLY only when the target index does not yet
-- exist with indisvalid = true, avoiding table locks on steady-state deploys.
-- Each row executes as its own standalone statement via \gexec.
SELECT items.sql_stmt
FROM (
  VALUES
    -- Query #1: covering unique index for upsert_delta_files / insert_version_files (Index-Only Scan).
    (1, 'delta_files_entry_key_cover_idx',
      'CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS delta_files_entry_key_cover_idx ON public.delta_files USING btree (entry_key) INCLUDE (id, file_size);'),
    -- Queries #2 & #3: covering index for delta_gc_unreferenced_paths (Index-Only Scan).
    (2, 'delta_files_path_key_cover_idx',
      'CREATE INDEX CONCURRENTLY IF NOT EXISTS delta_files_path_key_cover_idx ON public.delta_files USING btree (path_key) INCLUDE (id, app_id);'),
    -- Query #8: partial indexes for O(1) onboarding signal seeks on devices and daily_version.
    (3, 'idx_devices_app_onboarding_signals_updated_at',
      'CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_devices_app_onboarding_signals_updated_at ON public.devices USING btree (app_id, updated_at DESC) WHERE (install_source IS NOT NULL OR (is_prod IS TRUE AND is_emulator IS NOT TRUE));'),
    (4, 'idx_daily_version_app_id_date_installed',
      'CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_daily_version_app_id_date_installed ON public.daily_version USING btree (app_id, date) WHERE (install > 0);'),
    -- Query #9: functional index for case/whitespace-normalized channel_devices override deletes.
    -- Leading normalized expression avoids stealing exact-match (app_id, device_id) SELECT queries.
    (5, 'idx_channel_devices_normalized_device_id_app',
      $idx$CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_channel_devices_normalized_device_id_app ON public.channel_devices USING btree (pg_catalog.lower(pg_catalog.btrim(device_id, E' \t\r\n')), app_id);$idx$)
) AS items(ord, index_name, sql_stmt)
WHERE NOT EXISTS (
  SELECT 1
  FROM pg_catalog.pg_index AS i
  JOIN pg_catalog.pg_class AS c ON c.oid = i.indexrelid
  JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public'
    AND c.relname = items.index_name
    AND i.indisvalid
)
ORDER BY items.ord
\gexec

-- Guarded ANALYZE: keep the outer guard catalog-only so completed rollouts take zero locks
-- on public.channel_devices. Only when the expression index is valid and missing pg_stats
-- do we emit the DO block to check non-emptiness and run ANALYZE.
SELECT $do$DO $an$ BEGIN IF EXISTS (SELECT 1 FROM public.channel_devices LIMIT 1) THEN ANALYZE public.channel_devices; END IF; END $an$;$do$
WHERE EXISTS (
  SELECT 1
  FROM pg_catalog.pg_index AS i
  JOIN pg_catalog.pg_class AS c ON c.oid = i.indexrelid
  JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public'
    AND c.relname = 'idx_channel_devices_normalized_device_id_app'
    AND i.indisvalid
)
AND NOT EXISTS (
  SELECT 1
  FROM pg_catalog.pg_stats
  WHERE schemaname = 'public'
    AND tablename = 'idx_channel_devices_normalized_device_id_app'
)
\gexec

-- Guarded cleanup: drop superseded indexes only when their replacement exists and is valid.
SELECT pg_catalog.format('DROP INDEX CONCURRENTLY public.%I;', pairs.old_idx)
FROM (
  VALUES
    ('delta_files_entry_key_idx', 'delta_files_entry_key_cover_idx'),
    ('delta_files_path_key_idx', 'delta_files_path_key_cover_idx'),
    ('idx_channel_devices_app_normalized_device_id', 'idx_channel_devices_normalized_device_id_app')
) AS pairs(old_idx, cover_idx)
WHERE EXISTS (
  SELECT 1
  FROM pg_catalog.pg_index AS i
  JOIN pg_catalog.pg_class AS c ON c.oid = i.indexrelid
  JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public'
    AND c.relname = pairs.cover_idx
    AND i.indisvalid
)
AND EXISTS (
  SELECT 1
  FROM pg_catalog.pg_class AS c
  JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public'
    AND c.relname = pairs.old_idx
)
ORDER BY pairs.old_idx
\gexec

-- Keep this build separate from the other maintenance budgets. A serial
-- build limits worker fan-out, not total bytes or IOPS. The table is still
-- scanned twice. A disconnected runner may leave an invalid index, so rerun
-- this script in a fresh session after the conflicting session finishes.
SELECT NOT EXISTS (
  SELECT 1 FROM pg_catalog.pg_index
  WHERE indexrelid = pg_catalog.to_regclass('public.idx_app_versions_unfinished_upload')
    AND indisvalid
) AS build_upload_index
\gset

\if :build_upload_index
SET client_connection_check_interval = '5s';
SET statement_timeout = '2min';

-- Concurrent builds are invalid until validation finishes. Even a builder
-- outside our advisory lock holds ShareUpdateExclusiveLock on the heap.
-- Never queue a DROP behind it that could remove its newly valid index.
SELECT COALESCE((
  SELECT i.indexrelid
  FROM pg_catalog.pg_index AS i
  WHERE i.indexrelid = pg_catalog.to_regclass('public.idx_app_versions_unfinished_upload')
    AND i.indrelid = 'public.app_versions'::regclass
    AND NOT i.indisvalid
    AND NOT EXISTS (
      SELECT 1 FROM pg_catalog.pg_locks AS l
      WHERE l.locktype = 'relation'
        AND l.database = (SELECT oid FROM pg_catalog.pg_database WHERE datname = current_database())
        AND l.relation = i.indrelid
        AND l.mode = 'ShareUpdateExclusiveLock'
        AND l.granted
    )
), 0::oid) AS repair_upload_oid
\gset

-- The builder could finish between the catalog snapshot and lock check.
-- Recheck the same OID in a fresh statement before issuing any DROP.
SELECT 'DROP INDEX CONCURRENTLY public.idx_app_versions_unfinished_upload'
FROM pg_catalog.pg_index AS i
WHERE i.indexrelid = :'repair_upload_oid'::oid
  AND i.indexrelid = pg_catalog.to_regclass('public.idx_app_versions_unfinished_upload')
  AND NOT i.indisvalid
\gexec

-- Bound server work even if the 30-minute CI job disconnects. The existing
-- 90-second lock timeout also applies to waits for writers and snapshots.
SET statement_timeout = '20min';
SET max_parallel_maintenance_workers = 0;
-- If repair skipped a busy index, go directly to verification instead of
-- waiting for another table lock even with IF NOT EXISTS.
SELECT $idx$CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_app_versions_unfinished_upload
ON public.app_versions (app_id) WHERE storage_provider = 'r2-direct' AND deleted = false;$idx$
WHERE pg_catalog.to_regclass('public.idx_app_versions_unfinished_upload') IS NULL
\gexec
RESET max_parallel_maintenance_workers;
RESET client_connection_check_interval;
SET statement_timeout = 0;
\endif

-- IF NOT EXISTS also accepts a different object with the same name. Fail
-- the maintenance job rather than silently accepting a missing or wrong index.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_index AS i
    JOIN pg_catalog.pg_class AS c ON c.oid = i.indexrelid
    JOIN pg_catalog.pg_am AS am ON am.oid = c.relam
    WHERE i.indexrelid = pg_catalog.to_regclass('public.idx_app_versions_unfinished_upload')
      AND i.indrelid = 'public.app_versions'::regclass
      AND i.indisvalid AND i.indisready AND NOT i.indisunique
      AND am.amname = 'btree' AND i.indnatts = 1
      AND pg_catalog.pg_get_indexdef(i.indexrelid, 1, false) = 'app_id'
      AND pg_catalog.pg_get_expr(i.indpred, i.indrelid) =
        $pred$((storage_provider = 'r2-direct'::text) AND (deleted = false))$pred$
  ) THEN
    RAISE EXCEPTION 'Missing, invalid or unexpected idx_app_versions_unfinished_upload on public.app_versions';
  END IF;
END
$$;

SELECT pg_catalog.pg_advisory_unlock(pg_catalog.hashtextextended('capgo:top_queries_concurrent_indexes', 0));
