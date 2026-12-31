-- Stagger org-level manual chart refreshes and align zone bandwidth queue
-- release cadence with its consumer drain rate:
-- 1. public.request_org_chart_refresh previously looped over every app in an
--    org and called queue_cron_stat_app_for_app(..., 0). For large orgs (~150
--    apps), that saturated stat_app_queue (30 apps/min cap) for ~5 minutes and
--    pushed trailing unrelated unread messages past the 300s never_read_stale alert
--    threshold. Batch stale apps in minute-aligned slots of 10/min (leaving
--    headroom alongside process_cron_stats_jobs's 20/min within the 30/min
--    budget) while preserving auth, row locking, current-ownership checks,
--    manual-refresh generation semantics, and cron-parked promotion.
-- 2. public.process_cron_stats_jobs previously updated
--    app_stats_refresh_state.stats_refresh_requested_at before filtering out
--    apps that already had a message in pgmq.q_cron_stat_app, which could
--    rewrite the request timestamp of a parked manual job after 5 minutes.
--    Filter queued apps before the upsert so parked jobs keep their stamp.
-- 3. public.enqueue_zone_bandwidth_jobs previously released 10 messages/min
--    even though zone_bandwidth_queue and queue_consumer.ts drain 2 messages/min.
--    Serialize tail calculation with a transaction-scoped advisory lock,
--    release 2 messages/min aligned to minute boundaries, account for overdue
--    unread messages, append explicit backfills after parked backlog, and let
--    hourly runs take precedence ahead of future parked historical backfills.

CREATE TABLE IF NOT EXISTS private.manual_stat_app_refresh_cursor (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  slot_minute timestamp with time zone NOT NULL DEFAULT pg_catalog.to_timestamp(0),
  slot_used integer NOT NULL DEFAULT 0 CHECK (slot_used >= 0 AND slot_used < 10)
);

ALTER TABLE private.manual_stat_app_refresh_cursor OWNER TO postgres;
ALTER TABLE private.manual_stat_app_refresh_cursor ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Deny all direct access" ON private.manual_stat_app_refresh_cursor;
CREATE POLICY "Deny all direct access"
  ON private.manual_stat_app_refresh_cursor
  AS RESTRICTIVE
  USING (false)
  WITH CHECK (false);

REVOKE ALL ON TABLE private.manual_stat_app_refresh_cursor
  FROM PUBLIC, anon, authenticated, service_role;

INSERT INTO private.manual_stat_app_refresh_cursor (id)
VALUES (true)
ON CONFLICT (id) DO NOTHING;

ALTER TABLE public.org_stats_refresh_state
  ADD COLUMN IF NOT EXISTS manual_refresh_scheduled_until timestamp without time zone;

COMMENT ON COLUMN public.org_stats_refresh_state.manual_refresh_scheduled_until IS
  'UTC timestamp of the latest staggered manual refresh slot queued or active for this organization, used by the dashboard to extend polling past global queue wait time.';

DROP FUNCTION IF EXISTS public.request_org_chart_refresh(uuid);

CREATE FUNCTION public.request_org_chart_refresh(org_id uuid)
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

