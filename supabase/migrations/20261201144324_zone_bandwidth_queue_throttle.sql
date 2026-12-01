-- Zone HTTP analytics bandwidth cron: cap GraphQL load and recover archived jobs.
-- docs/files-bandwidth.md.

-- ---------------------------------------------------------------------------
-- 1. One consumer call per minute, batch size at most 2 (not 10 x LEAST(visible/10, 10)).
-- ---------------------------------------------------------------------------
UPDATE public.cron_tasks
SET
  batch_size = 1,
  description = 'Consume one cron_bandwidth_zone message per minute (GraphQL budget)',
  updated_at = pg_catalog.now()
WHERE name = 'zone_bandwidth_queue';

CREATE OR REPLACE FUNCTION public.process_function_queue(
    queue_name text, batch_size integer DEFAULT 950
) RETURNS void
LANGUAGE plpgsql
SET search_path TO ''
AS $$
DECLARE
  calls_needed int;
  headers jsonb;
  queue_size bigint;
  request_timeout_ms int;
  url text;
  onboarding_queue boolean := queue_name = 'cron_onboarding_refresh_apps';
  awaited_queue boolean := queue_name = 'cron_onboarding_refresh_apps';
  zone_bandwidth_queue boolean := queue_name = 'cron_bandwidth_zone';
BEGIN
  EXECUTE pg_catalog.format(
    'SELECT count(*) FROM pgmq.%I WHERE vt <= $1',
    'q_' || queue_name
  )
  INTO queue_size
  USING pg_catalog.clock_timestamp();

  IF queue_size > 0 THEN
    IF onboarding_queue THEN
      batch_size := LEAST(batch_size, 4);
    ELSIF zone_bandwidth_queue THEN
      batch_size := LEAST(batch_size, 2);
    END IF;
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

  calls_needed := CASE
      WHEN awaited_queue THEN 1
      WHEN zone_bandwidth_queue THEN 1
      ELSE LEAST(
        pg_catalog.ceil(queue_size / batch_size::double precision)::int,
        10
      )
    END;

    PERFORM public.http_dispatch_post(
      p_target := queue_name,
      p_url := url,
      p_headers := headers,
      p_body := pg_catalog.jsonb_build_object(
        'queue_name', queue_name,
        'batch_size', batch_size,
        'wait_for_completion', awaited_queue
      ),
      p_timeout_ms := request_timeout_ms,
      p_calls := calls_needed
    );
  END IF;
END;
$$;

