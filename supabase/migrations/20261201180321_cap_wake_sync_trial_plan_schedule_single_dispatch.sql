-- trial_at updates called process_function_queue(..., 1), which fans out to up to
-- 10 HTTP consumer calls when the queue already has backlog. One trial change must
-- schedule at most one wakeup; high_frequency_queues still drains backlog.
SET LOCAL lock_timeout = '2s';

CREATE OR REPLACE FUNCTION public.wake_sync_trial_plan_schedule(
  p_customer_id text,
  p_trial_at timestamptz
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  PERFORM pgmq.send(
    'sync_trial_plan_schedule',
    pg_catalog.jsonb_build_object(
      'function_name', 'sync_trial_plan_schedule',
      'function_type', 'cloudflare',
      'payload', pg_catalog.jsonb_build_object(
        'customerId', p_customer_id,
        'trialAt', pg_catalog.to_jsonb(p_trial_at)
      )
    )
  );

  PERFORM public.http_dispatch_post(
    p_target := 'sync_trial_plan_schedule',
    p_url := public.get_db_url() || '/functions/v1/triggers/queue_consumer/sync',
    p_headers := pg_catalog.jsonb_build_object(
      'Content-Type', 'application/json',
      'apisecret', public.get_apikey()
    ),
    p_body := pg_catalog.jsonb_build_object(
      'queue_name', 'sync_trial_plan_schedule',
      'batch_size', 1,
      'wait_for_completion', false
    ),
    p_timeout_ms := 8000,
    p_calls := 1
  );
END;
$$;

ALTER FUNCTION public.wake_sync_trial_plan_schedule(text, timestamptz) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.wake_sync_trial_plan_schedule(text, timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.wake_sync_trial_plan_schedule(text, timestamptz) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.wake_sync_trial_plan_schedule(text, timestamptz) TO service_role;