-- version_retention ran once a day (00:40 UTC) and soft-deleted every expired
-- unserved bundle in one statement: ~3.1k bundles across ~1k apps on
-- 2026-12-19. Each soft delete republishes the app's plugin-state documents
-- (bundle and manifest documents carry the deleted flag), and each
-- publication queues edge-cache purges with follow-ups, so ~10k purges landed
-- at once. Some waited past 300 s and /replication reported
-- updates_cache_purge_stale every night around 00:45-00:53.
--
-- Run it every 10 minutes and soft-delete at most 300 bundles per run, oldest
-- first, and at most 100 per app per run so one app's backlog cannot hold up
-- every other app. That still covers 43k bundles a day (14.4k per app; daily
-- volume is ~3k), and each run queues a few hundred purges instead of ten
-- thousand.

CREATE OR REPLACE FUNCTION public.update_app_versions_retention()
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
BEGIN
    UPDATE public.app_versions AS target
    SET deleted = true
    WHERE target.id IN (
        SELECT eligible.id
        FROM (
            SELECT
                av.id,
                av.created_at,
                row_number() OVER (
                    PARTITION BY av.app_id
                    ORDER BY av.created_at, av.id
                ) AS app_rank
            FROM public.app_versions AS av
            WHERE av.deleted = false
              AND (SELECT retention FROM public.apps WHERE apps.app_id = av.app_id) >= 0
              AND (SELECT retention FROM public.apps WHERE apps.app_id = av.app_id) < 63113904
              AND av.name NOT IN ('builtin', 'unknown')
              AND av.created_at < (
                  SELECT NOW() - make_interval(secs => apps.retention)
                  FROM public.apps
                  WHERE apps.app_id = av.app_id
              )
              AND NOT EXISTS (
                  SELECT 1
                  FROM public.channels AS c
                  WHERE c.app_id = av.app_id
                    AND (c.version = av.id OR c.rollout_version = av.id)
              )
        ) AS eligible
        WHERE eligible.app_rank <= 100
        ORDER BY eligible.created_at, eligible.id
        LIMIT 300
    );
END;
$function$;

UPDATE public.cron_tasks
SET minute_interval = 10,
    run_at_hour = NULL,
    run_at_minute = NULL,
    run_at_second = 0,
    description = 'Update app versions retention (at most 300 bundles, 100 per app, every 10 minutes)',
    updated_at = now()
WHERE name = 'version_retention';
