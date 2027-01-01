-- 10WH R4-7: Bound pgmq waker counts and eliminate redundant scans in
-- cleanup_queue_messages.
--
-- Companion zero-downtime index script for large/busy production pgmq.q_*
-- tables: scripts/ops/top_queries_concurrent_indexes.sql
-- On small databases (local, CI), partial stuck-message indexes build inline
-- with a 500ms lock_timeout; on large production queues they emit a NOTICE
-- and skip so release deploys never take a write-blocking lock.

-- ============================================================================
-- 1. public.cleanup_queue_messages: single queue snapshot + active-set loop
-- ============================================================================

CREATE OR REPLACE FUNCTION public.cleanup_queue_messages(
    max_batches_total integer DEFAULT 1000000,
    batch_size integer DEFAULT 5000,
    max_runtime_ms integer DEFAULT 60000
) RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $_$
DECLARE
  v_archive_tables text[];
  v_queue_tables text[];
  v_archive_done boolean[];
  v_stuck_done boolean[];
  v_queue_count integer;
  cutoff timestamptz := pg_catalog.now() - INTERVAL '2 days';
  batches_used integer := 0;
  deleted_batch integer;
  deleted_archived_total bigint := 0;
  deleted_stuck_total bigint := 0;
  has_more boolean;
  v_max_batches integer := GREATEST(1, COALESCE(max_batches_total, 1000000));
  v_batch_size integer := GREATEST(1, COALESCE(batch_size, 5000));
  v_max_runtime_ms integer := GREATEST(1000, COALESCE(max_runtime_ms, 60000));
  started_at timestamptz := pg_catalog.clock_timestamp();
BEGIN
  PERFORM pg_catalog.set_config('statement_timeout', '0', true);

  -- Snapshot the queue list and archive sizes once per run instead of re-querying
  -- pgmq.list_queues() and pg_total_relation_size() on every outer loop pass.
  SELECT
    COALESCE(pg_catalog.array_agg(q.archive_table ORDER BY q.archive_bytes DESC, q.queue_name), ARRAY[]::text[]),
    COALESCE(pg_catalog.array_agg(q.queue_table ORDER BY q.archive_bytes DESC, q.queue_name), ARRAY[]::text[]),
    COALESCE(pg_catalog.array_agg(q.archive_rel IS NULL ORDER BY q.archive_bytes DESC, q.queue_name), ARRAY[]::boolean[]),
    COALESCE(pg_catalog.array_agg(q.queue_rel IS NULL ORDER BY q.archive_bytes DESC, q.queue_name), ARRAY[]::boolean[])
  INTO
    v_archive_tables,
    v_queue_tables,
    v_archive_done,
    v_stuck_done
  FROM (
    SELECT
      lq.queue_name,
      a_info.tbl AS archive_table,
      q_info.tbl AS queue_table,
      a_info.rel AS archive_rel,
      q_info.rel AS queue_rel,
      COALESCE(pg_catalog.pg_total_relation_size(a_info.rel), 0) AS archive_bytes
    FROM pgmq.list_queues() AS lq
    CROSS JOIN LATERAL (
      SELECT
        pg_catalog.lower('a_' || lq.queue_name) AS tbl,
        pg_catalog.to_regclass(pg_catalog.format('pgmq.%I', pg_catalog.lower('a_' || lq.queue_name))) AS rel
    ) AS a_info
    CROSS JOIN LATERAL (
      SELECT
        pg_catalog.lower('q_' || lq.queue_name) AS tbl,
        pg_catalog.to_regclass(pg_catalog.format('pgmq.%I', pg_catalog.lower('q_' || lq.queue_name))) AS rel
    ) AS q_info
  ) AS q;

  v_queue_count := COALESCE(pg_catalog.cardinality(v_archive_tables), 0);

  LOOP
    EXIT WHEN v_queue_count = 0;
    EXIT WHEN batches_used >= v_max_batches;
    EXIT WHEN (EXTRACT(EPOCH FROM (pg_catalog.clock_timestamp() - started_at)) * 1000) >= v_max_runtime_ms;
    has_more := false;

    FOR v_idx IN 1..v_queue_count LOOP
      EXIT WHEN batches_used >= v_max_batches;
      EXIT WHEN (EXTRACT(EPOCH FROM (pg_catalog.clock_timestamp() - started_at)) * 1000) >= v_max_runtime_ms;

      IF v_archive_done[v_idx] AND v_stuck_done[v_idx] THEN
        CONTINUE;
      END IF;

      IF NOT v_archive_done[v_idx] THEN
        EXECUTE pg_catalog.format(
          'DELETE FROM pgmq.%I
           WHERE ctid IN (
             SELECT ctid
             FROM pgmq.%I
             WHERE archived_at < $1
             LIMIT $2
           )',
          v_archive_tables[v_idx],
          v_archive_tables[v_idx]
        )
        USING cutoff, v_batch_size;

        GET DIAGNOSTICS deleted_batch = ROW_COUNT;
        IF deleted_batch > 0 THEN
          batches_used := batches_used + 1;
          deleted_archived_total := deleted_archived_total + deleted_batch;
          has_more := true;
        ELSE
          v_archive_done[v_idx] := true;
        END IF;
      END IF;

      EXIT WHEN batches_used >= v_max_batches;
      EXIT WHEN (EXTRACT(EPOCH FROM (pg_catalog.clock_timestamp() - started_at)) * 1000) >= v_max_runtime_ms;

      IF NOT v_stuck_done[v_idx] THEN
        EXECUTE pg_catalog.format(
          'DELETE FROM pgmq.%I
           WHERE ctid IN (
             SELECT ctid
             FROM pgmq.%I
             WHERE read_ct > 5
             LIMIT $1
           )',
          v_queue_tables[v_idx],
          v_queue_tables[v_idx]
        )
        USING v_batch_size;

        GET DIAGNOSTICS deleted_batch = ROW_COUNT;
        IF deleted_batch > 0 THEN
          batches_used := batches_used + 1;
          deleted_stuck_total := deleted_stuck_total + deleted_batch;
          has_more := true;
        ELSE
          v_stuck_done[v_idx] := true;
        END IF;
      END IF;
    END LOOP;

    EXIT WHEN NOT has_more;
  END LOOP;

  RAISE NOTICE
    'cleanup_queue_messages: archived_deleted=% stuck_deleted=% batches_used=%/% batch_size=% runtime_ms=% budget_ms=%',
    deleted_archived_total,
    deleted_stuck_total,
    batches_used,
    v_max_batches,
    v_batch_size,
    (EXTRACT(EPOCH FROM (pg_catalog.clock_timestamp() - started_at)) * 1000)::bigint,
    v_max_runtime_ms;