ALTER FUNCTION public.process_function_queue(text, integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.process_function_queue(text, integer) FROM PUBLIC;

-- ---------------------------------------------------------------------------
-- 2. Push budget-depleted retries at least 300s out (not the default 120s vt).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.delay_cron_bandwidth_zone_queue_messages(
  p_msg_ids bigint[],
  p_delay_seconds integer DEFAULT 300
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_delay integer := GREATEST(LEAST(COALESCE(p_delay_seconds, 300), 3600), 300);
  v_updated integer;
BEGIN
  IF p_msg_ids IS NULL OR pg_catalog.cardinality(p_msg_ids) = 0 THEN
    RETURN 0;
  END IF;

  EXECUTE pg_catalog.format(
    $SQL$
    UPDATE pgmq.%I
    SET vt = pg_catalog.clock_timestamp() + pg_catalog.make_interval(secs => $1)
    WHERE msg_id = ANY($2::bigint[])
    $SQL$,
    'q_cron_bandwidth_zone'
  )
  USING v_delay, p_msg_ids;

  GET DIAGNOSTICS v_updated = ROW_COUNT;
  RETURN v_updated;
END;
$$;

ALTER FUNCTION public.delay_cron_bandwidth_zone_queue_messages(bigint[], integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.delay_cron_bandwidth_zone_queue_messages(bigint[], integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.delay_cron_bandwidth_zone_queue_messages(bigint[], integer) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.delay_cron_bandwidth_zone_queue_messages(bigint[], integer) TO service_role;

COMMENT ON FUNCTION public.delay_cron_bandwidth_zone_queue_messages(bigint[], integer) IS
'Extends visibility of cron_bandwidth_zone queue messages after GraphQL budget depletion (at least 300s).';

-- ---------------------------------------------------------------------------
-- 3. Re-queue archived cron_bandwidth_zone jobs with staggered delay (also called from enqueue).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.refresh_cron_bandwidth_zone_job_message(p_message jsonb)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  WITH app_ids AS (
    SELECT DISTINCT app.elem->>'app_id' AS app_id
    FROM pg_catalog.jsonb_array_elements(COALESCE(p_message->'payload'->'apps', '[]'::jsonb)) AS app(elem)
    WHERE app.elem->>'app_id' IS NOT NULL AND app.elem->>'app_id' <> ''
  ),
  owners AS (
    SELECT apps.app_id, apps.owner_org FROM public.apps
    UNION
    SELECT deleted_apps.app_id, deleted_apps.owner_org FROM public.deleted_apps
    UNION
    SELECT transferred.app_id, (transfer.entry->>'transferred_from')::uuid
    FROM (
      SELECT apps.app_id, apps.transfer_history FROM public.apps
      UNION ALL
      SELECT deleted_apps.app_id, deleted_apps.transfer_history FROM public.deleted_apps
    ) AS transferred
    CROSS JOIN LATERAL pg_catalog.unnest(transferred.transfer_history) AS transfer(entry)
    WHERE transfer.entry->>'transferred_from' ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
  ),
  pairs AS (
    SELECT owners.app_id, owners.owner_org
    FROM owners
    INNER JOIN app_ids ON app_ids.app_id = owners.app_id
  )
  SELECT CASE
    WHEN p_message->'payload'->>'date' IS NULL OR NOT EXISTS (SELECT 1 FROM app_ids) THEN NULL::jsonb
    ELSE pg_catalog.jsonb_build_object(
      'function_name', COALESCE(p_message->>'function_name', 'cron_bandwidth_zone'),
      'function_type', COALESCE(p_message->>'function_type', 'cloudflare'),
      'payload', pg_catalog.jsonb_build_object(
        'date', p_message->'payload'->>'date',
        'apps', COALESCE(
          (SELECT pg_catalog.jsonb_agg(
            pg_catalog.jsonb_build_object('app_id', pairs.app_id, 'owner_org', pairs.owner_org)
            ORDER BY pairs.app_id, pairs.owner_org
          ) FROM pairs),
          '[]'::jsonb
        )
      )
    )
  END;
$$;

ALTER FUNCTION public.refresh_cron_bandwidth_zone_job_message(jsonb) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.refresh_cron_bandwidth_zone_job_message(jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.refresh_cron_bandwidth_zone_job_message(jsonb) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.refresh_cron_bandwidth_zone_job_message(jsonb) TO service_role;

COMMENT ON FUNCTION public.refresh_cron_bandwidth_zone_job_message(jsonb) IS
'Rebuilds cron_bandwidth_zone queue payloads with the current owner set for each app_id (live, deleted_apps, transfer_history).';

CREATE OR REPLACE FUNCTION public.requeue_archived_zone_bandwidth_jobs(p_limit integer DEFAULT 500)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_limit integer := GREATEST(1, LEAST(COALESCE(p_limit, 500), 5000));
  v_sent integer := 0;
  v_row record;
  v_position integer := 0;
  v_message jsonb;
  v_job_date text;
BEGIN
  FOR v_row IN
    SELECT archived.msg_id, archived.message
    FROM pgmq.a_cron_bandwidth_zone AS archived
    ORDER BY archived.msg_id
    LIMIT v_limit
    FOR UPDATE
  LOOP
    v_message := public.refresh_cron_bandwidth_zone_job_message(v_row.message);
    IF v_message IS NULL OR pg_catalog.jsonb_array_length(v_message->'payload'->'apps') = 0 THEN
      DELETE FROM pgmq.a_cron_bandwidth_zone WHERE msg_id = v_row.msg_id;
      CONTINUE;
    END IF;

    v_job_date := v_message->'payload'->>'date';

    SELECT pg_catalog.jsonb_set(
      v_message,
      '{payload,apps}',
      COALESCE(filtered.apps, '[]'::jsonb)
    )
    INTO v_message
    FROM (
      SELECT pg_catalog.jsonb_agg(stale.app ORDER BY stale.app->>'app_id', stale.app->>'owner_org') AS apps
      FROM pg_catalog.jsonb_array_elements(v_message->'payload'->'apps') AS stale(app)
      WHERE NOT EXISTS (
        SELECT 1
        FROM pgmq.q_cron_bandwidth_zone AS queued_job
        CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(queued_job.message->'payload'->'apps') AS queued_app(app)
        WHERE queued_job.message->'payload'->>'date' = v_job_date
          AND queued_app.app->>'app_id' = stale.app->>'app_id'
      )
    ) AS filtered;

    IF v_message IS NULL
      OR pg_catalog.jsonb_array_length(COALESCE(v_message->'payload'->'apps', '[]'::jsonb)) = 0 THEN
      DELETE FROM pgmq.a_cron_bandwidth_zone WHERE msg_id = v_row.msg_id;
      CONTINUE;
    END IF;

    IF EXISTS (
      SELECT 1
      FROM pgmq.q_cron_bandwidth_zone AS queued
      WHERE queued.message = v_message
    ) THEN
      DELETE FROM pgmq.a_cron_bandwidth_zone WHERE msg_id = v_row.msg_id;
      CONTINUE;
    END IF;

    v_position := v_position + 1;
    PERFORM pgmq.send(
      'cron_bandwidth_zone',
      v_message,
      (v_position - 1) * 60
    );
    DELETE FROM pgmq.a_cron_bandwidth_zone WHERE msg_id = v_row.msg_id;
    v_sent := v_sent + 1;
  END LOOP;

  RETURN v_sent;
END;
$$;

ALTER FUNCTION public.requeue_archived_zone_bandwidth_jobs(integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.requeue_archived_zone_bandwidth_jobs(integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.requeue_archived_zone_bandwidth_jobs(integer) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.requeue_archived_zone_bandwidth_jobs(integer) TO service_role;

COMMENT ON FUNCTION public.requeue_archived_zone_bandwidth_jobs(integer) IS
'Re-queues cron_bandwidth_zone messages from the archive with one-minute stagger. Idempotent: skips payloads already in the queue. Called automatically from enqueue_zone_bandwidth_jobs. docs/files-bandwidth.md';

-- ---------------------------------------------------------------------------
-- 4. Ten apps per message so two parallel zones stay inside the 15s queue timeout.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.enqueue_zone_bandwidth_jobs(
  p_from date DEFAULT NULL,
  p_to date DEFAULT NULL
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  c_apps_per_message CONSTANT integer := 10;
  c_messages_per_minute CONSTANT integer := 10;
  c_archived_requeue_per_run CONSTANT integer := 10;
  c_retention_days CONSTANT integer := 90;
  v_now timestamp without time zone := pg_catalog.timezone('UTC', pg_catalog.now());
  v_today date := (pg_catalog.timezone('UTC', pg_catalog.now()))::date;
  v_from date;
  v_to date;
  v_skip_queued boolean := p_from IS NULL AND p_to IS NULL;
  v_slot record;
  v_sent integer := 0;
  v_requeued integer := 0;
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
    RETURN public.requeue_archived_zone_bandwidth_jobs(c_archived_requeue_per_run);
  END IF;

  FOR v_slot IN
    WITH owners AS (
      SELECT apps.app_id, apps.owner_org FROM public.apps
      UNION
      SELECT deleted_apps.app_id, deleted_apps.owner_org FROM public.deleted_apps
      UNION
      SELECT transferred.app_id, (transfer.entry->>'transferred_from')::uuid
      FROM (
        SELECT apps.app_id, apps.transfer_history FROM public.apps
        UNION ALL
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
    candidates AS (
      SELECT DISTINCT usage_days.app_id, usage_days.owner_org, candidate.day
      FROM usage_days
      CROSS JOIN LATERAL (VALUES (usage_days.date), (usage_days.date + 1)) AS candidate(day)
      WHERE candidate.day >= v_from AND candidate.day < v_to
        AND (NOT v_skip_queued OR NOT EXISTS (
          SELECT 1
          FROM pgmq.q_cron_bandwidth_zone queued_job
          CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(queued_job.message->'payload'->'apps') AS queued_app(app)
          WHERE queued_job.message->'payload'->>'date' = candidate.day::text
            AND queued_app.app->>'app_id' = usage_days.app_id
        ))
    ),
    numbered AS (
      SELECT candidates.*,
        (pg_catalog.dense_rank() OVER (PARTITION BY candidates.day ORDER BY candidates.app_id) - 1) / c_apps_per_message AS chunk
      FROM candidates
    ),
    messages AS (
      SELECT
        pg_catalog.row_number() OVER (
          ORDER BY
            CASE WHEN v_skip_queued THEN numbered.day END DESC,
            CASE WHEN NOT v_skip_queued THEN numbered.day END ASC,
            numbered.chunk
        ) AS position,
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
    PERFORM pgmq.send_batch('cron_bandwidth_zone', v_slot.messages, v_slot.slot * 60);
    v_sent := v_sent + pg_catalog.cardinality(v_slot.messages);
  END LOOP;

  v_requeued := public.requeue_archived_zone_bandwidth_jobs(c_archived_requeue_per_run);
  RETURN v_sent + v_requeued;
END;
$$;

COMMENT ON FUNCTION public.enqueue_zone_bandwidth_jobs(date, date) IS
'Queues cron_bandwidth_zone jobs (one per UTC day and 10 apps). After normal enqueue, re-queues up to 10 archived jobs (idempotent, one-minute stagger). No arguments: today, plus yesterday during hours 0-2 UTC. With [p_from, p_to): history backfill, clipped to the last 90 days. Returns messages sent plus archived rows re-queued. docs/files-bandwidth.md.';