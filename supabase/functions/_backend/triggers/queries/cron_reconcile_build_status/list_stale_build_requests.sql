SELECT id, builder_job_id, app_id, owner_org, requested_by, platform, build_mode, status, created_at
FROM public.build_requests
WHERE status <> ALL(:terminalStatuses::varchar[])
  AND updated_at < :staleCutoff::timestamptz
ORDER BY updated_at ASC
LIMIT :batchLimit
