-- Fix cron_stat_app never_read_stale 503s and missed minute/hourly cron ticks:
-- 1. Track the last processed UTC minute in public.cron_scheduler_state instead
--    of gating minute/hourly/daily cron tasks on `EXTRACT(SECOND FROM NOW())::int < 10`,
--    which skipped 5-6 consecutive minutes every ~113 minutes due to pg_cron
--    10s phase drift and numeric->int rounding (9.50 -> 10).
-- 2. Release process_cron_stats_jobs() batches at 20 apps/min (down from 25/min,
--    increasing catch-up/on-demand headroom within the 30/min Analytics Engine
--    budget) and align staggered vt slots to clean minute boundaries so slots
--    cannot miss a consumer tick or bunch into double bursts.
-- 3. Order pgmq.read by (vt ASC, msg_id ASC) so earlier-readable messages
--    (e.g. on-demand dashboard refreshes or missed slots) are never starved
--    behind lower-msg_id staggered messages whose delayed slots open later.

-- ---------------------------------------------------------------------------
-- 1. Singleton minute-watermark state + reliable process_all_cron_tasks()
-- ---------------------------------------------------------------------------

CREATE TABLE public.cron_scheduler_state (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  last_minute_run timestamptz NOT NULL DEFAULT '-infinity'::timestamptz
);

INSERT INTO public.cron_scheduler_state (id, last_minute_run)
VALUES (true, pg_catalog.date_trunc('minute', pg_catalog.clock_timestamp()))
ON CONFLICT (id) DO NOTHING;

ALTER TABLE public.cron_scheduler_state OWNER TO postgres;
ALTER TABLE public.cron_scheduler_state ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Deny all direct access"
  ON public.cron_scheduler_state
  AS RESTRICTIVE
  FOR ALL
  TO PUBLIC
  USING (false)
  WITH CHECK (false);

REVOKE ALL ON TABLE public.cron_scheduler_state FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.cron_scheduler_state TO service_role;

CREATE OR REPLACE FUNCTION public.process_all_cron_tasks() RETURNS void
LANGUAGE plpgsql
SET search_path TO ''
AS $$
DECLARE
  task RECORD;
  queue_names text[];
  should_run boolean;
  lock_acquired boolean;
  task_started_at timestamptz;
  task_duration_ms numeric;
  current_minute_ts timestamptz;
  prev_minute_ts timestamptz;
  due_minutes timestamptz[];