ALTER FUNCTION public.request_org_chart_refresh(org_id uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.request_org_chart_refresh(org_id uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.request_org_chart_refresh(org_id uuid) TO authenticated, service_role;

DROP FUNCTION IF EXISTS public.get_org_stats_refresh_state(uuid);

CREATE FUNCTION public.get_org_stats_refresh_state(p_org_id uuid)
RETURNS TABLE(
  stats_updated_at timestamp without time zone,
  stats_refresh_requested_at timestamp without time zone,
  stats_refresh_scheduled_until timestamp without time zone
)
LANGUAGE sql
SECURITY DEFINER
ROWS 1
SET search_path TO ''
AS $$
  SELECT
    state.stats_updated_at,
    GREATEST(state.manual_refresh_requested_at, state.stats_refresh_requested_at),
    CASE
      WHEN state.manual_refresh_requested_at IS NOT NULL
        AND (state.stats_updated_at IS NULL OR state.stats_updated_at < state.manual_refresh_requested_at)
      THEN state.manual_refresh_scheduled_until
      ELSE NULL::timestamp without time zone
    END
  FROM public.org_stats_refresh_state state
  WHERE state.org_id = p_org_id
    AND public.rbac_check_permission_request(
      public.rbac_perm_org_read(), state.org_id, NULL::character varying, NULL::bigint
    );
$$;

ALTER FUNCTION public.get_org_stats_refresh_state(p_org_id uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.get_org_stats_refresh_state(p_org_id uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_org_stats_refresh_state(p_org_id uuid) TO authenticated, service_role;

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
    -- terminal must still refresh their org's plan status and terminal overage.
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
      AND NOT EXISTS (
        SELECT 1 FROM pgmq.q_cron_stat_app queued_job
        WHERE queued_job.message->'payload'->>'appId' = candidate.app_id
      )
    ON CONFLICT (app_id) DO UPDATE
    SET owner_org = EXCLUDED.owner_org,
        stats_refresh_requested_at = EXCLUDED.stats_refresh_requested_at
    WHERE (public.app_stats_refresh_state.stats_updated_at IS NULL
        OR public.app_stats_refresh_state.stats_updated_at < v_now_utc - v_refresh_ttl)
      AND (public.app_stats_refresh_state.stats_refresh_requested_at IS NULL
        OR public.app_stats_refresh_state.stats_refresh_requested_at < v_now_utc - v_refresh_ttl)
      AND NOT EXISTS (
        SELECT 1 FROM pgmq.q_cron_stat_app queued_job
        WHERE queued_job.message->'payload'->>'appId' = public.app_stats_refresh_state.app_id
      )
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

CREATE OR REPLACE FUNCTION public.enqueue_zone_bandwidth_jobs(
  p_from date DEFAULT NULL::date,
  p_to date DEFAULT NULL::date
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $_$
DECLARE
  c_apps_per_message CONSTANT integer := 40;
  -- Match zone_bandwidth_queue and queue_consumer.ts (2 messages/min).
  c_messages_per_minute CONSTANT integer := 2;
  c_retention_days CONSTANT integer := 90;
  v_now timestamp without time zone := pg_catalog.timezone('UTC', pg_catalog.now());
  v_today date := (pg_catalog.timezone('UTC', pg_catalog.now()))::date;
  v_recent_cutoff text := (v_today - 1)::text;
  v_from date;
  v_to date;
  v_skip_queued boolean := p_from IS NULL AND p_to IS NULL;
  v_send_start timestamp with time zone;
  v_base_minute timestamp with time zone;
  v_overdue_count integer := 0;
  v_overdue_slots integer := 0;
  v_near_retry_count integer := 0;
  v_near_retry_slots integer := 0;
  v_near_retry_max_vt timestamp with time zone;
  v_near_retry_tick timestamp with time zone;
  v_max_existing_vt timestamp with time zone;
  v_start_minute timestamp with time zone;
  v_after_hourly_minute timestamp with time zone;
  v_shift_cutoff timestamp with time zone;
  v_earliest_movable_vt timestamp with time zone;
  v_shift_minutes integer := 0;
  v_has_parked_backlog boolean := false;
  v_slot_delay_seconds integer;
  v_slot record;
  v_sent integer := 0;
BEGIN
  IF v_skip_queued THEN
    v_to := v_today + 1;
    v_from := CASE WHEN EXTRACT(HOUR FROM v_now) < 3 THEN v_today - 1 ELSE v_today END;
  ELSIF p_from IS NULL OR p_to IS NULL THEN
    RAISE EXCEPTION 'enqueue_zone_bandwidth_jobs: pass both p_from and p_to, or neither';
  ELSE
    v_from := GREATEST(p_from, v_today - c_retention_days);
    v_to := LEAST(p_to, v_today + 1);
  END IF;

  IF v_from >= v_to THEN
    RETURN 0;
  END IF;

  -- Serialize overlapping hourly cron and manual backfill callers so both do
  -- not read the same queue tail and double-release into the same minute slots.
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('public.enqueue_zone_bandwidth_jobs', 0)
  );

  FOR v_slot IN
    WITH owners AS (
      SELECT apps.app_id, apps.owner_org FROM public.apps
      UNION
      SELECT deleted_apps.app_id, deleted_apps.owner_org FROM public.deleted_apps
      UNION
      -- transfer_app does not move objects: bundles uploaded before a
      -- transfer stay under the former owner's prefix and are still read.
      SELECT transferred.app_id, (transfer.entry->>'transferred_from')::uuid
      FROM (
        SELECT apps.app_id, apps.transfer_history FROM public.apps
        UNION ALL
        -- A deleted app keeps its transfer history in deleted_apps.
        SELECT deleted_apps.app_id, deleted_apps.transfer_history FROM public.deleted_apps
      ) AS transferred
      CROSS JOIN LATERAL pg_catalog.unnest(transferred.transfer_history) AS transfer(entry)
      WHERE transfer.entry->>'transferred_from' ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
    ),
    usage_days AS (
      SELECT owners.app_id, owners.owner_org, used.date
      FROM owners
      CROSS JOIN LATERAL (
        SELECT dm.date FROM public.daily_mau dm
        WHERE dm.app_id = owners.app_id AND dm.date >= v_from - 1 AND dm.date < v_to
        UNION
        SELECT db.date FROM public.daily_bandwidth db
        WHERE db.app_id = owners.app_id AND db.date >= v_from - 1 AND db.date < v_to
      ) AS used
    ),
    -- A usage row on day d makes d and d + 1 candidates ([day - 1, day + 1)).
    candidates AS (
      SELECT DISTINCT usage_days.app_id, usage_days.owner_org, candidate.day
      FROM usage_days
      CROSS JOIN LATERAL (VALUES (usage_days.date), (usage_days.date + 1)) AS candidate(day)
      WHERE candidate.day >= v_from AND candidate.day < v_to
        AND (NOT v_skip_queued OR NOT EXISTS (
          SELECT 1 FROM pgmq.q_cron_bandwidth_zone queued_job
          WHERE queued_job.message->'payload'->>'date' = candidate.day::text
            AND COALESCE((queued_job.message->'payload'->>'backfill')::boolean, false) = false
        ))
    ),
    numbered AS (
      SELECT candidates.*,
        -- Chunks are cut by app, never inside one: every owner pair of an app
        -- (live and deleted owners of a recreated app_id) lands in the same
        -- job, which sums them before overwriting the app's daily total.
        (pg_catalog.dense_rank() OVER (PARTITION BY candidates.day ORDER BY candidates.app_id) - 1) / c_apps_per_message AS chunk
      FROM candidates
    ),
    messages AS (
      SELECT
        pg_catalog.row_number() OVER (ORDER BY numbered.day DESC, numbered.chunk) AS position,
        pg_catalog.jsonb_build_object(
          'function_name', 'cron_bandwidth_zone',
          'function_type', 'cloudflare',
          'payload', CASE
            WHEN v_skip_queued THEN pg_catalog.jsonb_build_object(
              'date', numbered.day::text,
              'apps', pg_catalog.jsonb_agg(
                pg_catalog.jsonb_build_object('app_id', numbered.app_id, 'owner_org', numbered.owner_org)
                ORDER BY numbered.app_id, numbered.owner_org
              )
            )
            ELSE pg_catalog.jsonb_build_object(
              'date', numbered.day::text,
              'apps', pg_catalog.jsonb_agg(
                pg_catalog.jsonb_build_object('app_id', numbered.app_id, 'owner_org', numbered.owner_org)
                ORDER BY numbered.app_id, numbered.owner_org
              ),
              'backfill', true
            )
          END
        ) AS message
      FROM numbered
      GROUP BY numbered.day, numbered.chunk
    )
    SELECT
      ((messages.position - 1) / c_messages_per_minute)::integer AS slot,
      pg_catalog.array_agg(messages.message ORDER BY messages.position) AS messages,
      pg_catalog.count(*) OVER ()::integer AS total_slots
    FROM messages
    GROUP BY 1
    ORDER BY 1
  LOOP
    IF v_send_start IS NULL THEN
      v_send_start := pg_catalog.clock_timestamp();
      v_base_minute := pg_catalog.date_trunc('minute', v_send_start + INTERVAL '10 seconds');

      -- Account for all currently visible messages (vt <= now, including retries),
      -- previously read messages due within 150s (active 120s leases or imminent
      -- retries — reserve capacity after them without mutating their vt), and
      -- future parked/delayed messages (vt > now + 150s or read_ct = 0).
      -- Hourly runs append only behind non-backfill recent days (today/yesterday),
      -- visible messages, and imminent retries/leases, while sliding future unread
      -- or delayed-retry (> 150s remaining) backfill messages forward so
      -- current-day bandwidth keeps updating without touching active 120s leases.
      -- Pre-migration backfill messages lack backfill: true, so any untagged
      -- messages dated today/yesterday still draining at deploy time count as
      -- hourly work until they drain (verify pgmq.metrics('cron_bandwidth_zone')
      -- shows no active backfill backlog before deploying).
      SELECT
        pg_catalog.count(*) FILTER (WHERE q.vt <= v_send_start)::integer,
        pg_catalog.count(*) FILTER (
          WHERE q.read_ct > 0
            AND q.vt > v_send_start
            AND q.vt <= v_send_start + INTERVAL '150 seconds'
        )::integer,
        pg_catalog.max(q.vt) FILTER (
          WHERE q.read_ct > 0
            AND q.vt > v_send_start
            AND q.vt <= v_send_start + INTERVAL '150 seconds'
        ),
        pg_catalog.max(q.vt) FILTER (
          WHERE (q.read_ct = 0 OR q.vt > v_send_start + INTERVAL '150 seconds')
            AND (
              NOT v_skip_queued
              OR (
                COALESCE((q.message->'payload'->>'backfill')::boolean, false) = false
                AND (q.message->'payload'->>'date') >= v_recent_cutoff
              )
            )
        )
      INTO v_overdue_count, v_near_retry_count, v_near_retry_max_vt, v_max_existing_vt
      FROM pgmq.q_cron_bandwidth_zone q;

      v_overdue_slots := pg_catalog.ceil((v_overdue_count + v_near_retry_count) / c_messages_per_minute::double precision)::integer;
      v_start_minute := v_base_minute + pg_catalog.make_interval(mins => v_overdue_slots);
      v_has_parked_backlog := (v_overdue_slots > 0);

      IF v_near_retry_max_vt IS NOT NULL THEN
        v_near_retry_slots := pg_catalog.ceil(v_near_retry_count / c_messages_per_minute::double precision)::integer;
        IF pg_catalog.date_trunc('minute', v_near_retry_max_vt + INTERVAL '10 seconds') = v_near_retry_max_vt + INTERVAL '10 seconds' THEN
          v_near_retry_tick := v_near_retry_max_vt + INTERVAL '10 seconds';
        ELSE
          v_near_retry_tick := pg_catalog.date_trunc('minute', v_near_retry_max_vt + INTERVAL '10 seconds') + INTERVAL '1 minute';
        END IF;
        v_start_minute := GREATEST(
          v_start_minute,
          v_near_retry_tick + pg_catalog.make_interval(mins => v_near_retry_slots)
        );
        v_has_parked_backlog := true;
      END IF;

      IF v_max_existing_vt IS NOT NULL AND v_max_existing_vt > v_send_start THEN
        v_start_minute := GREATEST(
          v_start_minute,
          pg_catalog.date_trunc('minute', v_max_existing_vt + INTERVAL '10 seconds') + INTERVAL '1 minute'
        );
        v_has_parked_backlog := true;
      END IF;

      IF v_skip_queued AND v_slot.total_slots > 0 THEN
        v_after_hourly_minute := v_start_minute + pg_catalog.make_interval(mins => v_slot.total_slots);
        IF v_near_retry_max_vt IS NOT NULL OR v_overdue_count > 0 THEN
          v_shift_cutoff := v_send_start;
        ELSE
          v_shift_cutoff := v_start_minute - INTERVAL '55 seconds';
        END IF;

        SELECT pg_catalog.min(q.vt)
        INTO v_earliest_movable_vt
        FROM pgmq.q_cron_bandwidth_zone q
        WHERE (q.read_ct = 0 OR q.vt > v_send_start + INTERVAL '150 seconds')
          AND (
            COALESCE((q.message->'payload'->>'backfill')::boolean, false) = true
            OR (q.message->'payload'->>'date') < v_recent_cutoff
          )
          AND q.vt > v_send_start
          AND q.vt > v_shift_cutoff;

        IF v_earliest_movable_vt IS NOT NULL THEN
          -- Keep a 10-second cron-jitter buffer after the last hourly minute
          -- so shifted backfills/retries never collide with the hourly tick.
          v_shift_minutes := GREATEST(
            v_slot.total_slots,
            pg_catalog.ceil(
              EXTRACT(EPOCH FROM ((v_after_hourly_minute - INTERVAL '50 seconds') - v_earliest_movable_vt)) / 60.0
            )::integer
          );

          UPDATE pgmq.q_cron_bandwidth_zone q
          SET vt = q.vt + pg_catalog.make_interval(mins => v_shift_minutes)
          WHERE (q.read_ct = 0 OR q.vt > v_send_start + INTERVAL '150 seconds')
            AND (
              COALESCE((q.message->'payload'->>'backfill')::boolean, false) = true
              OR (q.message->'payload'->>'date') < v_recent_cutoff
            )
            AND q.vt > v_send_start
            AND q.vt > v_shift_cutoff;
        END IF;
      END IF;
    END IF;

    IF v_slot.slot = 0 AND NOT v_has_parked_backlog THEN
      v_slot_delay_seconds := 0;
    ELSE
      v_slot_delay_seconds := GREATEST(
        0,
        pg_catalog.floor(
          EXTRACT(EPOCH FROM (
            v_start_minute + pg_catalog.make_interval(mins => v_slot.slot) - pg_catalog.clock_timestamp()
          ))
        )::integer
      );
    END IF;

    PERFORM pgmq.send_batch('cron_bandwidth_zone', v_slot.messages, v_slot_delay_seconds);
    v_sent := v_sent + pg_catalog.cardinality(v_slot.messages);
  END LOOP;

  RETURN v_sent;
END;
$_$;

ALTER FUNCTION public.enqueue_zone_bandwidth_jobs(p_from date, p_to date) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.enqueue_zone_bandwidth_jobs(p_from date, p_to date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.enqueue_zone_bandwidth_jobs(p_from date, p_to date) TO service_role;