END;
$_$;

-- =============================================================================
-- 2. Partial indexes on pgmq.q_* (msg_id) WHERE read_ct > 5
-- =============================================================================

DO $$
DECLARE
  v_table record;
  v_idx_name text;
  v_rows bigint;
  v_bytes bigint;
  v_valid boolean;
  v_prev_lock_timeout text := pg_catalog.current_setting('lock_timeout');
  v_max_inline_rows CONSTANT bigint := 100000;
  v_max_inline_bytes CONSTANT bigint := 16777216;
BEGIN
  IF pg_catalog.to_regnamespace('pgmq') IS NULL THEN
    RETURN;
  END IF;

  FOR v_table IN
    SELECT
      c.oid,
      c.relname,
      c.reltuples,
      c.relowner
    FROM pg_catalog.pg_class AS c
    INNER JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
    WHERE n.nspname = 'pgmq'
      AND c.relkind = 'r'
      AND c.relname LIKE 'q\_%' ESCAPE '\'
      AND EXISTS (
        SELECT 1
        FROM pg_catalog.pg_attribute AS a
        WHERE a.attrelid = c.oid
          AND a.attname = 'read_ct'
          AND NOT a.attisdropped
      )
      AND EXISTS (
        SELECT 1
        FROM pg_catalog.pg_attribute AS a
        WHERE a.attrelid = c.oid
          AND a.attname = 'msg_id'
          AND NOT a.attisdropped
      )
    ORDER BY c.relname
  LOOP
    v_idx_name := ((v_table.relname || '_stuck_read_ct_idx')::pg_catalog.name)::text;

    IF NOT pg_catalog.pg_has_role(CURRENT_USER, v_table.relowner, 'USAGE') THEN
      RAISE NOTICE 'Skipping inline build of pgmq.% on pgmq.% because current role does not own table',
        v_idx_name, v_table.relname;
      CONTINUE;
    END IF;

    -- Remove any INVALID leftover from a failed concurrent build before checking.
    IF EXISTS (
      SELECT 1
      FROM pg_catalog.pg_class AS idx
      INNER JOIN pg_catalog.pg_namespace AS ns ON ns.oid = idx.relnamespace
      INNER JOIN pg_catalog.pg_index AS i ON i.indexrelid = idx.oid
      WHERE ns.nspname = 'pgmq'
        AND idx.relname = v_idx_name
        AND NOT i.indisvalid
    ) THEN
      BEGIN
        SET LOCAL lock_timeout = '500ms';
        EXECUTE pg_catalog.format('DROP INDEX pgmq.%I', v_idx_name);
        PERFORM pg_catalog.set_config('lock_timeout', v_prev_lock_timeout, true);
      EXCEPTION WHEN lock_not_available OR deadlock_detected OR insufficient_privilege THEN
        RAISE NOTICE 'Skipping inline drop of invalid index pgmq.% because lock/deadlock/privilege failed; handle via scripts/ops/top_queries_concurrent_indexes.sql',
          v_idx_name;
        CONTINUE;
      END;
    END IF;

    SELECT EXISTS (
      SELECT 1
      FROM pg_catalog.pg_class AS idx
      INNER JOIN pg_catalog.pg_namespace AS ns ON ns.oid = idx.relnamespace
      INNER JOIN pg_catalog.pg_index AS i ON i.indexrelid = idx.oid
      WHERE ns.nspname = 'pgmq'
        AND idx.relname = v_idx_name
        AND i.indisvalid
    ) INTO v_valid;

    IF v_valid THEN
      CONTINUE;
    END IF;

    SELECT
      CASE
        WHEN v_table.reltuples >= 0 THEN v_table.reltuples::bigint
        ELSE COALESCE(s.n_live_tup, 0)::bigint
      END,
      pg_catalog.pg_relation_size(v_table.oid)
    INTO v_rows, v_bytes
    FROM (SELECT 1) AS _one
    LEFT JOIN pg_catalog.pg_stat_user_tables AS s ON s.relid = v_table.oid;

    IF COALESCE(v_rows, 0) > v_max_inline_rows
       OR COALESCE(v_bytes, 0) > v_max_inline_bytes THEN
      RAISE NOTICE 'Skipping inline build of pgmq.% on pgmq.% (% est. rows > % or % bytes > %). Build concurrently via scripts/ops/top_queries_concurrent_indexes.sql',
        v_idx_name, v_table.relname, v_rows, v_max_inline_rows, v_bytes, v_max_inline_bytes;
    ELSE
      BEGIN
        SET LOCAL lock_timeout = '500ms';
        EXECUTE pg_catalog.format(
          'CREATE INDEX IF NOT EXISTS %I ON pgmq.%I (msg_id) WHERE (read_ct > 5)',
          v_idx_name,
          v_table.relname
        );
        PERFORM pg_catalog.set_config('lock_timeout', v_prev_lock_timeout, true);
      EXCEPTION WHEN lock_not_available OR deadlock_detected OR insufficient_privilege THEN
        RAISE NOTICE 'Skipping inline build of pgmq.% on pgmq.% because lock/deadlock/privilege failed; build concurrently via scripts/ops/top_queries_concurrent_indexes.sql',
          v_idx_name, v_table.relname;
      END;
    END IF;
  END LOOP;
