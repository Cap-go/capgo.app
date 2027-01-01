-- Zero-downtime production index rollout for migrations
-- 20261225120000_optimize_top_postgres_queries.sql,
-- 20261229171500_fix_channel_devices_normalized_index.sql,
-- 20261231001000_delta_unfinished_upload_index.sql,
-- 20270101083000_optimize_get_orgs_v7.sql,
-- 20270101030700_cron_stat_org_and_preview_ilike.sql,
-- 20270101090000_stats_audit_builds_devices_indexes.sql,
-- 20270101084000_index_webhook_deliveries_and_deploy_history.sql,
-- 20270101082000_index_deleted_account_email_and_stable_is_not_deleted.sql,
-- 20270101070000_pgmq_cleanup_and_bounded_waker.sql,
-- 20261230073000_index_version_and_bandwidth_usage.sql,
-- 20270101100000_drop_dead_onboarding_idx_and_email_indexes.sql.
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
-- Heavy builds on public.stats and public.audit_logs (from
-- 20270101090000_stats_audit_builds_devices_indexes.sql) can outlast the 30-minute deploy job.
-- A killed build leaves an INVALID index that the next run drops and restarts, so a build longer
-- than the job budget would never finish. They are therefore skipped by default and NO workflow
-- builds them: an operator runs them manually, once, with include_heavy_indexes set:
--   PGSSLROOTCERT=system psql "$DATABASE_URL" -X -v ON_ERROR_STOP=1 -v include_heavy_indexes=1 -f scripts/ops/top_queries_concurrent_indexes.sql
-- Run it in a low-traffic window with no release deploy in flight and none merged until it ends:
-- it holds the advisory lock below for the whole build, so an overlapping deploy fails its
-- apply_concurrent_indexes job (safe to rerun afterwards), and a release migration that locks
-- stats/audit_logs would queue behind the build (and writes behind that migration).
-- Each heavy index is independent: a valid one is never rebuilt, only an INVALID leftover of the
-- same name is dropped, and the largest table (stats) is built last.
--
-- Only missing or invalid indexes are built, so steady-state deploys take zero table locks.
-- The original index set below repairs invalid builds by dropping them concurrently.
-- The upload index instead stops for coordinated recovery (see below). A 90s
-- lock_timeout bounds waits for conflicting transactions. The session advisory
-- lock prevents automated deploys and cooperating manual runs from overlapping.

SET statement_timeout = 0;
SET lock_timeout = '90s';

\if :{?include_heavy_indexes}
\else
\set include_heavy_indexes false
\endif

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
    'idx_version_meta_late_recorded',
    'idx_channel_devices_normalized_device_id_app',
    'idx_channel_devices_app_normalized_device_id',
    'idx_app_stats_refresh_state_pending',
    'idx_apps_lower_app_id',
    'idx_org_stats_refresh_state_pending',
    'idx_build_requests_owner_org_created_at',
    'idx_devices_app_id_updated_at',
    'idx_webhook_deliveries_webhook_created_at',
    'idx_webhook_deliveries_webhook_status_created_at',
    'idx_deploy_history_channel_deployed_at_id',
    'idx_deploy_history_app_deployed_at_id',
    'idx_deploy_history_channel_app_created_at_id',
    'idx_stripe_info_active_paying_anchor_end',
    'idx_orgs_id_cover_customer_id',
    'idx_deleted_account_email',
    'idx_version_usage_app_version_time',
    'idx_version_usage_app_time_version',
    'idx_version_usage_timestamp',
    'idx_bandwidth_usage_app_time',
    'idx_orgs_lower_management_email',
    'idx_users_lower_email'
  )
ORDER BY c.relname
\gexec

