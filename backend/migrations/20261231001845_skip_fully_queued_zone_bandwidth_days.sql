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

  -- Hourly runs request today and sometimes yesterday. Check at most one
  -- hour of queue capacity before expanding owners and usage. Any subset
  -- proving all requested dates are covered is sufficient. On a miss the
  -- original per-day check below still sees the entire queue.
  IF v_skip_queued AND (
    SELECT pg_catalog.count(DISTINCT queued.payload->>'date')
    FROM (
      SELECT q.message->'payload' AS payload
      FROM pgmq.q_cron_bandwidth_zone q
      LIMIT 60 * c_messages_per_minute
    ) AS queued
    WHERE queued.payload->>'date' IN (v_from::text, v_today::text)
      AND COALESCE((queued.payload->>'backfill')::boolean, false) = false
  ) = v_to - v_from THEN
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

ALTER FUNCTION public.enqueue_zone_bandwidth_jobs(date, date) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.enqueue_zone_bandwidth_jobs(date, date)
FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.enqueue_zone_bandwidth_jobs(date, date)
TO service_role;