END
$$;

-- Also teach plain-SQL pgmq.create_non_partitioned(text) to create the partial
-- stuck-message index on newly created queues. Guarded so extension-owned or
-- non-owned pgmq installations are never touched and never fail.
DO $$
DECLARE
  v_proc_oid oid := pg_catalog.to_regprocedure('pgmq.create_non_partitioned(text)');
  v_is_ext boolean;
  v_can_replace boolean;
  v_has_headers boolean;
  v_headers_col text;
BEGIN
  IF v_proc_oid IS NULL THEN
    RETURN;
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_depend AS d
    WHERE d.classid = 'pg_catalog.pg_proc'::regclass
      AND d.objid = v_proc_oid
      AND d.deptype = 'e'
  ) INTO v_is_ext;

  SELECT
    pg_catalog.pg_has_role(CURRENT_USER, p.proowner, 'USAGE')
    AND pg_catalog.has_schema_privilege(CURRENT_USER, 'pgmq', 'CREATE')
  INTO v_can_replace
  FROM pg_catalog.pg_proc AS p
  WHERE p.oid = v_proc_oid;

  IF v_is_ext OR NOT COALESCE(v_can_replace, false) THEN
    RAISE NOTICE 'Skipping pgmq.create_non_partitioned(text) update (extension-owned or insufficient privileges)';
    RETURN;
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_type AS t
    INNER JOIN pg_catalog.pg_namespace AS n ON n.oid = t.typnamespace
    INNER JOIN pg_catalog.pg_attribute AS a ON a.attrelid = t.typrelid
    WHERE n.nspname = 'pgmq'
      AND t.typname = 'message_record'
      AND a.attname = 'headers'
      AND NOT a.attisdropped
  ) INTO v_has_headers;

  v_headers_col := CASE
    WHEN v_has_headers THEN E',\n        headers JSONB'
    ELSE ''
  END;

  BEGIN
    EXECUTE pg_catalog.format($fn$
      CREATE OR REPLACE FUNCTION pgmq.create_non_partitioned(queue_name text) RETURNS void
      LANGUAGE plpgsql
      SET search_path TO ''
      AS $body$
      DECLARE
        qtable TEXT := pgmq.format_table_name(queue_name, 'q');
        qtable_seq TEXT := qtable || '_msg_id_seq';
        atable TEXT := pgmq.format_table_name(queue_name, 'a');
      BEGIN
        PERFORM pgmq.validate_queue_name(queue_name);

        EXECUTE pg_catalog.format(
          $QUERY$
          CREATE TABLE IF NOT EXISTS pgmq.%%I (
              msg_id BIGINT PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
              read_ct INT DEFAULT 0 NOT NULL,
              enqueued_at TIMESTAMP WITH TIME ZONE DEFAULT pg_catalog.now() NOT NULL,
              vt TIMESTAMP WITH TIME ZONE NOT NULL,
              message JSONB%s
          )
          $QUERY$,
          qtable
        );

        EXECUTE pg_catalog.format(
          $QUERY$
          CREATE TABLE IF NOT EXISTS pgmq.%%I (
            msg_id BIGINT PRIMARY KEY,
            read_ct INT DEFAULT 0 NOT NULL,
            enqueued_at TIMESTAMP WITH TIME ZONE DEFAULT pg_catalog.now() NOT NULL,
            archived_at TIMESTAMP WITH TIME ZONE DEFAULT pg_catalog.now() NOT NULL,
            vt TIMESTAMP WITH TIME ZONE NOT NULL,
            message JSONB%s
          );
          $QUERY$,
          atable
        );

        IF pgmq._extension_exists('pgmq') AND NOT pgmq._belongs_to_pgmq(qtable) THEN
            EXECUTE pg_catalog.format('ALTER EXTENSION pgmq ADD TABLE pgmq.%%I', qtable);
            EXECUTE pg_catalog.format('ALTER EXTENSION pgmq ADD SEQUENCE pgmq.%%I', qtable_seq);
        END IF;

        IF pgmq._extension_exists('pgmq') AND NOT pgmq._belongs_to_pgmq(atable) THEN
            EXECUTE pg_catalog.format('ALTER EXTENSION pgmq ADD TABLE pgmq.%%I', atable);
        END IF;

        EXECUTE pg_catalog.format(
          $QUERY$
          CREATE INDEX IF NOT EXISTS %%I ON pgmq.%%I (vt ASC);
          $QUERY$,
          qtable || '_vt_idx', qtable
        );

        EXECUTE pg_catalog.format(
          $QUERY$
          CREATE INDEX IF NOT EXISTS %%I ON pgmq.%%I (msg_id) WHERE (read_ct > 5);
          $QUERY$,
          ((qtable || '_stuck_read_ct_idx')::pg_catalog.name)::text, qtable
        );

        EXECUTE pg_catalog.format(
          $QUERY$
          CREATE INDEX IF NOT EXISTS %%I ON pgmq.%%I (archived_at);
          $QUERY$,
          'archived_at_idx_' || queue_name, atable
        );

        EXECUTE pg_catalog.format(
          $QUERY$
          INSERT INTO pgmq.meta (queue_name, is_partitioned, is_unlogged)
          VALUES (%%L, false, false)
          ON CONFLICT
          DO NOTHING;
          $QUERY$,
          queue_name
        );
      END;
      $body$;
    $fn$, v_headers_col, v_headers_col);
  EXCEPTION WHEN insufficient_privilege THEN
    RAISE NOTICE 'Skipping pgmq.create_non_partitioned(text) update (insufficient privileges)';
  END;