BEGIN
  lock_acquired := pg_catalog.pg_try_advisory_lock(1);

  IF NOT lock_acquired THEN
    RAISE NOTICE 'process_all_cron_tasks: skipped, another instance is already running';
    RETURN;
  END IF;

  BEGIN
    INSERT INTO public.cron_scheduler_state (id, last_minute_run)
    VALUES (true, '-infinity'::timestamptz)
    ON CONFLICT (id) DO NOTHING;

    SELECT last_minute_run
    INTO prev_minute_ts
    FROM public.cron_scheduler_state
    WHERE id = true
    FOR UPDATE;

    current_minute_ts := pg_catalog.date_trunc('minute', pg_catalog.clock_timestamp());

    IF prev_minute_ts <> '-infinity'::timestamptz THEN
      prev_minute_ts := pg_catalog.date_trunc('minute', prev_minute_ts);
    END IF;

    IF prev_minute_ts > current_minute_ts THEN
      RAISE WARNING 'process_all_cron_tasks: cron_scheduler_state.last_minute_run (%) is ahead of current minute (%), resetting watermark',
        prev_minute_ts, current_minute_ts;
      due_minutes := ARRAY[current_minute_ts];

      UPDATE public.cron_scheduler_state
      SET last_minute_run = current_minute_ts
      WHERE id = true;
    ELSIF current_minute_ts > prev_minute_ts THEN
      IF prev_minute_ts = '-infinity'::timestamptz
         OR prev_minute_ts < current_minute_ts - INTERVAL '15 minutes' THEN
        due_minutes := ARRAY[current_minute_ts];
      ELSE
        SELECT COALESCE(pg_catalog.array_agg(m.ts ORDER BY m.ts), ARRAY[current_minute_ts])
        INTO due_minutes
        FROM pg_catalog.generate_series(
          prev_minute_ts + INTERVAL '1 minute',
          current_minute_ts,
          INTERVAL '1 minute'
        ) AS m(ts);
      END IF;

      UPDATE public.cron_scheduler_state
      SET last_minute_run = current_minute_ts
      WHERE id = true;
    ELSE
      due_minutes := ARRAY[]::timestamptz[];
    END IF;

    FOR task IN SELECT * FROM public.cron_tasks WHERE enabled = true ORDER BY id LOOP
      should_run := false;

      IF task.second_interval IS NOT NULL THEN
        should_run := true;
      ELSIF task.minute_interval IS NOT NULL THEN
        should_run := EXISTS (
          SELECT 1
          FROM pg_catalog.unnest(due_minutes) AS m(ts)
          WHERE EXTRACT(MINUTE FROM pg_catalog.timezone('UTC', m.ts))::int % task.minute_interval = 0
        );
      ELSIF task.hour_interval IS NOT NULL THEN
        should_run := EXISTS (
          SELECT 1
          FROM pg_catalog.unnest(due_minutes) AS m(ts)
          WHERE EXTRACT(HOUR FROM pg_catalog.timezone('UTC', m.ts))::int % task.hour_interval = 0
            AND EXTRACT(MINUTE FROM pg_catalog.timezone('UTC', m.ts))::int = COALESCE(task.run_at_minute, 0)
        );
      ELSIF task.run_at_hour IS NOT NULL THEN
        should_run := EXISTS (
          SELECT 1
          FROM pg_catalog.unnest(due_minutes) AS m(ts)
          WHERE EXTRACT(HOUR FROM pg_catalog.timezone('UTC', m.ts))::int = task.run_at_hour
            AND EXTRACT(MINUTE FROM pg_catalog.timezone('UTC', m.ts))::int = COALESCE(task.run_at_minute, 0)
            AND (
              task.run_on_dow IS NULL
              OR EXTRACT(DOW FROM pg_catalog.timezone('UTC', m.ts))::int = task.run_on_dow
            )
            AND (
              task.run_on_day IS NULL
              OR EXTRACT(DAY FROM pg_catalog.timezone('UTC', m.ts))::int = task.run_on_day
            )
        );
      END IF;

      IF should_run THEN
        task_started_at := pg_catalog.clock_timestamp();
        BEGIN
          CASE task.task_type
            WHEN 'function' THEN
              EXECUTE 'SELECT ' || task.target;

            WHEN 'queue' THEN
              PERFORM public.enqueue_cron_tick(
                task.target,
                COALESCE(task.payload, pg_catalog.jsonb_build_object('function_name', task.target))
              );

            WHEN 'function_queue' THEN
              SELECT pg_catalog.array_agg(value::text) INTO queue_names
              FROM pg_catalog.jsonb_array_elements_text(task.target::jsonb);

              IF task.batch_size IS NOT NULL THEN
                PERFORM public.process_function_queue(queue_names, task.batch_size);
              ELSE
                PERFORM public.process_function_queue(queue_names);
              END IF;
          END CASE;
        EXCEPTION
          WHEN query_canceled THEN
            RAISE WARNING 'cron task "%" canceled (timeout): %', task.name, SQLERRM;
          WHEN OTHERS THEN
            RAISE WARNING 'cron task "%" failed: %', task.name, SQLERRM;
        END;
        task_duration_ms := EXTRACT(EPOCH FROM (pg_catalog.clock_timestamp() - task_started_at)) * 1000;
        IF task_duration_ms >= 1000 THEN
          RAISE WARNING 'cron task "%" slow: duration_ms=%', task.name, pg_catalog.round(task_duration_ms);
        END IF;
      END IF;
    END LOOP;

    IF EXISTS (
      SELECT 1
      FROM pg_catalog.unnest(due_minutes) AS m(ts)
      WHERE EXTRACT(MINUTE FROM pg_catalog.timezone('UTC', m.ts))::int % 5 = 0
    ) THEN
      PERFORM public.enqueue_cron_tick(
        'cron_rollout_auto_pause',
        pg_catalog.jsonb_build_object(
          'function_name', 'cron_rollout_auto_pause',
          'function_type', 'cloudflare'
        )
      );
    END IF;

    task_started_at := pg_catalog.clock_timestamp();
    PERFORM public.process_function_queue(ARRAY['cron_rollout_auto_pause']);
    task_duration_ms := EXTRACT(EPOCH FROM (pg_catalog.clock_timestamp() - task_started_at)) * 1000;
    IF task_duration_ms >= 1000 THEN
      RAISE WARNING 'cron task "cron_rollout_auto_pause dispatch" slow: duration_ms=%', pg_catalog.round(task_duration_ms);
    END IF;
  EXCEPTION WHEN OTHERS THEN
    PERFORM pg_catalog.pg_advisory_unlock(1);
    RAISE;
  END;

  PERFORM pg_catalog.pg_advisory_unlock(1);