SELECT pg_catalog.format('DROP INDEX CONCURRENTLY pgmq.%I;', c.relname)
FROM pg_catalog.pg_index AS i
JOIN pg_catalog.pg_class AS c ON c.oid = i.indexrelid
JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
JOIN pg_catalog.pg_class AS t ON t.oid = i.indrelid
JOIN pg_catalog.pg_namespace AS tn ON tn.oid = t.relnamespace
WHERE n.nspname = 'pgmq'
  AND tn.nspname = 'pgmq'
  AND t.relkind = 'r'
  AND t.relname LIKE 'q\_%' ESCAPE '\'
  AND NOT i.indisvalid
  AND c.relname = (t.relname || '_stuck_read_ct_idx')::pg_catalog.name
  AND pg_catalog.pg_has_role(CURRENT_USER, c.relowner, 'USAGE')
ORDER BY c.relname
\gexec

-- Guarded creation: emit CREATE INDEX CONCURRENTLY only when the target index does not yet
-- exist with indisvalid = true, avoiding table locks on steady-state deploys.
-- Each row executes as its own standalone statement via \gexec.
SELECT items.sql_stmt
FROM (
  VALUES
    -- 20261230021000_index_version_meta_storage_freshness.sql
    -- Only late arrivals need a second storage freshness index.
    (0, 'idx_version_meta_late_recorded',
      $idx$CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_version_meta_late_recorded ON public.version_meta (app_id, recorded_at) WHERE "timestamp" < recorded_at - interval '1 hour';$idx$),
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
      $idx$CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_channel_devices_normalized_device_id_app ON public.channel_devices USING btree (pg_catalog.lower(pg_catalog.btrim(device_id, E' \t\r\n')), app_id);$idx$),
    -- process_cron_stat_org_jobs(): partial indexes for pending app/org refresh state
    -- (app_stats_refresh_state_owner_org_updated_idx already exists in baseline),
    -- plus functional lower(app_id) index for /files preview fallback.
    (6, 'idx_app_stats_refresh_state_pending',
      'CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_app_stats_refresh_state_pending ON public.app_stats_refresh_state USING btree (owner_org, stats_refresh_requested_at) WHERE (stats_refresh_requested_at IS NOT NULL AND (stats_updated_at IS NULL OR stats_updated_at < stats_refresh_requested_at));'),
    (7, 'idx_apps_lower_app_id',
      'CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_apps_lower_app_id ON public.apps USING btree (pg_catalog.lower(app_id));'),
    (8, 'idx_org_stats_refresh_state_pending',
      'CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_org_stats_refresh_state_pending ON public.org_stats_refresh_state USING btree (org_id) WHERE (stats_refresh_requested_at IS NOT NULL AND (stats_updated_at IS NULL OR stats_refresh_requested_at > stats_updated_at));'),
    -- Release live series query (get_release_live_series.sql) on version_usage.
    (9, 'idx_version_usage_app_version_time',
      'CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_version_usage_app_version_time ON public.version_usage USING btree (app_id, version_name, "timestamp");'),
    -- Default read_version_usage (p_channel_id IS NULL, called by cron_stat_app).
    (10, 'idx_version_usage_app_time_version',
      'CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_version_usage_app_time_version ON public.version_usage USING btree (app_id, "timestamp", version_name);'),
    -- 1-minute window health scan in get_update_stats().
    (11, 'idx_version_usage_timestamp',
      'CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_version_usage_timestamp ON public.version_usage USING btree ("timestamp");'),
    -- Per-app bandwidth rollups (read_bandwidth_usage) and 30-day active-app scans (process_cron_stats_jobs).
    (12, 'idx_bandwidth_usage_app_time',
      'CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_bandwidth_usage_app_time ON public.bandwidth_usage USING btree (app_id, "timestamp");'),
    -- 20270101090000_stats_audit_builds_devices_indexes.sql (light tables only; see heavy section).
    (21, 'idx_build_requests_owner_org_created_at',
      'CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_build_requests_owner_org_created_at ON public.build_requests USING btree (owner_org, created_at DESC);'),
    -- Full (app_id, updated_at DESC) index for unfiltered device recency scans. The partial
    -- idx_devices_app_onboarding_signals_updated_at (ord 3) is kept: onboarding lookups need it.
    (22, 'idx_devices_app_id_updated_at',
      'CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_devices_app_id_updated_at ON public.devices USING btree (app_id, updated_at DESC);'),
    -- Webhook deliveries pagination and status-filtered listing/count queries.
    (16, 'idx_webhook_deliveries_webhook_created_at',
      'CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_webhook_deliveries_webhook_created_at ON public.webhook_deliveries USING btree (webhook_id, created_at DESC);'),
    (17, 'idx_webhook_deliveries_webhook_status_created_at',
      'CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_webhook_deliveries_webhook_status_created_at ON public.webhook_deliveries USING btree (webhook_id, status, created_at DESC);'),
    -- Deploy history channel/app timeline pagination and previous-deploy lookups.
    (18, 'idx_deploy_history_channel_deployed_at_id',
      'CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_deploy_history_channel_deployed_at_id ON public.deploy_history USING btree (channel_id, deployed_at DESC, id DESC);'),
    (19, 'idx_deploy_history_app_deployed_at_id',
      'CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_deploy_history_app_deployed_at_id ON public.deploy_history USING btree (app_id, deployed_at DESC, id DESC);'),
    (20, 'idx_deploy_history_channel_app_created_at_id',
      'CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_deploy_history_channel_app_created_at_id ON public.deploy_history USING btree (channel_id, app_id, created_at DESC, id DESC);'),
    -- get_orgs_v7: partial covering indexes for active paying stripe_info and orgs id -> customer_id rank lookup.
    (14, 'idx_stripe_info_active_paying_anchor_end',
      $idx$CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_stripe_info_active_paying_anchor_end ON public.stripe_info USING btree (subscription_anchor_end) INCLUDE (customer_id, canceled_at) WHERE (status = 'succeeded');$idx$),
    (15, 'idx_orgs_id_cover_customer_id',
      'CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_orgs_id_cover_customer_id ON public.orgs USING btree (id) INCLUDE (customer_id) WHERE (customer_id IS NOT NULL);'),
    -- Index for public.is_not_deleted(email_check) RLS/auth probes and restore_deleted_account() deletes.
    (13, 'idx_deleted_account_email',
      'CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_deleted_account_email ON public.deleted_account USING btree (email);'),
    -- Case-insensitive email lookups on public.orgs and public.users.
    (23, 'idx_orgs_lower_management_email',
      'CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_orgs_lower_management_email ON public.orgs USING btree (pg_catalog.lower(management_email));'),
    (24, 'idx_users_lower_email',
      'CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_users_lower_email ON public.users USING btree (pg_catalog.lower(email::text));')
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