END
$$;

-- =============================================================================
-- 3. public.process_function_queue(text, integer): bounded ready-row count
-- =============================================================================

CREATE OR REPLACE FUNCTION public.process_function_queue(
    queue_name text,
    batch_size integer DEFAULT 950
) RETURNS void
LANGUAGE plpgsql
SET search_path TO ''
AS $_$
DECLARE
  calls_needed int;
  effective_batch_size int := batch_size;
  count_limit bigint;
  headers jsonb;
  queue_size bigint;
  request_timeout_ms int;
  url text;
  onboarding_queue boolean := queue_name = 'cron_onboarding_refresh_apps';
  awaited_queue boolean := queue_name = 'cron_onboarding_refresh_apps';
BEGIN
  IF onboarding_queue THEN
    effective_batch_size := LEAST(effective_batch_size, 4);
  END IF;

  -- calls_needed is capped at 10 (or 1 when awaited), so scanning past
  -- 10 * effective_batch_size ready rows can never change the result.
  count_limit := CASE
    WHEN awaited_queue THEN 1::bigint
    ELSE GREATEST(COALESCE(effective_batch_size, 1), 1)::bigint * 10
  END;

  -- Bind the cutoff and limit as parameters: clock_timestamp() is volatile, so inline
  -- it would be re-evaluated per row and could not bound the vt index scan.
  EXECUTE pg_catalog.format(
    'SELECT pg_catalog.count(*) FROM (SELECT 1 FROM pgmq.%I WHERE vt <= $1 LIMIT $2) AS ready_rows',
    'q_' || queue_name
  )
  INTO queue_size
  USING pg_catalog.clock_timestamp(), count_limit;

  IF queue_size > 0 THEN
    headers := pg_catalog.jsonb_build_object(
      'Content-Type', 'application/json',
      'apisecret', public.get_apikey()
    );
    request_timeout_ms := CASE
      WHEN awaited_queue THEN 100000
      WHEN queue_name = 'on_manifest_create' THEN 60000
      ELSE 8000
    END;
    url := public.get_db_url() || '/functions/v1/triggers/queue_consumer/sync';

    calls_needed := LEAST(
      pg_catalog.ceil(queue_size / effective_batch_size::double precision)::int,
      10
    );

    IF awaited_queue THEN
      calls_needed := 1;
    END IF;

    PERFORM public.http_dispatch_post(
      p_target := queue_name,
      p_url := url,
      p_headers := headers,
      p_body := pg_catalog.jsonb_build_object(
        'queue_name', queue_name,
        'batch_size', effective_batch_size,
        'wait_for_completion', awaited_queue
      ),
      p_timeout_ms := request_timeout_ms,
      p_calls := calls_needed
    );
  END IF;
