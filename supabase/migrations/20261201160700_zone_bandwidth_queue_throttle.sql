-- Throttle cron_bandwidth_zone queue dispatch and GraphQL budget retries.

UPDATE public.cron_tasks
SET
  batch_size = 2,
  description = 'Consume cron_bandwidth_zone messages slowly (GraphQL budget)',
  updated_at = pg_catalog.now()
WHERE name = 'zone_bandwidth_queue';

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