SELECT app_id, platform,
  bool_or(status IN ('succeeded', 'released')) AS succeeded,
  bool_or(status = 'failed') AS failed
FROM public.build_requests
WHERE app_id = ANY(:appIds::varchar[])
  AND platform IN ('ios', 'android')
  AND status IN ('succeeded', 'released', 'failed')
GROUP BY app_id, platform