END;
$_$;

-- =============================================================================
-- 4. public.wake_cron_bandwidth_zone_queue(): O(1) EXISTS ready-row probe
-- =============================================================================

CREATE OR REPLACE FUNCTION public.wake_cron_bandwidth_zone_queue() RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $_$
DECLARE
  now_ts timestamptz := pg_catalog.clock_timestamp();
  queue_size bigint;
  cron_batch_size integer;
BEGIN
  -- Bind clock_timestamp() via a local variable so Postgres bounds the scan on
  -- q_cron_bandwidth_zone_vt_idx and stops after the first visible message.
  SELECT CASE
    WHEN EXISTS (
      SELECT 1
      FROM pgmq.q_cron_bandwidth_zone
      WHERE vt <= now_ts
    ) THEN 1
    ELSE 0
  END
  INTO queue_size;

  IF queue_size > 0 THEN
    SELECT batch_size
    INTO cron_batch_size
    FROM public.cron_tasks
    WHERE name = 'zone_bandwidth_queue';

    IF cron_batch_size IS NULL THEN
      cron_batch_size := 2;
    END IF;

    PERFORM public.http_dispatch_post(
      p_target := 'cron_bandwidth_zone',
      p_url := public.get_db_url() || '/functions/v1/triggers/queue_consumer/sync',
      p_headers := pg_catalog.jsonb_build_object(
        'Content-Type', 'application/json',
        'apisecret', public.get_apikey()
      ),
      p_body := pg_catalog.jsonb_build_object(
        'queue_name', 'cron_bandwidth_zone',
        'batch_size', cron_batch_size,
        'wait_for_completion', false
      ),
      p_timeout_ms := 8000,
      p_calls := 1
    );
  END IF;
END;
$_$;

COMMENT ON FUNCTION public.wake_cron_bandwidth_zone_queue() IS
'Cron drain for cron_bandwidth_zone: one consumer wakeup per tick '
'when the queue holds visible messages.';
