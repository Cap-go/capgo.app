-- Stagger org-level manual chart refreshes and align zone bandwidth queue
-- release cadence with its consumer drain rate:
-- 1. public.request_org_chart_refresh previously looped over every app in an
--    org and called queue_cron_stat_app_for_app(..., 0). For large orgs (~150
--    apps), that saturated stat_app_queue (30 apps/min cap) for ~5 minutes and
--    pushed trailing unrelated messages past the 300s never_read_stale alert
--    threshold. Batch stale apps in minute-aligned slots of 10/min (leaving
--    headroom alongside process_cron_stats_jobs's 20/min within the 30/min
--    budget) while preserving auth, row locking, and cron-parked promotion.
-- 2. public.enqueue_zone_bandwidth_jobs previously released 10 messages/min
--    even though zone_bandwidth_queue and queue_consumer.ts drain 2 messages/min.
--    Release 2 messages/min aligned to minute boundaries, and append after any
--    already-parked unread messages so overlapping hourly runs do not stack.

CREATE OR REPLACE FUNCTION public.request_org_chart_refresh(org_id uuid)
RETURNS TABLE(
  requested_at timestamp without time zone,
  queued_app_ids character varying[],
  queued_count integer,
  skipped_count integer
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
  v_send_start timestamp with time zone;
  v_base_minute timestamp with time zone;
  v_slot_target_vt timestamp with time zone;
  v_slot_delay_seconds integer;
  v_enqueued_app_ids character varying[];
  v_promoted_app_ids character varying[];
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
    state.manual_refresh_requested_at
  INTO v_org_requested_at_before, v_org_manual_requested_at
  FROM public.org_stats_refresh_state state
  WHERE state.org_id = request_org_chart_refresh.org_id
  FOR UPDATE;

  SELECT pg_catalog.count(*)::integer
  INTO v_total_count
  FROM public.apps a
  WHERE a.owner_org = request_org_chart_refresh.org_id;

  v_send_start := pg_catalog.clock_timestamp();
  v_base_minute := pg_catalog.date_trunc('minute', v_send_start + INTERVAL '10 seconds');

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
          COALESCE(pg_catalog.bool_or(q.read_ct = 0 AND q.vt > v_send_start), false) AS is_parked
        FROM pgmq.q_cron_stat_app q
        WHERE q.message->'payload'->>'appId' = a.app_id
      ) AS parked ON true
      WHERE a.owner_org = request_org_chart_refresh.org_id
        AND (s.stats_updated_at IS NULL OR s.stats_updated_at < v_request_started_at - v_refresh_ttl)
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
      ((n.position - 1) / v_per_minute)::integer AS slot,
      pg_catalog.array_agg(n.app_id ORDER BY n.app_id) FILTER (WHERE n.action = 'enqueue') AS enqueue_app_ids,
      pg_catalog.array_agg(n.app_id ORDER BY n.app_id) FILTER (WHERE n.action = 'promote') AS promote_app_ids
    FROM numbered n
    GROUP BY 1
    ORDER BY 1
  LOOP
    IF v_slot.slot = 0 THEN
      v_slot_target_vt := pg_catalog.clock_timestamp();
      v_slot_delay_seconds := 0;
    ELSE
      v_slot_target_vt := v_base_minute + pg_catalog.make_interval(mins => v_slot.slot);
      v_slot_delay_seconds := GREATEST(
        0,
        pg_catalog.floor(EXTRACT(EPOCH FROM (v_slot_target_vt - pg_catalog.clock_timestamp())))::integer
      );
    END IF;

    IF v_slot.enqueue_app_ids IS NOT NULL THEN
      WITH enqueued AS (
        INSERT INTO public.app_stats_refresh_state (app_id, owner_org, stats_refresh_requested_at)
        SELECT
          candidate.app_id,
          request_org_chart_refresh.org_id,
          v_request_started_at
        FROM pg_catalog.unnest(v_slot.enqueue_app_ids) AS candidate(app_id)
        LEFT JOIN public.app_stats_refresh_state s ON s.app_id = candidate.app_id
        WHERE (s.stats_updated_at IS NULL OR s.stats_updated_at < v_request_started_at - v_refresh_ttl)
          AND (s.stats_refresh_requested_at IS NULL OR s.stats_refresh_requested_at < v_request_started_at - v_refresh_ttl)
        ON CONFLICT (app_id) DO UPDATE
        SET owner_org = EXCLUDED.owner_org,
            stats_refresh_requested_at = EXCLUDED.stats_refresh_requested_at
        WHERE (public.app_stats_refresh_state.stats_updated_at IS NULL
            OR public.app_stats_refresh_state.stats_updated_at < v_request_started_at - v_refresh_ttl)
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
              'todayOnly', false
            )
          )
          ORDER BY enq.app_id
        )
        INTO v_slot_messages
        FROM pg_catalog.unnest(v_enqueued_app_ids) AS enq(app_id);

        PERFORM pgmq.send_batch('cron_stat_app', v_slot_messages, v_slot_delay_seconds);

        v_queued_app_ids := v_queued_app_ids || v_enqueued_app_ids;
        v_queued_count := v_queued_count + pg_catalog.cardinality(v_enqueued_app_ids);
      END IF;
    END IF;

    IF v_slot.promote_app_ids IS NOT NULL THEN
      WITH promoted AS (
        UPDATE pgmq.q_cron_stat_app queued_job
        SET vt = v_slot_target_vt
        WHERE queued_job.message->'payload'->>'appId' = ANY(v_slot.promote_app_ids)
          AND queued_job.read_ct = 0
          AND queued_job.vt > v_slot_target_vt
        RETURNING (queued_job.message->'payload'->>'appId')::character varying AS app_id
      ),
      distinct_promoted AS (
        SELECT DISTINCT promoted.app_id
        FROM promoted
      ),
      stamped AS (
        INSERT INTO public.app_stats_refresh_state (app_id, owner_org, stats_refresh_requested_at)
        SELECT dp.app_id, request_org_chart_refresh.org_id, v_request_started_at
        FROM distinct_promoted dp
        ON CONFLICT (app_id) DO UPDATE
        SET owner_org = EXCLUDED.owner_org,
            stats_refresh_requested_at = EXCLUDED.stats_refresh_requested_at
        RETURNING app_id
      )
      SELECT pg_catalog.array_agg(stamped.app_id ORDER BY stamped.app_id)
      INTO v_promoted_app_ids
      FROM stamped;

      IF v_promoted_app_ids IS NOT NULL THEN
        v_queued_app_ids := v_queued_app_ids || v_promoted_app_ids;
        v_queued_count := v_queued_count + pg_catalog.cardinality(v_promoted_app_ids);
      END IF;
    END IF;
  END LOOP;

  IF v_queued_count > 0 THEN
    UPDATE public.org_stats_refresh_state state
    SET manual_refresh_requested_at = GREATEST(
      COALESCE(state.manual_refresh_requested_at, v_request_started_at),
      v_request_started_at
    )
    WHERE state.org_id = request_org_chart_refresh.org_id
    RETURNING state.manual_refresh_requested_at INTO requested_at;

    SELECT COALESCE(pg_catalog.array_agg(q.app_id ORDER BY q.app_id), ARRAY[]::character varying[])
    INTO queued_app_ids
    FROM pg_catalog.unnest(v_queued_app_ids) AS q(app_id);
  ELSE
    requested_at := v_org_requested_at_before;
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
  v_from date;
  v_to date;
  v_skip_queued boolean := p_from IS NULL AND p_to IS NULL;
  v_send_start timestamp with time zone;
  v_base_minute timestamp with time zone;
  v_max_existing_vt timestamp with time zone;
  v_start_minute timestamp with time zone;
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
          'payload', pg_catalog.jsonb_build_object(
            'date', numbered.day::text,
            'apps', pg_catalog.jsonb_agg(
              pg_catalog.jsonb_build_object('app_id', numbered.app_id, 'owner_org', numbered.owner_org)
              ORDER BY numbered.app_id, numbered.owner_org
            )
          )
        ) AS message
      FROM numbered
      GROUP BY numbered.day, numbered.chunk
    )
    SELECT
      ((messages.position - 1) / c_messages_per_minute)::integer AS slot,
      pg_catalog.array_agg(messages.message ORDER BY messages.position) AS messages
    FROM messages
    GROUP BY 1
    ORDER BY 1
  LOOP
    IF v_send_start IS NULL THEN
      v_send_start := pg_catalog.clock_timestamp();
      v_base_minute := pg_catalog.date_trunc('minute', v_send_start + INTERVAL '10 seconds');

      SELECT pg_catalog.max(q.vt)
      INTO v_max_existing_vt
      FROM pgmq.q_cron_bandwidth_zone q
      WHERE q.read_ct = 0;

      IF v_max_existing_vt IS NOT NULL AND v_max_existing_vt > v_send_start THEN
        v_start_minute := GREATEST(
          v_base_minute,
          pg_catalog.date_trunc('minute', v_max_existing_vt + INTERVAL '10 seconds') + INTERVAL '1 minute'
        );
        v_has_parked_backlog := true;
      ELSE
        v_start_minute := v_base_minute;
        v_has_parked_backlog := false;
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