-- Partial stuck-message indexes for cleanup_queue_messages (20270101070000_pgmq_cleanup_and_bounded_waker.sql).
-- Dynamic over existing pgmq.q_* tables so large/busy production queues build concurrently with zero write lock.
SELECT pg_catalog.format(
  'CREATE INDEX CONCURRENTLY IF NOT EXISTS %I ON pgmq.%I (msg_id) WHERE (read_ct > 5);',
  ((t.relname || '_stuck_read_ct_idx')::pg_catalog.name)::text,
  t.relname
)
FROM pg_catalog.pg_class AS t
JOIN pg_catalog.pg_namespace AS ns ON ns.oid = t.relnamespace
WHERE ns.nspname = 'pgmq'
  AND t.relkind = 'r'
  AND t.relname LIKE 'q\_%' ESCAPE '\'
  AND pg_catalog.pg_has_role(CURRENT_USER, t.relowner, 'USAGE')
  AND EXISTS (
    SELECT 1
    FROM pg_catalog.pg_attribute AS a
    WHERE a.attrelid = t.oid
      AND a.attname = 'read_ct'
      AND NOT a.attisdropped
  )
  AND EXISTS (
    SELECT 1
    FROM pg_catalog.pg_attribute AS a
    WHERE a.attrelid = t.oid
      AND a.attname = 'msg_id'
      AND NOT a.attisdropped
  )
  AND NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_index AS i
    JOIN pg_catalog.pg_class AS idx ON idx.oid = i.indexrelid
    JOIN pg_catalog.pg_namespace AS idx_ns ON idx_ns.oid = idx.relnamespace
    WHERE idx_ns.nspname = 'pgmq'
      AND idx.relname = (t.relname || '_stuck_read_ct_idx')::pg_catalog.name
      AND i.indisvalid
  )
