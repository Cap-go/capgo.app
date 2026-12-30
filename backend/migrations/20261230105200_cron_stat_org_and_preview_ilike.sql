-- Optimize two high-frequency full-table-scan bottlenecks:
-- 1. public.process_cron_stat_org_jobs() (runs every minute under global cron advisory lock 1):
--    - Previously scanned all of public.org_stats_refresh_state, joined public.orgs for every
--      org, and ran correlated EXISTS/NOT EXISTS probes on public.app_stats_refresh_state and
--      pgmq.q_cron_stat_org for every idle org.
--    - Adds guarded partial indexes:
--        * idx_app_stats_refresh_state_completed_owner_org on public.app_stats_refresh_state
--        * idx_app_stats_refresh_state_pending on public.app_stats_refresh_state
--        * idx_org_stats_refresh_state_pending on public.org_stats_refresh_state
--      (pgmq.q_cron_stat_org_payload_org_id_idx already exists in baseline.)
--    - Rewrites process_cron_stat_org_jobs() to drive batch candidate discovery from pending
--      requested orgs UNION app-completed orgs with a materialized queued-org set, and only
--      locks/joins public.orgs for matched candidates while preserving SET search_path = '',
--      FOR UPDATE OF state SKIP LOCKED, ORDER BY org_id, batch cap, and in-loop re-checks.
-- 2. Public /files preview case-insensitive fallback lookup on public.apps:
--    - Adds guarded expression index idx_apps_lower_app_id on public.apps
--      (pg_catalog.lower(app_id)) so WHERE pg_catalog.lower(app_id) = pg_catalog.lower(:appId)
--      runs an O(log N) Index Scan instead of a full sequential scan of public.apps.
--
-- Companion zero-downtime concurrent index rollout for large production tables:
--   scripts/ops/top_queries_concurrent_indexes.sql

-- =============================================================================
-- Guarded inline index creation for empty/small databases (local, CI).
-- Tables are visited in alphabetical order with lock_timeout = '5s' so
-- automated release deploys never block live traffic on large tables.
-- =============================================================================

DO $$
DECLARE
  v_rows bigint;
  v_bytes bigint;
  v_valid boolean;
  v_item record;
  v_apps_indexed boolean := false;
BEGIN
  SET LOCAL lock_timeout = '5s';

  FOR v_item IN
    SELECT *
    FROM (VALUES
      (
        'app_stats_refresh_state',
        'idx_app_stats_refresh_state_completed_owner_org',
        100000::bigint,
        16777216::bigint,
        'CREATE INDEX IF NOT EXISTS idx_app_stats_refresh_state_completed_owner_org ON public.app_stats_refresh_state USING btree (owner_org, stats_updated_at DESC) WHERE (stats_updated_at IS NOT NULL)'
      ),
      (
        'app_stats_refresh_state',
        'idx_app_stats_refresh_state_pending',
        100000::bigint,
        16777216::bigint,
        'CREATE INDEX IF NOT EXISTS idx_app_stats_refresh_state_pending ON public.app_stats_refresh_state USING btree (owner_org, stats_refresh_requested_at) WHERE (stats_refresh_requested_at IS NOT NULL AND (stats_updated_at IS NULL OR stats_updated_at < stats_refresh_requested_at))'
      ),
      (
        'apps',
        'idx_apps_lower_app_id',
        100000::bigint,
        16777216::bigint,
        'CREATE INDEX IF NOT EXISTS idx_apps_lower_app_id ON public.apps USING btree (pg_catalog.lower(app_id))'
      ),
      (
        'org_stats_refresh_state',
        'idx_org_stats_refresh_state_pending',
        100000::bigint,
        16777216::bigint,
        'CREATE INDEX IF NOT EXISTS idx_org_stats_refresh_state_pending ON public.org_stats_refresh_state USING btree (org_id) WHERE (stats_refresh_requested_at IS NOT NULL AND (stats_updated_at IS NULL OR stats_refresh_requested_at > stats_updated_at))'
      )
    ) AS t(table_name, index_name, max_inline_rows, max_inline_bytes, create_sql)
  LOOP
    -- Recover any INVALID leftover from an earlier interrupted concurrent build.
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
        IF v_item.index_name = 'idx_apps_lower_app_id' THEN
          v_apps_indexed := true;
        END IF;
      EXCEPTION WHEN lock_not_available THEN
        RAISE NOTICE 'Skipping inline build of %.% because lock acquisition timed out; build concurrently via scripts/ops/top_queries_concurrent_indexes.sql',
          v_item.table_name, v_item.index_name;
      END;
    END IF;
  END LOOP;

  -- Populate expression stats for idx_apps_lower_app_id when built inline.
  IF v_apps_indexed THEN
    BEGIN
      ANALYZE public.apps;
    EXCEPTION WHEN lock_not_available THEN
      RAISE NOTICE 'Skipping ANALYZE public.apps because lock acquisition timed out';
    END;
  END IF;
