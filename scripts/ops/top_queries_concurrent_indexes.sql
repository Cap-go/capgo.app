-- Zero-downtime production index rollout for migration 20261222120000_optimize_top_postgres_queries.sql.
-- That migration skips building these indexes inline on large production tables so automated
-- release deploys never take a write-blocking lock.
--
-- Run each statement individually (NOT wrapped in a transaction) via psql:
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f scripts/ops/top_queries_concurrent_indexes.sql
--
-- After confirming the new delta_files covering indexes are valid (indisvalid = true),
-- drop the superseded non-covering indexes at the bottom of this file.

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
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_channel_devices_app_normalized_device_id
  ON public.channel_devices USING btree (app_id, pg_catalog.lower(pg_catalog.btrim(device_id, E' \t\r\n')));

-- Optional cleanup once the two covering delta_files indexes above are confirmed valid:
-- DROP INDEX CONCURRENTLY IF EXISTS public.delta_files_entry_key_idx;
-- DROP INDEX CONCURRENTLY IF EXISTS public.delta_files_path_key_idx;
