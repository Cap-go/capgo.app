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
-- 3. One-shot recovery: re-queue archived cron_bandwidth_zone jobs with staggered delay.
-- ---------------------------------------------------------------------------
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
BEGIN
  FOR v_row IN
    SELECT archived.msg_id, archived.message
    FROM pgmq.a_cron_bandwidth_zone AS archived
    ORDER BY archived.msg_id
    LIMIT v_limit
    FOR UPDATE
  LOOP
    IF EXISTS (
      SELECT 1
      FROM pgmq.q_cron_bandwidth_zone AS queued
      WHERE queued.message = v_row.message
    ) THEN
      DELETE FROM pgmq.a_cron_bandwidth_zone WHERE msg_id = v_row.msg_id;
      CONTINUE;
    END IF;

    v_position := v_position + 1;
    PERFORM pgmq.send(
      'cron_bandwidth_zone',
      v_row.message,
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
'Re-queues cron_bandwidth_zone messages from the archive with one-minute stagger. Idempotent: skips payloads already in the queue. docs/files-bandwidth.md.';