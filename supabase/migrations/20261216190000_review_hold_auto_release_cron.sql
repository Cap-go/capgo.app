-- Partial index for fast cron lookups of channels with active review holds.
CREATE INDEX IF NOT EXISTS idx_channels_review_hold_versions_active
  ON public.channels (app_id, id)
  WHERE (pg_catalog.cardinality(review_hold_versions) > 0);

-- Wakes /triggers/cron_review_hold_release via http_dispatch_outbox only when at
-- least one iOS channel currently has an active review hold (index-only probe).
CREATE OR REPLACE FUNCTION public.wake_review_hold_release() RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM public.channels c
    WHERE pg_catalog.cardinality(c.review_hold_versions) > 0
      AND c.ios = true
    LIMIT 1
  ) THEN
    RETURN;
  END IF;

  PERFORM public.http_dispatch_post(
    p_target := 'cron_review_hold_release',
    p_url := public.get_db_url() || '/functions/v1/triggers/cron_review_hold_release',
    p_headers := pg_catalog.jsonb_build_object(
      'Content-Type', 'application/json',
      'apisecret', public.get_apikey()
    ),
    p_body := pg_catalog.jsonb_build_object('wake', true),
    p_timeout_ms := 15000
  );
END;
$$;

ALTER FUNCTION public.wake_review_hold_release() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.wake_review_hold_release() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.wake_review_hold_release() TO service_role;

COMMENT ON FUNCTION public.wake_review_hold_release() IS 'Dispatches /triggers/cron_review_hold_release when at least one iOS channel has review_hold_versions populated (uses idx_channels_review_hold_versions_active).';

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

    IF EXISTS (
      SELECT 1
      FROM pg_catalog.unnest(due_minutes) AS m(ts)
      WHERE EXTRACT(MINUTE FROM pg_catalog.timezone('UTC', m.ts))::int % 15 = 0
    ) THEN
      BEGIN
        PERFORM public.wake_review_hold_release();
      EXCEPTION WHEN OTHERS THEN
        RAISE WARNING 'cron task "wake_review_hold_release" failed: %', SQLERRM;
      END;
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