END;
$$;

ALTER FUNCTION public.process_all_cron_tasks() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.process_all_cron_tasks() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.process_all_cron_tasks() TO service_role;

-- ---------------------------------------------------------------------------
-- 2. Stagger stats_jobs at 20/min aligned to clean minute boundaries
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.process_cron_stats_jobs()
RETURNS void
LANGUAGE plpgsql
SET search_path TO ''
AS $$
DECLARE
  -- stat_app_queue drains up to 30/min; release 20/min so catch-ups and
  -- immediate dashboard refreshes keep 10/min of spare capacity.
  v_per_minute CONSTANT integer := 20;
  v_now_utc timestamp without time zone := pg_catalog.timezone('UTC', pg_catalog.clock_timestamp());
  v_refresh_ttl CONSTANT interval := INTERVAL '5 minutes';
  v_app_ids character varying[];
  v_org_ids uuid[];
  v_queue_app_ids character varying[];
  v_queue_org_ids uuid[];
  v_slot record;
  v_terminal_org record;
  v_send_start timestamp with time zone;
  v_base_minute timestamp with time zone;
  v_slot_delay_seconds integer;
BEGIN
  WITH active_apps AS (
    SELECT DISTINCT av.app_id
    FROM public.app_versions av
    WHERE av.created_at >= pg_catalog.now() - INTERVAL '30 days'

    UNION

    SELECT DISTINCT dm.app_id
    FROM public.daily_mau dm
    WHERE dm.date >= pg_catalog.now() - INTERVAL '30 days' AND dm.mau > 0

    UNION

    SELECT DISTINCT du.app_id
    FROM public.device_usage du
    WHERE du.timestamp >= pg_catalog.now() - INTERVAL '30 days'

    UNION

    SELECT DISTINCT bu.app_id
    FROM public.bandwidth_usage bu
    WHERE bu.timestamp >= pg_catalog.now() - INTERVAL '30 days'

    UNION

    -- Native builds are billable usage too: apps that only build (no bundle,
    -- no devices) must still refresh their org's plan status.
    SELECT DISTINCT bt.app_id
    FROM public.daily_build_time bt
    WHERE bt.date >= (pg_catalog.now() - INTERVAL '30 days')::date

    UNION

    -- Cloud terminal minutes are billable usage: an app used only through the
    -- terminal must still refresh its org's plan status and terminal overage.
    -- Only while the app still belongs to the org the minutes are billed to;
    -- otherwise the org is refreshed directly below.
    SELECT DISTINCT ts.app_id
    FROM public.terminal_sessions ts
    INNER JOIN public.apps terminal_app
      ON terminal_app.app_id = ts.app_id
      AND terminal_app.owner_org = ts.owner_org
    WHERE ts.status = 'ended'
      AND ts.billed_at >= pg_catalog.now() - INTERVAL '30 days'

    UNION

    SELECT a.app_id
    FROM public.apps a
    INNER JOIN public.orgs o ON o.id = a.owner_org
    LEFT JOIN public.stripe_info si ON si.customer_id = o.customer_id
    LEFT JOIN public.app_stats_refresh_state s ON s.app_id = a.app_id
    WHERE (si.status = 'succeeded' OR o.has_usage_credits)
      AND (s.stats_updated_at IS NULL
        OR s.stats_updated_at < pg_catalog.timezone('UTC', pg_catalog.now()) - INTERVAL '20 hours')
      AND (
        -- The usage cycle rolled over since the plan was last calculated:
        -- refresh once so an idle org does not keep last cycle's overage flags.
        -- Use the computed monthly cycle (yearly plans and credit-only orgs
        -- roll monthly), not the raw Stripe anchor.
        EXISTS (
          SELECT 1
          FROM public.org_stats_refresh_state org_state
          CROSS JOIN LATERAL public.billing_cycle_for_anchor(
            si.subscription_anchor_start,
            si.subscription_anchor_end,
            pg_catalog.now()
          ) AS cycle
          WHERE org_state.org_id = a.owner_org
            AND org_state.plan_calculated_at < cycle.cycle_start
        )
        OR EXISTS (
          SELECT 1
          FROM public.app_versions stored
          WHERE stored.app_id = a.app_id
            AND stored.deleted = false
        )
        OR EXISTS (
          -- An event written after how far the latest storage refresh
          -- calculated (it read version_meta up to there), not after
          -- stats_updated_at (its completion): a removal while a refresh ran,
          -- or one recorded late and dated at the deletion (before that
          -- cutoff), still gets refreshed. recorded_at is set at insert, not
          -- commit: an event recorded up to 1 hour before the cutoff may not
          -- have been visible to that refresh (these writes run in short,
          -- statement-timeout-bound transactions), so it is refreshed once
          -- more.
          SELECT 1
          FROM public.version_meta event
          WHERE event.app_id = a.app_id
            AND event.recorded_at > COALESCE(
              (
                SELECT pg_catalog.timezone('UTC', max(refresh.calculated_until)) - interval '1 hour'
                FROM public.daily_storage_hourly_refreshes refresh
                WHERE refresh.app_id = a.app_id
                  AND refresh.owner_org = a.owner_org
              ),
              '-infinity'::timestamp
            )
        )
      )
  )
  SELECT
    pg_catalog.array_agg(a.app_id ORDER BY a.app_id),
    pg_catalog.array_agg(a.owner_org ORDER BY a.app_id)
  INTO v_app_ids, v_org_ids
  FROM active_apps
  INNER JOIN public.apps a ON a.app_id = active_apps.app_id;

  -- Terminal minutes of an app that was deleted or moved to another org stay billed to the
  -- session's org (terminal_sessions.owner_org), which the app jobs above no longer reach:
  -- refresh that org's plan status and terminal overage with an org job.
  FOR v_terminal_org IN
    SELECT DISTINCT ts.owner_org, o.customer_id
    FROM public.terminal_sessions ts
    INNER JOIN public.orgs o ON o.id = ts.owner_org
    LEFT JOIN public.org_stats_refresh_state org_state ON org_state.org_id = ts.owner_org
    WHERE ts.status = 'ended'
      AND ts.billed_at >= pg_catalog.now() - INTERVAL '30 days'
      AND NOT EXISTS (
        SELECT 1 FROM public.apps a
        WHERE a.app_id = ts.app_id
          AND a.owner_org = ts.owner_org
      )
      AND (org_state.stats_updated_at IS NULL OR org_state.stats_updated_at < v_now_utc - v_refresh_ttl)
      AND (org_state.stats_refresh_requested_at IS NULL OR org_state.stats_refresh_requested_at < v_now_utc - v_refresh_ttl)
  LOOP
    PERFORM public.queue_cron_stat_org_for_org(v_terminal_org.owner_org, v_terminal_org.customer_id);
  END LOOP;

  IF v_app_ids IS NULL THEN
    RETURN;
  END IF;

  INSERT INTO public.org_stats_refresh_state (org_id)
  SELECT DISTINCT org_ids.org_id
  FROM pg_catalog.unnest(v_org_ids) AS org_ids(org_id)
  ON CONFLICT ON CONSTRAINT org_stats_refresh_state_pkey DO NOTHING;

  PERFORM 1
  FROM public.org_stats_refresh_state s
  WHERE s.org_id = ANY(v_org_ids)
  ORDER BY s.org_id
  FOR UPDATE;

  WITH requested AS (
    INSERT INTO public.app_stats_refresh_state (app_id, owner_org, stats_refresh_requested_at)
    SELECT candidate.app_id, candidate.owner_org, v_now_utc
    FROM ROWS FROM (pg_catalog.unnest(v_app_ids), pg_catalog.unnest(v_org_ids)) AS candidate(app_id, owner_org)
    LEFT JOIN public.app_stats_refresh_state s ON s.app_id = candidate.app_id
    WHERE (s.stats_updated_at IS NULL OR s.stats_updated_at < v_now_utc - v_refresh_ttl)
      AND (s.stats_refresh_requested_at IS NULL OR s.stats_refresh_requested_at < v_now_utc - v_refresh_ttl)
    ON CONFLICT (app_id) DO UPDATE
    SET owner_org = EXCLUDED.owner_org,
        stats_refresh_requested_at = EXCLUDED.stats_refresh_requested_at
    WHERE (app_stats_refresh_state.stats_updated_at IS NULL
        OR app_stats_refresh_state.stats_updated_at < v_now_utc - v_refresh_ttl)
      AND (app_stats_refresh_state.stats_refresh_requested_at IS NULL
        OR app_stats_refresh_state.stats_refresh_requested_at < v_now_utc - v_refresh_ttl)
    RETURNING app_id, owner_org
  )
  SELECT
    pg_catalog.array_agg(requested.app_id ORDER BY requested.app_id),
    pg_catalog.array_agg(requested.owner_org ORDER BY requested.app_id)
  INTO v_queue_app_ids, v_queue_org_ids
  FROM requested
  WHERE NOT EXISTS (
    SELECT 1 FROM pgmq.q_cron_stat_app queued_job
    WHERE queued_job.message->'payload'->>'appId' = requested.app_id
  );

  IF v_queue_app_ids IS NULL THEN
    RETURN;
  END IF;

  v_send_start := pg_catalog.clock_timestamp();
  v_base_minute := pg_catalog.date_trunc('minute', v_send_start)
    + CASE
        WHEN EXTRACT(SECOND FROM v_send_start) >= 50 THEN INTERVAL '1 minute'
        ELSE INTERVAL '0 seconds'
      END;

  FOR v_slot IN
    SELECT
      ((queued.position - 1) / v_per_minute)::integer AS slot,
      pg_catalog.array_agg(pg_catalog.jsonb_build_object(
        'function_name', 'cron_stat_app',
        'function_type', 'cloudflare',
        'payload', pg_catalog.jsonb_build_object(
          'appId', queued.app_id,
          'orgId', queued.owner_org,
          'todayOnly', false
        )
      ) ORDER BY queued.position) AS messages
    FROM ROWS FROM (pg_catalog.unnest(v_queue_app_ids), pg_catalog.unnest(v_queue_org_ids)) WITH ORDINALITY AS queued(app_id, owner_org, position)
    GROUP BY 1
    ORDER BY 1
  LOOP
    IF v_slot.slot = 0 THEN
      v_slot_delay_seconds := 0;
    ELSE
      v_slot_delay_seconds := GREATEST(
        0,
        pg_catalog.floor(
          EXTRACT(EPOCH FROM (
            v_base_minute + pg_catalog.make_interval(mins => v_slot.slot) - pg_catalog.clock_timestamp()
          ))
        )::integer
      );
    END IF;
    PERFORM pgmq.send_batch('cron_stat_app', v_slot.messages, v_slot_delay_seconds);
  END LOOP;