END
$$;

-- =============================================================================
-- Optimized public.process_cron_stat_org_jobs()
-- =============================================================================

CREATE OR REPLACE FUNCTION public.process_cron_stat_org_jobs(
  p_batch_size integer DEFAULT 500,
  p_org_id uuid DEFAULT NULL::uuid
) RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  org_record record;
  v_completed_at timestamp without time zone;
  v_org_requested_at timestamp without time zone;
  v_org_updated_at timestamp without time zone;
  v_queued integer := 0;
  v_batch_size integer := LEAST(GREATEST(COALESCE(p_batch_size, 500), 1), 1000);
  v_candidate_org_ids uuid[];
BEGIN
  IF p_org_id IS NOT NULL THEN
    SELECT ARRAY[state.org_id]
    INTO v_candidate_org_ids
    FROM public.org_stats_refresh_state AS state
    WHERE state.org_id = p_org_id
      AND NOT EXISTS (
        SELECT 1
        FROM pgmq.q_cron_stat_org AS queued_job
        WHERE queued_job.message->'payload'->>'orgId' = state.org_id::text
      )
      AND (
        (
          state.stats_refresh_requested_at IS NOT NULL
          AND (state.stats_updated_at IS NULL OR state.stats_refresh_requested_at > state.stats_updated_at)
        )
        OR (
          (state.stats_refresh_requested_at IS NULL OR state.stats_refresh_requested_at <= state.stats_updated_at)
          AND EXISTS (
            SELECT 1
            FROM public.app_stats_refresh_state AS completed
            WHERE completed.owner_org = state.org_id
              AND completed.stats_updated_at IS NOT NULL
              AND (state.stats_updated_at IS NULL OR completed.stats_updated_at > state.stats_updated_at)
          )
          AND NOT EXISTS (
            SELECT 1
            FROM public.app_stats_refresh_state AS pending
            WHERE pending.owner_org = state.org_id
              AND pending.stats_refresh_requested_at IS NOT NULL
              AND (state.stats_updated_at IS NULL OR pending.stats_refresh_requested_at >= state.stats_updated_at)
              AND (pending.stats_updated_at IS NULL OR pending.stats_updated_at < pending.stats_refresh_requested_at)
          )
        )
      );
  ELSE
    WITH queued_orgs AS MATERIALIZED (
      SELECT DISTINCT (queued_job.message->'payload'->>'orgId') AS org_id_text
      FROM pgmq.q_cron_stat_org AS queued_job
      WHERE (queued_job.message->'payload'->>'orgId') IS NOT NULL
    ),
    candidate_org_ids AS (
      -- Branch 1: explicitly requested/pending org refreshes (idx_org_stats_refresh_state_pending)
      SELECT state.org_id
      FROM public.org_stats_refresh_state AS state
      WHERE state.stats_refresh_requested_at IS NOT NULL
        AND (state.stats_updated_at IS NULL OR state.stats_refresh_requested_at > state.stats_updated_at)
        AND NOT EXISTS (
          SELECT 1
          FROM queued_orgs AS q
          WHERE q.org_id_text = state.org_id::text
        )

      UNION

      -- Branch 2: orgs whose apps have a newer completed refresh and no pending apps
      -- (idx_app_stats_refresh_state_completed_owner_org + idx_app_stats_refresh_state_pending)
      SELECT state.org_id
      FROM (
        SELECT
          completed.owner_org,
          pg_catalog.max(completed.stats_updated_at) AS max_updated_at
        FROM public.app_stats_refresh_state AS completed
        WHERE completed.stats_updated_at IS NOT NULL
        GROUP BY completed.owner_org
      ) AS app_completed
      JOIN public.org_stats_refresh_state AS state
        ON state.org_id = app_completed.owner_org
      WHERE (state.stats_refresh_requested_at IS NULL OR state.stats_refresh_requested_at <= state.stats_updated_at)
        AND (state.stats_updated_at IS NULL OR app_completed.max_updated_at > state.stats_updated_at)
        AND NOT EXISTS (
          SELECT 1
          FROM queued_orgs AS q
          WHERE q.org_id_text = state.org_id::text
        )
        AND NOT EXISTS (
          SELECT 1
          FROM public.app_stats_refresh_state AS pending
          WHERE pending.owner_org = state.org_id
            AND pending.stats_refresh_requested_at IS NOT NULL
            AND (state.stats_updated_at IS NULL OR pending.stats_refresh_requested_at >= state.stats_updated_at)
            AND (pending.stats_updated_at IS NULL OR pending.stats_updated_at < pending.stats_refresh_requested_at)
        )
    )
    SELECT pg_catalog.array_agg(limited.org_id ORDER BY limited.org_id)
    INTO v_candidate_org_ids
    FROM (
      SELECT c.org_id
      FROM candidate_org_ids AS c
      ORDER BY c.org_id
      LIMIT GREATEST(v_batch_size * 2, 500)
    ) AS limited;
  END IF;

  IF COALESCE(pg_catalog.cardinality(v_candidate_org_ids), 0) = 0 THEN
    RETURN 0;
  END IF;

  FOR org_record IN
    SELECT state.org_id, org.customer_id
    FROM public.org_stats_refresh_state AS state
    JOIN public.orgs AS org ON org.id = state.org_id
    WHERE state.org_id = ANY(v_candidate_org_ids)
    ORDER BY state.org_id
    LIMIT v_batch_size
    FOR UPDATE OF state SKIP LOCKED
  LOOP
    SELECT state.stats_refresh_requested_at, state.stats_updated_at
    INTO v_org_requested_at, v_org_updated_at
    FROM public.org_stats_refresh_state AS state
    WHERE state.org_id = org_record.org_id;

    IF v_org_requested_at IS NOT NULL
      AND (v_org_updated_at IS NULL OR v_org_requested_at > v_org_updated_at) THEN
      IF NOT EXISTS (
        SELECT 1
        FROM pgmq.q_cron_stat_org AS queued_job
        WHERE queued_job.message->'payload'->>'orgId' = org_record.org_id::text
      ) THEN
        PERFORM public.queue_cron_stat_org_for_org(org_record.org_id, org_record.customer_id);
        v_queued := v_queued + 1;
      END IF;
      CONTINUE;
    END IF;

    SELECT pg_catalog.max(app_state.stats_updated_at)
    INTO v_completed_at
    FROM public.app_stats_refresh_state AS app_state
    WHERE app_state.owner_org = org_record.org_id
      AND app_state.stats_updated_at IS NOT NULL
      AND (v_org_updated_at IS NULL OR app_state.stats_updated_at > v_org_updated_at);

    IF v_completed_at IS NULL OR EXISTS (
      SELECT 1
      FROM public.app_stats_refresh_state AS pending
      WHERE pending.owner_org = org_record.org_id
        AND pending.stats_refresh_requested_at IS NOT NULL
        AND (v_org_updated_at IS NULL OR pending.stats_refresh_requested_at >= v_org_updated_at)
        AND (pending.stats_updated_at IS NULL OR pending.stats_updated_at < pending.stats_refresh_requested_at)
    ) OR EXISTS (
      SELECT 1
      FROM pgmq.q_cron_stat_org AS queued_job
      WHERE queued_job.message->'payload'->>'orgId' = org_record.org_id::text
    ) THEN
      CONTINUE;
    END IF;

    UPDATE public.org_stats_refresh_state
    SET stats_refresh_requested_at = v_completed_at
    WHERE org_id = org_record.org_id;

    PERFORM public.queue_cron_stat_org_for_org(org_record.org_id, org_record.customer_id);
    v_queued := v_queued + 1;
  END LOOP;

  RETURN v_queued;
END;
$$;
