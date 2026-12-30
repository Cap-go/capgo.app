-- Refreshing the console's charts waited for three timers before the new numbers
-- could show: the stat_app_queue minute tick, the produce_org_stats_jobs minute
-- tick, then the org_stats_queue 10 second tick. Wake each consumer as soon as
-- its work is queued. The ticks stay and pick up anything a wake misses.
--
-- http_dispatch_post writes the wake in the same transaction as the job, so no
-- consumer can start before the job is committed.

CREATE FUNCTION private.wake_manual_stat_app_refresh()
RETURNS void
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_now CONSTANT timestamp with time zone := pg_catalog.clock_timestamp();
  v_ready integer;
BEGIN
  -- More than one manual slot (10 apps) ready means a backlog or a scheduled
  -- slot: leave it to stat_app_queue, which reads at most 30 apps per minute.
  SELECT pg_catalog.count(*)::integer
  INTO v_ready
  FROM (SELECT 1 FROM pgmq.q_cron_stat_app q WHERE q.vt <= v_now LIMIT 11) AS ready;

  IF v_ready BETWEEN 1 AND 10 THEN
    PERFORM public.process_function_queue('cron_stat_app', 3);
  END IF;
EXCEPTION WHEN OTHERS THEN
  -- The minute tick still reads the job: never fail the refresh.
  RAISE WARNING 'chart refresh wake failed: %', SQLERRM;
END;
$$;

ALTER FUNCTION private.wake_manual_stat_app_refresh() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.wake_manual_stat_app_refresh() FROM PUBLIC, anon, authenticated, service_role;

