-- Throttle cron_bandwidth_zone queue dispatch and GraphQL budget retries.

UPDATE public.cron_tasks
SET
  batch_size = 2,
  description = 'Consume cron_bandwidth_zone messages slowly (GraphQL budget)',
  task_type = 'function',
  target = 'public.wake_cron_bandwidth_zone_queue()',
  updated_at = pg_catalog.now()
WHERE name = 'zone_bandwidth_queue';

CREATE OR REPLACE FUNCTION public.wake_cron_bandwidth_zone_queue()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  queue_size bigint;
  cron_batch_size integer;
BEGIN
  SELECT batch_size
  INTO cron_batch_size
  FROM public.cron_tasks
  WHERE name = 'zone_bandwidth_queue';

  IF cron_batch_size IS NULL THEN
    cron_batch_size := 2;
  END IF;

  EXECUTE pg_catalog.format(
    'SELECT count(*) FROM pgmq.%I WHERE vt <= $1',
    'q_cron_bandwidth_zone'
  )
  INTO queue_size
  USING pg_catalog.clock_timestamp();

  IF queue_size > 0 THEN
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
$$;

ALTER FUNCTION public.wake_cron_bandwidth_zone_queue() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.wake_cron_bandwidth_zone_queue() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.wake_cron_bandwidth_zone_queue() FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.wake_cron_bandwidth_zone_queue() TO service_role;

COMMENT ON FUNCTION public.wake_cron_bandwidth_zone_queue() IS
'Cron drain for cron_bandwidth_zone: one consumer wakeup per tick when the queue holds visible messages.';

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