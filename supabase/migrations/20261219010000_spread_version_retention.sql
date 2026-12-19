-- A single retention transaction releases thousands of version updates at
-- commit. Each deletion queues files and app purges plus delayed repeats.
-- Keep each app together for tag coalescing, with five minutes between
-- groups so the last scheduled repeat (+180s) can drain before the next.
-- Leave the existing no-argument RPC available for explicit full sweeps.
CREATE FUNCTION public.update_app_versions_retention_slot()
RETURNS void
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_slot integer;
  v_due timestamptz;
  v_writer text;
  v_finished timestamptz;
  v_next_daily timestamptz;
BEGIN
  -- One durable cursor, even when the scheduler coalesces missed minutes
  -- or discards its catch-up window. A failed update rolls back the cursor.
  SELECT (payload->>'slot')::integer, (payload->>'due_at')::timestamptz, payload->>'writer_xid'
  INTO v_slot, v_due, v_writer
  FROM public.cron_tasks
  WHERE name = 'version_retention' AND enabled
    AND target = 'public.update_app_versions_retention_slot()'
  FOR UPDATE;

  IF v_slot IS NULL OR v_slot NOT BETWEEN 0 AND 11 OR v_due IS NULL THEN
    RETURN;
  END IF;

  -- Other tasks can keep the scheduler transaction open indefinitely.
  -- Start the cooldown only once a different transaction sees its commit.
  IF v_writer IS NOT NULL THEN
    IF v_writer <> pg_catalog.pg_current_xact_id()::text THEN
      UPDATE public.cron_tasks
      SET payload = pg_catalog.jsonb_build_object(
        'slot', v_slot,
        'due_at', GREATEST(v_due, pg_catalog.clock_timestamp() + interval '5 minutes')
      )
      WHERE name = 'version_retention';
    END IF;
    RETURN;
  END IF;

  IF v_due > pg_catalog.clock_timestamp() THEN
    RETURN;
  END IF;

  UPDATE public.app_versions AS av
  SET deleted = true
  FROM public.apps AS a
  WHERE a.app_id = av.app_id
    AND pg_catalog.mod(pg_catalog.abs(pg_catalog.hashtext(a.app_id)::bigint), 12) = v_slot
    AND a.retention >= 0 AND a.retention < 63113904
    AND av.deleted = false
    AND av.name NOT IN ('builtin', 'unknown')
    AND av.created_at < pg_catalog.now() - pg_catalog.make_interval(secs => a.retention)
    AND NOT EXISTS (
      SELECT 1 FROM public.channels AS c
      WHERE c.app_id = av.app_id AND (c.version = av.id OR c.rollout_version = av.id)
    );

  v_finished := pg_catalog.clock_timestamp();
  v_next_daily := ((v_finished AT TIME ZONE 'UTC')::date + time '00:40') AT TIME ZONE 'UTC';
  IF v_next_daily <= v_finished THEN
    v_next_daily := v_next_daily + interval '24 hours';
  END IF;

  UPDATE public.cron_tasks
  SET payload = pg_catalog.jsonb_build_object(
    'slot', (v_slot + 1) % 12,
    'writer_xid', pg_catalog.pg_current_xact_id()::text,
    'due_at', CASE WHEN v_slot = 11 THEN v_next_daily ELSE v_finished END
  )
  WHERE name = 'version_retention';
END;
$$;

REVOKE ALL ON FUNCTION public.update_app_versions_retention_slot() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.update_app_versions_retention_slot() TO service_role;

-- Poll once a minute, starting the first cycle at the next 00:40 UTC.
-- Keep the existing enable switch and leave customized schedules alone.
UPDATE public.cron_tasks
SET target = 'public.update_app_versions_retention_slot()',
    minute_interval = 1, run_at_hour = NULL, run_at_minute = NULL,
    payload = pg_catalog.jsonb_build_object(
      'slot', 0,
      'due_at', (((pg_catalog.now() AT TIME ZONE 'UTC' - interval '40 minutes')::date + 1)
                 + time '00:40') AT TIME ZONE 'UTC'
    )
WHERE name = 'version_retention' AND target = 'public.update_app_versions_retention()'
  AND task_type = 'function' AND run_at_hour = 0 AND run_at_minute = 40
  AND second_interval IS NULL AND minute_interval IS NULL AND hour_interval IS NULL
  AND run_on_dow IS NULL AND run_on_day IS NULL AND payload IS NULL;
