-- A single retention transaction releases thousands of version updates at
-- commit. Each deletion queues files and app purges plus delayed repeats.
-- Keep each app together for tag coalescing, with five minutes between
-- groups so the last scheduled repeat (+180s) can drain before the next.
-- Leave the existing no-argument RPC available for explicit full sweeps.
CREATE FUNCTION public.update_app_versions_retention_slot(p_slot integer)
RETURNS void
LANGUAGE sql
SET search_path = ''
AS $$
  UPDATE public.app_versions AS av
  SET deleted = true
  FROM public.apps AS a
  WHERE a.app_id = av.app_id
    AND pg_catalog.mod(pg_catalog.abs(pg_catalog.hashtext(a.app_id)::bigint), 12) = p_slot
    AND a.retention >= 0 AND a.retention < 63113904
    AND av.deleted = false
    AND av.name NOT IN ('builtin', 'unknown')
    AND av.created_at < pg_catalog.now() - pg_catalog.make_interval(secs => a.retention)
    AND NOT EXISTS (
      SELECT 1 FROM public.channels AS c
      WHERE c.app_id = av.app_id AND (c.version = av.id OR c.rollout_version = av.id)
    );
$$;

REVOKE ALL ON FUNCTION public.update_app_versions_retention_slot(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.update_app_versions_retention_slot(integer) TO service_role;

-- Explicit daily tasks let the scheduler catch up missed minutes. Preserve
-- the original start time and enabled state, including disabled installs.
WITH original AS (
  UPDATE public.cron_tasks
  SET target = 'public.update_app_versions_retention_slot(0)'
  WHERE name = 'version_retention' AND target = 'public.update_app_versions_retention()'
    AND task_type = 'function' AND run_at_hour = 0 AND run_at_minute = 40
    AND second_interval IS NULL AND minute_interval IS NULL AND hour_interval IS NULL
    AND run_on_dow IS NULL AND run_on_day IS NULL
  RETURNING name, description, enabled
)
INSERT INTO public.cron_tasks (name, description, target, enabled, run_at_hour, run_at_minute)
SELECT name || '_' || slot, description,
       pg_catalog.format('public.update_app_versions_retention_slot(%s)', slot),
       enabled, (40 + slot * 5) / 60, (40 + slot * 5) % 60
FROM original CROSS JOIN pg_catalog.generate_series(1, 11) AS slots(slot);
