-- One consumer per scheduled wake, even under backlog. Cap direct deploy-report
-- wakes too, without making email an awaited queue. Four jobs fit in one
-- parallel wave (45s maximum per job, 120s visibility).
CREATE OR REPLACE FUNCTION public.process_function_queue(
    queue_name text,
    batch_size integer DEFAULT 950
) RETURNS void
LANGUAGE plpgsql
SET search_path TO ''
AS $_$
DECLARE
  calls_needed int;
  effective_batch_size int := batch_size;
  count_limit bigint;
  headers jsonb;
  queue_size bigint;
  request_timeout_ms int;
  url text;
  single_call boolean := queue_name IN ('cron_onboarding_refresh_apps', 'cron_email');
  awaited_queue boolean := queue_name = 'cron_onboarding_refresh_apps';
BEGIN
  IF single_call THEN
    effective_batch_size := LEAST(effective_batch_size, 4);
  END IF;

  -- calls_needed is capped at 10 (1 for onboarding and email), so scanning past
  -- 10 * effective_batch_size ready rows can never change the result.
  count_limit := CASE
    WHEN single_call THEN 1::bigint
    ELSE GREATEST(COALESCE(effective_batch_size, 1), 1)::bigint * 10
  END;

  -- Bind the cutoff and limit as parameters: clock_timestamp() is volatile, so inline
  -- it would be re-evaluated per row and could not bound the vt index scan.
  EXECUTE pg_catalog.format(
    'SELECT pg_catalog.count(*) FROM (SELECT 1 FROM pgmq.%I WHERE vt <= $1 LIMIT $2) AS ready_rows',
    'q_' || queue_name
  )
  INTO queue_size
  USING pg_catalog.clock_timestamp(), count_limit;

  IF queue_size > 0 THEN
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

    calls_needed := LEAST(
      pg_catalog.ceil(queue_size / effective_batch_size::double precision)::int,
      10
    );

    IF single_call THEN
      calls_needed := 1;
    END IF;

    PERFORM public.http_dispatch_post(
      p_target := queue_name,
      p_url := url,
      p_headers := headers,
      p_body := pg_catalog.jsonb_build_object(
        'queue_name', queue_name,
        'batch_size', effective_batch_size,
        'wait_for_completion', awaited_queue
      ),
      p_timeout_ms := request_timeout_ms,
      p_calls := calls_needed
    );
  END IF;
END;
$_$;

-- Keep unrelated queues on their existing schedule. Inherit the previous
-- enabled flag so a disabled scheduler stays disabled on self-hosted installs.
WITH previous AS (
  UPDATE public.cron_tasks
  SET target = (target::jsonb - 'cron_email')::text, updated_at = pg_catalog.now()
  WHERE name = 'low_frequency_queues' AND target::jsonb ? 'cron_email'
  RETURNING enabled
)
INSERT INTO public.cron_tasks (name, description, task_type, target, batch_size, second_interval, enabled)
SELECT 'email_queue', 'Process up to four email jobs every ten seconds', 'function_queue',
       '["cron_email"]', 4, 10, enabled
FROM previous;
