-- update_app_versions_retention() runs every 10 minutes and read every live
-- bundle each time, looking its app up to three times per bundle (mean 2.2 s,
-- max 14 s in production), while the other cron tasks waited behind it.
--
-- Start from the apps and take each app's oldest 100 expired bundles from
-- idx_app_versions_app_deleted_created_at instead. Same bundles, same limits
-- (300 per run, 100 per app, oldest first). NOW() stays unqualified:
-- backend/tests/16_test_retention.sql freezes time through it.

CREATE OR REPLACE FUNCTION public.update_app_versions_retention()
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
BEGIN
    UPDATE public.app_versions AS target
    SET deleted = true
    WHERE target.id IN (
        SELECT oldest.id
        FROM public.apps AS a
        CROSS JOIN LATERAL (
            SELECT av.id, av.created_at
            FROM public.app_versions AS av
            WHERE av.app_id = a.app_id
              AND av.deleted = false
              AND av.name NOT IN ('builtin', 'unknown')
              AND av.created_at < NOW() - make_interval(secs => a.retention)
              AND NOT EXISTS (
                  SELECT 1
                  FROM public.channels AS c
                  WHERE c.app_id = av.app_id
                    AND (c.version = av.id OR c.rollout_version = av.id)
              )
            ORDER BY av.created_at, av.id
            LIMIT 100
        ) AS oldest
        WHERE a.retention >= 0
          AND a.retention < 63113904
        ORDER BY oldest.created_at, oldest.id
        LIMIT 300
    );
END;
$function$;