ORDER BY t.relname
\gexec

-- Heavy builds (opt-in, see header). Each statement is independent and resumable: valid
-- indexes are skipped, only INVALID leftovers of these exact names are dropped, and the
-- builds run smallest table first so completed ones survive an interrupted run.
\if :include_heavy_indexes
SET client_connection_check_interval = '5s';

SELECT pg_catalog.format('DROP INDEX CONCURRENTLY public.%I;', c.relname)
FROM pg_catalog.pg_index AS i
JOIN pg_catalog.pg_class AS c ON c.oid = i.indexrelid
JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
WHERE n.nspname = 'public'
  AND NOT i.indisvalid
  AND c.relname IN (
    'idx_audit_logs_table_record_created_at',
    'idx_audit_logs_org_table_operation_created_at',
    'idx_stats_app_id_action_created_at',
    'idx_stats_app_id_version_name_created_at'
  )
ORDER BY c.relname
\gexec

SELECT items.sql_stmt
FROM (
  VALUES
    (100, 'idx_audit_logs_table_record_created_at',
      'CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_audit_logs_table_record_created_at ON public.audit_logs USING btree (table_name, record_id, created_at DESC);'),
    (101, 'idx_audit_logs_org_table_operation_created_at',
      'CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_audit_logs_org_table_operation_created_at ON public.audit_logs USING btree (org_id, table_name, operation, created_at DESC);'),
    (102, 'idx_stats_app_id_action_created_at',
      'CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_stats_app_id_action_created_at ON public.stats USING btree (app_id, action, created_at);'),
    (103, 'idx_stats_app_id_version_name_created_at',
      'CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_stats_app_id_version_name_created_at ON public.stats USING btree (app_id, version_name, created_at);')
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

RESET client_connection_check_interval;
\endif

-- Guarded ANALYZE: keep the outer guard catalog-only so completed rollouts take zero locks
-- on expression-indexed tables. Only when an expression index is valid and missing pg_stats
-- do we emit the DO block to check non-emptiness and run ANALYZE.
SELECT pg_catalog.format(
  $do$DO $an$ BEGIN IF EXISTS (SELECT 1 FROM public.%1$I LIMIT 1) THEN ANALYZE public.%1$I; END IF; END $an$;$do$,
  expr_idx.table_name
)
FROM (
  VALUES
    (1, 'channel_devices', 'idx_channel_devices_normalized_device_id_app'),
    (2, 'orgs', 'idx_orgs_lower_management_email'),
    (3, 'users', 'idx_users_lower_email')
) AS expr_idx(ord, table_name, index_name)
WHERE EXISTS (
  SELECT 1
  FROM pg_catalog.pg_index AS i
  JOIN pg_catalog.pg_class AS c ON c.oid = i.indexrelid
  JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public'
    AND c.relname = expr_idx.index_name
    AND i.indisvalid
)
AND NOT EXISTS (
  SELECT 1
  FROM pg_catalog.pg_stats
  WHERE schemaname = 'public'
    AND tablename = expr_idx.index_name
)
ORDER BY expr_idx.ord
\gexec

SELECT $do$DO $an$ BEGIN IF EXISTS (SELECT 1 FROM public.apps LIMIT 1) THEN ANALYZE public.apps; END IF; END $an$;$do$
WHERE EXISTS (
  SELECT 1
  FROM pg_catalog.pg_index AS i
  JOIN pg_catalog.pg_class AS c ON c.oid = i.indexrelid
  JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public'
    AND c.relname = 'idx_apps_lower_app_id'
    AND i.indisvalid
)
AND NOT EXISTS (
  SELECT 1
  FROM pg_catalog.pg_stats
  WHERE schemaname = 'public'
    AND tablename = 'idx_apps_lower_app_id'
)
\gexec

-- Guarded cleanup: drop superseded indexes only when their replacement exists and is valid.
SELECT pg_catalog.format('DROP INDEX CONCURRENTLY public.%I;', pairs.old_idx)
FROM (
  VALUES
    ('delta_files_entry_key_idx', 'delta_files_entry_key_cover_idx'),
    ('delta_files_path_key_idx', 'delta_files_path_key_cover_idx'),
    ('idx_channel_devices_app_normalized_device_id', 'idx_channel_devices_normalized_device_id_app'),
    ('idx_stats_app_id_action', 'idx_stats_app_id_action_created_at'),
    ('idx_stats_app_id_version_name', 'idx_stats_app_id_version_name_created_at'),
    ('idx_audit_logs_table_name', 'idx_audit_logs_table_record_created_at'),
    ('idx_build_requests_org', 'idx_build_requests_owner_org_created_at'),
    -- 20270101084000_index_webhook_deliveries_and_deploy_history.sql: leading-prefix duplicates.
    ('webhook_deliveries_webhook_id_idx', 'idx_webhook_deliveries_webhook_created_at'),
    ('deploy_history_app_id_idx', 'idx_deploy_history_app_deployed_at_id'),
    ('deploy_history_channel_app_idx', 'idx_deploy_history_channel_app_created_at_id')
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
-- scanned twice. Build only if missing. Never drop or replace an existing
-- upload index here: a separate name-based DROP can race a replacement even
-- after checking the OID, validity and active locks.
--
-- Manual DDL for this index MUST hold the same session lock as this script.
-- Recovery after interruption (direct psql session, autocommit, ON_ERROR_STOP):
--   SELECT pg_catalog.pg_try_advisory_lock(pg_catalog.hashtextextended('capgo:top_queries_concurrent_indexes', 0));
-- Continue ONLY if true. Verify no other builder is active and inspect the row:
--   SELECT indisvalid, pg_catalog.pg_get_indexdef(indexrelid) FROM pg_catalog.pg_index
--   WHERE indexrelid = pg_catalog.to_regclass('public.idx_app_versions_unfinished_upload');
-- Only for an invalid index with the exact intended definition below, run:
--   SET lock_timeout = '90s';
--   SET statement_timeout = '20min';
--   SET client_connection_check_interval = '5s';
--   SET max_parallel_maintenance_workers = 0;
--   REINDEX INDEX CONCURRENTLY public.idx_app_versions_unfinished_upload;
-- Close the session to release the lock, then rerun this script to verify.
-- Investigate mismatches separately. Never rebuild a valid replacement.
SELECT pg_catalog.to_regclass('public.idx_app_versions_unfinished_upload') IS NULL AS build_upload_index
\gset

\if :build_upload_index
SET client_connection_check_interval = '5s';
SET statement_timeout = '20min';
SET max_parallel_maintenance_workers = 0;
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_app_versions_unfinished_upload
ON public.app_versions (app_id) WHERE storage_provider = 'r2-direct' AND deleted = false;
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
    RAISE EXCEPTION 'Missing, invalid or unexpected idx_app_versions_unfinished_upload on public.app_versions'
      USING HINT = 'Follow coordinated recovery in scripts/ops/top_queries_concurrent_indexes.sql';
  END IF;
END
$$;

-- Guarded drop of dead indexes with no replacement (zero table lock on steady-state deploys).
SELECT 'DROP INDEX CONCURRENTLY IF EXISTS public.app_onboarding_refresh_schedule_idx;'
WHERE EXISTS (
  SELECT 1
  FROM pg_catalog.pg_class AS c
  JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public'
    AND c.relkind = 'i'
    AND c.relname = 'app_onboarding_refresh_schedule_idx'
)
\gexec


SELECT pg_catalog.pg_advisory_unlock(pg_catalog.hashtextextended('capgo:top_queries_concurrent_indexes', 0));