END;
$$;

ALTER FUNCTION public.process_cron_stats_jobs() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.process_cron_stats_jobs() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.process_cron_stats_jobs() TO service_role;

-- ---------------------------------------------------------------------------
-- 3. Order pgmq.read by (vt ASC, msg_id ASC)
-- ---------------------------------------------------------------------------

DO $$
DECLARE
  has_headers boolean;
  returning_cols text;
BEGIN
  IF pg_catalog.to_regprocedure('pgmq.read(text,integer,integer,jsonb)') IS NOT NULL THEN
    SELECT EXISTS (
      SELECT 1
      FROM pg_catalog.pg_type t
      JOIN pg_catalog.pg_namespace n ON n.oid = t.typnamespace
      JOIN pg_catalog.pg_attribute a ON a.attrelid = t.typrelid
      WHERE n.nspname = 'pgmq'
        AND t.typname = 'message_record'
        AND a.attname = 'headers'
        AND NOT a.attisdropped
    ) INTO has_headers;

    returning_cols := CASE
      WHEN has_headers THEN 'm.msg_id, m.read_ct, m.enqueued_at, m.vt, m.message, m.headers'
      ELSE 'm.msg_id, m.read_ct, m.enqueued_at, m.vt, m.message'
    END;

    EXECUTE pg_catalog.format($fn$
      CREATE OR REPLACE FUNCTION pgmq.read(
        queue_name text,
        vt integer,
        qty integer,
        conditional jsonb DEFAULT '{}'::jsonb
      )
      RETURNS SETOF pgmq.message_record
      LANGUAGE plpgsql
      SET search_path = ''
      AS $function$
      DECLARE
          sql TEXT;
          qtable TEXT := pgmq.format_table_name(queue_name, 'q');
      BEGIN
          sql := pg_catalog.format(
              $QUERY$
              WITH cte AS
              (
                  SELECT msg_id
                  FROM pgmq.%%I
                  WHERE vt <= pg_catalog.clock_timestamp() AND CASE
                      WHEN %%L != '{}'::jsonb THEN (message @> %%2$L)::integer
                      ELSE 1
                  END = 1
                  ORDER BY vt ASC, msg_id ASC
                  LIMIT $1
                  FOR UPDATE SKIP LOCKED
              )
              UPDATE pgmq.%%I m
              SET
                  vt = pg_catalog.clock_timestamp() + %%L,
                  read_ct = read_ct + 1
              FROM cte
              WHERE m.msg_id = cte.msg_id
              RETURNING %s;
              $QUERY$,
              qtable, conditional, qtable, pg_catalog.make_interval(secs => vt)
          );
          RETURN QUERY EXECUTE sql USING qty;
      END;
      $function$;
    $fn$, returning_cols);
  ELSIF pg_catalog.to_regprocedure('pgmq.read(text,integer,integer)') IS NOT NULL THEN
    EXECUTE $fn$
      CREATE OR REPLACE FUNCTION pgmq.read(
        queue_name text,
        vt integer,
        qty integer
      )
      RETURNS SETOF pgmq.message_record
      LANGUAGE plpgsql
      SECURITY DEFINER
      SET search_path = ''
      AS $function$
      BEGIN
        IF queue_name ~ '\$|;|--|''' THEN
          RAISE EXCEPTION 'queue name contains invalid characters: $, ;, --, or ''';
        END IF;
        RETURN QUERY EXECUTE pg_catalog.format(
          $QUERY$
          WITH cte AS (
            SELECT msg_id
            FROM pgmq.%I
            WHERE vt <= pg_catalog.clock_timestamp()
            ORDER BY vt ASC, msg_id ASC
            LIMIT $1
            FOR UPDATE SKIP LOCKED
          )
          UPDATE pgmq.%I m
          SET
            vt = pg_catalog.clock_timestamp() + pg_catalog.make_interval(secs => $2),
            read_ct = read_ct + 1
          FROM cte
          WHERE m.msg_id = cte.msg_id
          RETURNING m.msg_id, m.read_ct, m.enqueued_at, m.vt, m.message
          $QUERY$,
          'q_' || queue_name,
          'q_' || queue_name
        ) USING qty, vt;
      END;
      $function$;
    $fn$;
  END IF;
END;
$$;