-- Same body as 20261229123000, plus the wake once something was queued.
CREATE OR REPLACE FUNCTION public.request_org_chart_refresh(org_id uuid)
RETURNS TABLE(
  requested_at timestamp without time zone,
  queued_app_ids character varying[],
  queued_count integer,
  skipped_count integer,
  scheduled_until timestamp without time zone
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  -- stat_app_queue drains up to 30/min and process_cron_stats_jobs releases
  -- 20/min; release 10/min here so large org refreshes keep headroom and a
  -- mid-minute slot 0 + slot 1 trigger stays <= 20/min.
  v_per_minute CONSTANT integer := 10;
  v_refresh_ttl CONSTANT interval := INTERVAL '5 minutes';
  v_request_started_at timestamp without time zone := pg_catalog.timezone('UTC', pg_catalog.clock_timestamp());
  v_queued_app_ids character varying[] := ARRAY[]::character varying[];
  v_queued_count integer := 0;
  v_total_count integer := 0;
  v_org_requested_at_before timestamp without time zone;
  v_org_manual_requested_at timestamp without time zone;
  v_org_stats_updated_at timestamp without time zone;
  v_org_scheduled_until_before timestamp without time zone;
  v_pending_manual_since timestamp without time zone;
  v_generation_started_at timestamp without time zone;
  v_max_generation_age interval;
  v_max_effective_vt timestamp with time zone;
  v_existing_org_max_vt timestamp with time zone;
  v_new_scheduled_until timestamp without time zone;
  v_promoted_moved_count integer := 0;
  v_promoted_max_vt timestamp with time zone;
  v_send_start timestamp with time zone;
  v_base_minute timestamp with time zone;
  v_unread_manual_count integer := 0;
  v_unread_manual_start timestamp with time zone;
  v_unread_manual_rem integer := 0;
  v_tail_minute timestamp with time zone;
  v_tail_slot_count integer := 0;
  v_slot_offset integer := 0;
  v_cursor_minute timestamp with time zone;
  v_cursor_used integer := 0;
  v_slot_added integer := 0;
  v_last_cursor_minute timestamp with time zone;
  v_last_cursor_used integer := 0;
  v_slot_cursor_minute timestamp with time zone;
  v_slot_cursor_used integer := 0;
  v_max_parked_manual_vt timestamp with time zone;
  v_start_minute timestamp with time zone;
  v_has_parked_manual boolean := false;
  v_slot_target_vt timestamp with time zone;
  v_slot_delay_seconds integer;
  v_enqueued_app_ids character varying[];
  v_promoted_app_ids character varying[];
  v_due_app_ids character varying[];
  v_slot_messages jsonb[];
  v_slot record;
BEGIN
  IF request_org_chart_refresh.org_id IS NULL THEN
    RAISE EXCEPTION 'Org ID is required';
  END IF;

  PERFORM 1
  FROM public.orgs o
  WHERE o.id = request_org_chart_refresh.org_id;
  IF NOT FOUND THEN
    IF public.is_internal_request_role(public.current_request_role()) THEN
      RAISE EXCEPTION 'Organization not found';
    END IF;
    RAISE EXCEPTION 'Organization access denied';
  END IF;

  IF NOT public.is_internal_request_role(public.current_request_role())
    AND NOT public.rbac_check_permission_request(
      public.rbac_perm_org_read(),
      request_org_chart_refresh.org_id,
      NULL::character varying,
      NULL::bigint
    )
  THEN
    RAISE EXCEPTION 'Organization access denied';
  END IF;

  INSERT INTO public.org_stats_refresh_state (org_id)
  VALUES (request_org_chart_refresh.org_id)
  ON CONFLICT ON CONSTRAINT org_stats_refresh_state_pkey DO NOTHING;

  SELECT
    GREATEST(state.manual_refresh_requested_at, state.stats_refresh_requested_at),
    state.manual_refresh_requested_at,
    state.stats_updated_at,
    state.manual_refresh_scheduled_until
  INTO
    v_org_requested_at_before,
    v_org_manual_requested_at,
    v_org_stats_updated_at,
    v_org_scheduled_until_before
  FROM public.org_stats_refresh_state state
  WHERE state.org_id = request_org_chart_refresh.org_id
  FOR UPDATE;

  SELECT pg_catalog.count(*)::integer
  INTO v_total_count
  FROM public.apps a
  WHERE a.owner_org = request_org_chart_refresh.org_id;

  -- Bound how long an active generation anchor can stay alive so overlapping
  -- failing apps cannot indefinitely block healthy apps from manual refreshes.
  -- Measure the extension from manual_refresh_requested_at (not the oldest
  -- manualGenerationStartedAt) so repeated calls cannot keep an anchor open
  -- indefinitely under persistent failures.
  v_max_generation_age := pg_catalog.make_interval(
    mins => pg_catalog.ceil(GREATEST(v_total_count, 1) / v_per_minute::double precision)::integer + 10
  );
  IF v_org_manual_requested_at IS NOT NULL
    AND v_org_scheduled_until_before IS NOT NULL
    AND v_org_scheduled_until_before > v_org_manual_requested_at
    AND (v_org_stats_updated_at IS NULL OR v_org_stats_updated_at < v_org_manual_requested_at)
  THEN
    v_max_generation_age := GREATEST(
      v_max_generation_age,
      (v_org_scheduled_until_before - v_org_manual_requested_at) + INTERVAL '10 minutes'
    );
  END IF;

  -- Treat an active staggered manual org refresh as a single generation so
  -- repeat visits after the 5-minute TTL do not re-enqueue apps that already
  -- completed while later slots of that generation are still queued. Carry
  -- the generation start timestamp in queued manual payloads so that even if
  -- all originally queued apps finish while a mid-stagger app is still
  -- queued, the boundary stays anchored until the active generation drains.
  SELECT pg_catalog.min(
    LEAST(
      NULLIF(q.message->'payload'->>'manualGenerationStartedAt', '')::timestamp without time zone,
      s.stats_refresh_requested_at
    )
  )
  INTO v_pending_manual_since
  FROM public.apps a
  INNER JOIN public.app_stats_refresh_state s ON s.app_id = a.app_id
  INNER JOIN pgmq.q_cron_stat_app q
    ON q.message->'payload'->>'appId' = a.app_id
   AND q.message->'payload'->>'orgId' = request_org_chart_refresh.org_id::text
  WHERE a.owner_org = request_org_chart_refresh.org_id
    AND s.stats_refresh_requested_at IS NOT NULL
    AND (s.stats_updated_at IS NULL OR s.stats_updated_at < s.stats_refresh_requested_at)
    AND COALESCE((q.message->'payload'->>'manualOrgRefresh')::boolean, false) = true
    AND LEAST(
      NULLIF(q.message->'payload'->>'manualGenerationStartedAt', '')::timestamp without time zone,
      s.stats_refresh_requested_at
    ) >= v_request_started_at - v_max_generation_age;

  v_generation_started_at := COALESCE(v_pending_manual_since, v_request_started_at);

  -- Serialize global manual-refresh slot allocation across organizations and
  -- keep minute-slot reservations durable after messages are consumed.
  INSERT INTO private.manual_stat_app_refresh_cursor (id)
  VALUES (true)
  ON CONFLICT (id) DO NOTHING;

  SELECT c.slot_minute, c.slot_used
  INTO v_cursor_minute, v_cursor_used
  FROM private.manual_stat_app_refresh_cursor c
  WHERE c.id = true
  FOR UPDATE;

  v_send_start := pg_catalog.clock_timestamp();
  v_base_minute := pg_catalog.date_trunc('minute', v_send_start + INTERVAL '10 seconds');

  IF v_cursor_minute < v_base_minute THEN
    v_start_minute := v_base_minute;
    v_slot_offset := 0;
  ELSE
    v_start_minute := v_cursor_minute;
    v_slot_offset := v_cursor_used;
  END IF;

  SELECT
    pg_catalog.count(*) FILTER (WHERE q.read_ct = 0)::integer,
    pg_catalog.max(q.vt) FILTER (WHERE q.read_ct = 0 AND q.vt > v_send_start)
  INTO v_unread_manual_count, v_max_parked_manual_vt
  FROM pgmq.q_cron_stat_app q
  WHERE COALESCE((q.message->'payload'->>'manualOrgRefresh')::boolean, false) = true
    AND COALESCE((q.message->'payload'->>'retainedCronSlot')::boolean, false) = false;

  v_unread_manual_start := v_base_minute + pg_catalog.make_interval(mins => v_unread_manual_count / v_per_minute);
  v_unread_manual_rem := v_unread_manual_count % v_per_minute;

  IF v_unread_manual_start > v_start_minute THEN
    v_start_minute := v_unread_manual_start;
    v_slot_offset := v_unread_manual_rem;
  ELSIF v_unread_manual_start = v_start_minute THEN
    v_slot_offset := GREATEST(v_slot_offset, v_unread_manual_rem);
  END IF;

  IF v_max_parked_manual_vt IS NOT NULL THEN
    v_tail_minute := pg_catalog.date_trunc('minute', v_max_parked_manual_vt + INTERVAL '10 seconds');
    SELECT pg_catalog.count(*)::integer
    INTO v_tail_slot_count
    FROM pgmq.q_cron_stat_app q
    WHERE COALESCE((q.message->'payload'->>'manualOrgRefresh')::boolean, false) = true
      AND COALESCE((q.message->'payload'->>'retainedCronSlot')::boolean, false) = false
      AND q.read_ct = 0
      AND q.vt > v_send_start
      AND pg_catalog.date_trunc('minute', q.vt + INTERVAL '10 seconds') = v_tail_minute;

    IF v_tail_slot_count >= v_per_minute THEN
      v_tail_minute := v_tail_minute + pg_catalog.make_interval(mins => v_tail_slot_count / v_per_minute);
      v_tail_slot_count := v_tail_slot_count % v_per_minute;
    END IF;

    IF v_tail_minute > v_start_minute THEN
      v_start_minute := v_tail_minute;
      v_slot_offset := v_tail_slot_count;
    ELSIF v_tail_minute = v_start_minute THEN
      v_slot_offset := GREATEST(v_slot_offset, v_tail_slot_count);
    END IF;
  END IF;

  IF v_slot_offset >= v_per_minute THEN
    v_start_minute := v_start_minute + pg_catalog.make_interval(mins => v_slot_offset / v_per_minute);
    v_slot_offset := v_slot_offset % v_per_minute;
  END IF;

  v_has_parked_manual := (v_start_minute > v_base_minute);

  FOR v_slot IN
    WITH candidates AS (
      SELECT
        a.app_id,
        CASE
          WHEN NOT parked.has_any
            AND (s.stats_refresh_requested_at IS NULL OR s.stats_refresh_requested_at < v_request_started_at - v_refresh_ttl)
          THEN 'enqueue'
          WHEN parked.is_parked
            AND (
              v_org_manual_requested_at IS NULL
              OR s.stats_refresh_requested_at IS NULL
              OR s.stats_refresh_requested_at > v_org_manual_requested_at
            )
          THEN 'promote'
        END AS action
      FROM public.apps a
      LEFT JOIN public.app_stats_refresh_state s ON s.app_id = a.app_id
      LEFT JOIN LATERAL (
        SELECT
          pg_catalog.count(*) > 0 AS has_any,
          COALESCE(
            pg_catalog.bool_or(
              q.read_ct = 0
              AND q.vt > v_send_start
              AND COALESCE((q.message->'payload'->>'manualOrgRefresh')::boolean, false) = false
            ),
            false
          ) AS is_parked
        FROM pgmq.q_cron_stat_app q
        WHERE q.message->'payload'->>'appId' = a.app_id
      ) AS parked ON true
      WHERE a.owner_org = request_org_chart_refresh.org_id
        AND (
          s.stats_updated_at IS NULL
          OR (
            s.stats_updated_at < v_request_started_at - v_refresh_ttl
            AND (v_pending_manual_since IS NULL OR s.stats_updated_at < v_pending_manual_since)
          )
        )
    ),
    numbered AS (
      SELECT
        c.app_id,
        c.action,
        pg_catalog.row_number() OVER (ORDER BY c.app_id) AS position
      FROM candidates c
      WHERE c.action IS NOT NULL
    )
    SELECT
      ((n.position - 1 + v_slot_offset) / v_per_minute)::integer AS slot,
      pg_catalog.array_agg(n.app_id ORDER BY n.app_id) FILTER (WHERE n.action = 'enqueue') AS enqueue_app_ids,
      pg_catalog.array_agg(n.app_id ORDER BY n.app_id) FILTER (WHERE n.action = 'promote') AS promote_app_ids
    FROM numbered n
    GROUP BY 1
    ORDER BY 1
  LOOP
    v_slot_added := 0;
    IF v_slot.slot = 0 AND NOT v_has_parked_manual THEN
      v_slot_target_vt := pg_catalog.clock_timestamp();
      v_slot_delay_seconds := 0;
    ELSE
      v_slot_target_vt := v_start_minute + pg_catalog.make_interval(mins => v_slot.slot);
      v_slot_delay_seconds := GREATEST(
        0,
        pg_catalog.floor(EXTRACT(EPOCH FROM (v_slot_target_vt - pg_catalog.clock_timestamp())))::integer
      );
    END IF;

    IF v_slot.enqueue_app_ids IS NOT NULL THEN
      WITH enqueued AS (
        INSERT INTO public.app_stats_refresh_state (app_id, owner_org, stats_refresh_requested_at)
        SELECT
          a.app_id,
          a.owner_org,
          v_request_started_at
        FROM pg_catalog.unnest(v_slot.enqueue_app_ids) AS candidate(app_id)
        INNER JOIN public.apps a
          ON a.app_id = candidate.app_id
          AND a.owner_org = request_org_chart_refresh.org_id
        LEFT JOIN public.app_stats_refresh_state s ON s.app_id = a.app_id
        WHERE (
            s.stats_updated_at IS NULL
            OR (
              s.stats_updated_at < v_request_started_at - v_refresh_ttl
              AND (v_pending_manual_since IS NULL OR s.stats_updated_at < v_pending_manual_since)
            )
          )
          AND (s.stats_refresh_requested_at IS NULL OR s.stats_refresh_requested_at < v_request_started_at - v_refresh_ttl)
        ON CONFLICT (app_id) DO UPDATE
        SET owner_org = EXCLUDED.owner_org,
            stats_refresh_requested_at = EXCLUDED.stats_refresh_requested_at
        WHERE (
            public.app_stats_refresh_state.stats_updated_at IS NULL
            OR (
              public.app_stats_refresh_state.stats_updated_at < v_request_started_at - v_refresh_ttl
              AND (v_pending_manual_since IS NULL OR public.app_stats_refresh_state.stats_updated_at < v_pending_manual_since)
            )
          )
          AND (public.app_stats_refresh_state.stats_refresh_requested_at IS NULL
            OR public.app_stats_refresh_state.stats_refresh_requested_at < v_request_started_at - v_refresh_ttl)
        RETURNING app_id
      )
      SELECT pg_catalog.array_agg(enqueued.app_id ORDER BY enqueued.app_id)
      INTO v_enqueued_app_ids
      FROM enqueued
      WHERE NOT EXISTS (
        SELECT 1
        FROM pgmq.q_cron_stat_app queued_job
        WHERE queued_job.message->'payload'->>'appId' = enqueued.app_id
      );

      IF v_enqueued_app_ids IS NOT NULL THEN
        SELECT pg_catalog.array_agg(
          pg_catalog.jsonb_build_object(
            'function_name', 'cron_stat_app',
            'function_type', 'cloudflare',
            'payload', pg_catalog.jsonb_build_object(
              'appId', enq.app_id,
              'orgId', request_org_chart_refresh.org_id,
              'todayOnly', false,
              'manualOrgRefresh', true,
              'manualGenerationStartedAt', pg_catalog.to_char(v_generation_started_at, 'YYYY-MM-DD"T"HH24:MI:SS.US')
            )
          )
          ORDER BY enq.app_id
        )
        INTO v_slot_messages
        FROM pg_catalog.unnest(v_enqueued_app_ids) AS enq(app_id);

        PERFORM pgmq.send_batch('cron_stat_app', v_slot_messages, v_slot_delay_seconds);

        v_queued_app_ids := v_queued_app_ids || v_enqueued_app_ids;
        v_queued_count := v_queued_count + pg_catalog.cardinality(v_enqueued_app_ids);
        v_slot_added := v_slot_added + pg_catalog.cardinality(v_enqueued_app_ids);
        v_max_effective_vt := GREATEST(
          COALESCE(v_max_effective_vt, v_slot_target_vt),
          v_slot_target_vt
        );
      END IF;
    END IF;

    IF v_slot.promote_app_ids IS NOT NULL THEN
      WITH promoted AS (
        UPDATE pgmq.q_cron_stat_app queued_job
        SET vt = LEAST(queued_job.vt, v_slot_target_vt),
            message = pg_catalog.jsonb_set(
              queued_job.message,
              ARRAY['payload'],
              COALESCE(queued_job.message->'payload', '{}'::jsonb) || pg_catalog.jsonb_build_object(
                'manualOrgRefresh', true,
                'manualGenerationStartedAt', pg_catalog.to_char(v_generation_started_at, 'YYYY-MM-DD"T"HH24:MI:SS.US'),
                'retainedCronSlot', (queued_job.vt <= v_slot_target_vt)
              ),
              true
            )
        WHERE queued_job.message->'payload'->>'appId' = ANY(v_slot.promote_app_ids)
          AND queued_job.message->'payload'->>'orgId' = request_org_chart_refresh.org_id::text
          AND queued_job.read_ct = 0
          AND queued_job.vt > v_send_start
          AND COALESCE((queued_job.message->'payload'->>'manualOrgRefresh')::boolean, false) = false
          AND EXISTS (
            SELECT 1
            FROM public.apps a
            WHERE a.app_id = (queued_job.message->'payload'->>'appId')
              AND a.owner_org = request_org_chart_refresh.org_id
          )
        RETURNING
          (queued_job.message->'payload'->>'appId')::character varying AS app_id,
          NOT COALESCE((queued_job.message->'payload'->>'retainedCronSlot')::boolean, false) AS moved_to_slot,
          queued_job.vt AS effective_vt
      ),
      distinct_promoted AS (
        SELECT
          promoted.app_id,
          pg_catalog.bool_or(promoted.moved_to_slot) AS moved_to_slot,
          pg_catalog.max(promoted.effective_vt) AS effective_vt
        FROM promoted
        GROUP BY promoted.app_id
      ),
      stamped AS (
        INSERT INTO public.app_stats_refresh_state (app_id, owner_org, stats_refresh_requested_at)
        SELECT a.app_id, a.owner_org, v_request_started_at
        FROM distinct_promoted dp
        INNER JOIN public.apps a
          ON a.app_id = dp.app_id
          AND a.owner_org = request_org_chart_refresh.org_id
        ON CONFLICT (app_id) DO UPDATE
        SET owner_org = EXCLUDED.owner_org,
            stats_refresh_requested_at = EXCLUDED.stats_refresh_requested_at
        RETURNING app_id
      )
      SELECT
        pg_catalog.array_agg(stamped.app_id ORDER BY stamped.app_id),
        pg_catalog.count(*) FILTER (WHERE dp.moved_to_slot)::integer,
        pg_catalog.max(dp.effective_vt)
      INTO v_promoted_app_ids, v_promoted_moved_count, v_promoted_max_vt
      FROM stamped
      JOIN distinct_promoted dp ON dp.app_id = stamped.app_id;

      IF v_promoted_app_ids IS NOT NULL THEN
        v_queued_app_ids := v_queued_app_ids || v_promoted_app_ids;
        v_queued_count := v_queued_count + pg_catalog.cardinality(v_promoted_app_ids);
        v_slot_added := v_slot_added + COALESCE(v_promoted_moved_count, 0);
        v_max_effective_vt := GREATEST(
          COALESCE(v_max_effective_vt, v_promoted_max_vt),
          v_promoted_max_vt
        );
      END IF;
    END IF;

    IF v_slot_added > 0 THEN
      v_slot_cursor_used := (CASE WHEN v_slot.slot = 0 THEN v_slot_offset ELSE 0 END) + v_slot_added;
      v_slot_cursor_minute := v_start_minute
        + pg_catalog.make_interval(mins => v_slot.slot + (v_slot_cursor_used / v_per_minute));
      v_slot_cursor_used := v_slot_cursor_used % v_per_minute;
      v_last_cursor_minute := v_slot_cursor_minute;
      v_last_cursor_used := v_slot_cursor_used;
    END IF;
  END LOOP;

  -- Match baseline request_org_chart_refresh: if stale apps already have an
  -- unread due or in-flight job whose app request stamp is missing or past the
  -- 5-minute TTL, stamp app/org refresh state so the dashboard polls without
  -- sending duplicate messages or consuming manual cursor slots.
  WITH stamped_due AS (
    INSERT INTO public.app_stats_refresh_state (app_id, owner_org, stats_refresh_requested_at)
    SELECT a.app_id, a.owner_org, v_request_started_at
    FROM public.apps a
    LEFT JOIN public.app_stats_refresh_state s ON s.app_id = a.app_id
    WHERE a.owner_org = request_org_chart_refresh.org_id
      AND (
        s.stats_updated_at IS NULL
        OR (
          s.stats_updated_at < v_request_started_at - v_refresh_ttl
          AND (v_pending_manual_since IS NULL OR s.stats_updated_at < v_pending_manual_since)
        )
      )
      AND (s.stats_refresh_requested_at IS NULL OR s.stats_refresh_requested_at < v_request_started_at - v_refresh_ttl)
      AND EXISTS (
        SELECT 1
        FROM pgmq.q_cron_stat_app q
        WHERE q.message->'payload'->>'appId' = a.app_id
          AND q.message->'payload'->>'orgId' = request_org_chart_refresh.org_id::text
          AND (
            v_pending_manual_since IS NULL
            OR (
              v_org_scheduled_until_before IS NOT NULL
              AND v_org_scheduled_until_before < v_request_started_at - v_refresh_ttl
            )
            OR COALESCE((q.message->'payload'->>'manualOrgRefresh')::boolean, false) = false
          )
          AND (q.read_ct > 0 OR q.vt <= v_send_start)
      )
    ON CONFLICT (app_id) DO UPDATE
    SET owner_org = EXCLUDED.owner_org,
        stats_refresh_requested_at = EXCLUDED.stats_refresh_requested_at
    WHERE (
        public.app_stats_refresh_state.stats_updated_at IS NULL
        OR (
          public.app_stats_refresh_state.stats_updated_at < v_request_started_at - v_refresh_ttl
          AND (v_pending_manual_since IS NULL OR public.app_stats_refresh_state.stats_updated_at < v_pending_manual_since)
        )
      )
      AND (public.app_stats_refresh_state.stats_refresh_requested_at IS NULL
        OR public.app_stats_refresh_state.stats_refresh_requested_at < v_request_started_at - v_refresh_ttl)
    RETURNING app_id
  )
  SELECT pg_catalog.array_agg(stamped_due.app_id ORDER BY stamped_due.app_id)
  INTO v_due_app_ids
  FROM stamped_due;

  IF v_due_app_ids IS NOT NULL THEN
    v_queued_app_ids := v_queued_app_ids || v_due_app_ids;
    v_queued_count := v_queued_count + pg_catalog.cardinality(v_due_app_ids);
    v_max_effective_vt := GREATEST(
      COALESCE(v_max_effective_vt, v_send_start),
      v_send_start
    );
  END IF;

  SELECT pg_catalog.max(q.vt)
  INTO v_existing_org_max_vt
  FROM pgmq.q_cron_stat_app q
  WHERE q.message->'payload'->>'orgId' = request_org_chart_refresh.org_id::text
    AND q.read_ct = 0
    AND COALESCE((q.message->'payload'->>'manualOrgRefresh')::boolean, false) = true;

  IF v_queued_count > 0 THEN
    IF v_last_cursor_minute IS NOT NULL THEN
      UPDATE private.manual_stat_app_refresh_cursor
      SET slot_minute = v_last_cursor_minute,
          slot_used = v_last_cursor_used
      WHERE id = true;
    END IF;
    v_new_scheduled_until := pg_catalog.timezone(
      'UTC',
      GREATEST(COALESCE(v_existing_org_max_vt, v_max_effective_vt), v_max_effective_vt)
    );
    UPDATE public.org_stats_refresh_state state
    SET manual_refresh_requested_at = GREATEST(
          COALESCE(state.manual_refresh_requested_at, v_request_started_at),
          v_request_started_at
        ),
        manual_refresh_scheduled_until = v_new_scheduled_until
    WHERE state.org_id = request_org_chart_refresh.org_id
    RETURNING state.manual_refresh_requested_at, state.manual_refresh_scheduled_until
    INTO requested_at, scheduled_until;

    SELECT COALESCE(pg_catalog.array_agg(q.app_id ORDER BY q.app_id), ARRAY[]::character varying[])
    INTO queued_app_ids
    FROM pg_catalog.unnest(v_queued_app_ids) AS q(app_id);

    PERFORM private.wake_manual_stat_app_refresh();
  ELSE
    requested_at := v_org_requested_at_before;
    IF v_org_manual_requested_at IS NOT NULL
      AND (v_org_stats_updated_at IS NULL OR v_org_stats_updated_at < v_org_manual_requested_at)
    THEN
      scheduled_until := GREATEST(
        v_org_scheduled_until_before,
        pg_catalog.timezone('UTC', v_existing_org_max_vt)
      );
    ELSE
      scheduled_until := pg_catalog.timezone('UTC', v_existing_org_max_vt);
    END IF;
    queued_app_ids := ARRAY[]::character varying[];
  END IF;

  queued_count := v_queued_count;
  skipped_count := GREATEST(v_total_count - v_queued_count, 0);
  RETURN NEXT;
END;
$$;

-- Same body as the baseline, plus the wake once the app was queued.
CREATE OR REPLACE FUNCTION public.request_app_chart_refresh(app_id character varying) RETURNS TABLE(requested_at timestamp without time zone, queued_app_ids character varying[], queued_count integer, skipped_count integer)
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_org_id uuid;
  v_before_requested_at timestamp without time zone;
  v_after_requested_at timestamp without time zone;
  v_request_started_at timestamp without time zone := pg_catalog.timezone('UTC', pg_catalog.clock_timestamp());
  v_queued boolean := false;
  v_slot_minute timestamp with time zone;
BEGIN
  IF request_app_chart_refresh.app_id IS NULL OR request_app_chart_refresh.app_id = '' THEN
    RAISE EXCEPTION 'App ID is required';
  END IF;
  SELECT a.owner_org, s.stats_refresh_requested_at
  INTO v_org_id, v_before_requested_at
  FROM public.apps a
  LEFT JOIN public.app_stats_refresh_state s ON s.app_id = a.app_id
  WHERE a.app_id = request_app_chart_refresh.app_id
  LIMIT 1;
  IF v_org_id IS NULL THEN
    IF public.is_internal_request_role(public.current_request_role()) THEN
      RAISE EXCEPTION 'App not found';
    END IF;
    RAISE EXCEPTION 'App access denied';
  END IF;
  IF NOT public.is_internal_request_role(public.current_request_role())
    AND NOT public.rbac_check_permission_request(
      public.rbac_perm_app_read(),
      v_org_id,
      request_app_chart_refresh.app_id,
      NULL::bigint
    )
  THEN
    RAISE EXCEPTION 'App access denied';
  END IF;
  PERFORM public.queue_cron_stat_app_for_app(request_app_chart_refresh.app_id, v_org_id);
  SELECT s.stats_refresh_requested_at
  INTO v_after_requested_at
  FROM public.app_stats_refresh_state s
  WHERE s.app_id = request_app_chart_refresh.app_id;
  v_queued := v_after_requested_at IS NOT NULL
    AND v_after_requested_at >= v_request_started_at
    AND (v_before_requested_at IS NULL OR v_after_requested_at IS DISTINCT FROM v_before_requested_at);

  IF v_queued THEN
    -- Share the org refreshes' 10 per minute: past it the job stays queued and
    -- the minute tick reads it, so calling this for many apps in a row cannot
    -- push the consumer over its Analytics Engine budget.
    INSERT INTO private.manual_stat_app_refresh_cursor (id)
    VALUES (true)
    ON CONFLICT (id) DO NOTHING;

    v_slot_minute := pg_catalog.date_trunc('minute', pg_catalog.clock_timestamp() + INTERVAL '10 seconds');
    UPDATE private.manual_stat_app_refresh_cursor c
    SET slot_minute = CASE
          WHEN c.slot_minute = v_slot_minute AND c.slot_used = 9 THEN v_slot_minute + INTERVAL '1 minute'
          ELSE v_slot_minute
        END,
        slot_used = CASE WHEN c.slot_minute = v_slot_minute THEN (c.slot_used + 1) % 10 ELSE 1 END
    WHERE c.id = true
      AND c.slot_minute <= v_slot_minute;
    IF FOUND THEN
      PERFORM private.wake_manual_stat_app_refresh();
    END IF;
  END IF;

  RETURN QUERY SELECT
    v_after_requested_at,
    CASE WHEN v_queued THEN ARRAY[request_app_chart_refresh.app_id]::character varying[] ELSE ARRAY[]::character varying[] END,
    CASE WHEN v_queued THEN 1 ELSE 0 END,
    CASE WHEN v_queued THEN 0 ELSE 1 END;
END;
$$;

-- Same body as the baseline, plus the org step.
CREATE OR REPLACE FUNCTION public.mark_app_stats_refreshed(p_app_id character varying) RETURNS timestamp without time zone
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_now_utc timestamp without time zone := pg_catalog.timezone('UTC', pg_catalog.clock_timestamp());
  v_org_id uuid;
  v_someone_waits boolean;
BEGIN
  IF p_app_id IS NULL OR p_app_id = '' THEN
    RETURN NULL;
  END IF;

  -- Somebody is looking at this refresh: an unfinished org refresh, or an app
  -- asked for less than a minute ago. Scheduled refreshes are neither.
  SELECT a.owner_org, COALESCE(
    app_state.stats_refresh_requested_at > v_now_utc - INTERVAL '1 minute'
    OR (
      org_state.manual_refresh_requested_at IS NOT NULL
      AND (org_state.stats_updated_at IS NULL OR org_state.stats_updated_at < org_state.manual_refresh_requested_at)
    ),
    false
  )
  INTO v_org_id, v_someone_waits
  FROM public.apps a
  LEFT JOIN public.app_stats_refresh_state app_state ON app_state.app_id = a.app_id
  LEFT JOIN public.org_stats_refresh_state org_state ON org_state.org_id = a.owner_org
  WHERE a.app_id = p_app_id;

  -- One app of the org at a time, so that of two finishing together the second
  -- sees the first as done. Org row before app row, as every other function
  -- that takes both.
  IF v_someone_waits THEN
    PERFORM 1
    FROM public.org_stats_refresh_state state
    WHERE state.org_id = v_org_id
    FOR UPDATE;
  END IF;

  INSERT INTO public.app_stats_refresh_state (app_id, owner_org, stats_updated_at)
  SELECT a.app_id, a.owner_org, v_now_utc
  FROM public.apps a
  WHERE a.app_id = p_app_id
  ON CONFLICT (app_id) DO UPDATE
  SET owner_org = EXCLUDED.owner_org,
      stats_updated_at = EXCLUDED.stats_updated_at;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  -- The charts only reload once the org job has run too: queue and wake it now
  -- if this was the last app, instead of at the next produce_org_stats_jobs and
  -- org_stats_queue ticks.
  IF v_someone_waits THEN
    BEGIN
      IF public.process_cron_stat_org_jobs(1, v_org_id) > 0 THEN
        PERFORM public.process_function_queue('cron_stat_org', 100);
      END IF;
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'org stats wake failed: %', SQLERRM;
    END;
  END IF;

  RETURN v_now_utc;
END;
$$;
