SELECT s.id, s.platform, s.status, s.url, s.started_at, s.finished_at,
       l.build_time_unit, l.billable_seconds
FROM public.simulator_sessions s
LEFT JOIN public.build_logs l ON l.build_id = s.id::varchar AND l.org_id = s.owner_org
WHERE s.owner_org = :orgId AND s.app_id = :appId
ORDER BY s.created_at DESC
LIMIT 50
