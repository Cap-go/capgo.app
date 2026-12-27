-- Zero-downtime production index rollout for migration 20261225120000_optimize_top_postgres_queries.sql.
-- That migration skips building these indexes inline on large production tables so automated
-- release deploys never take a write-blocking lock.
--
-- Deploy the updated Worker code (which adds bounded 23505 retries in
-- persistVersionManifestEntries for concurrent delta_files unique-index builds)
-- before running this script, and prefer running it during low upload traffic.
--
-- Run each statement individually (NOT wrapped in a transaction) via psql:
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f scripts/ops/top_queries_concurrent_indexes.sql
--
-- Any INVALID index left behind by an earlier interrupted concurrent build is dropped
-- concurrently before retrying CREATE INDEX CONCURRENTLY IF NOT EXISTS. Once the replacement
-- indexes are valid, the superseded indexes are dropped concurrently.

SET statement_timeout = 0;
SET lock_timeout = 0;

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

-- Query #1: covering unique index for upsert_delta_files / insert_version_files (Index-Only Scan).
CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS delta_files_entry_key_cover_idx
  ON public.delta_files USING btree (entry_key)
  INCLUDE (id, file_size);

-- Queries #2 & #3: covering index for delta_gc_unreferenced_paths (Index-Only Scan).
CREATE INDEX CONCURRENTLY IF NOT EXISTS delta_files_path_key_cover_idx
  ON public.delta_files USING btree (path_key)
  INCLUDE (id, app_id);

-- Query #8: partial indexes for O(1) onboarding signal seeks on devices and daily_version.
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_devices_app_onboarding_signals_updated_at
  ON public.devices USING btree (app_id, updated_at DESC)
  WHERE (install_source IS NOT NULL OR (is_prod IS TRUE AND is_emulator IS NOT TRUE));

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_daily_version_app_id_date_installed
  ON public.daily_version USING btree (app_id, date)
  WHERE (install > 0);

-- Query #9: functional index for case/whitespace-normalized channel_devices override deletes.
-- Leading normalized expression avoids stealing exact-match (app_id, device_id) SELECT queries.
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_channel_devices_normalized_device_id_app
  ON public.channel_devices USING btree (pg_catalog.lower(pg_catalog.btrim(device_id, E' \t\r\n')), app_id);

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

ANALYZE public.channel_devices;
