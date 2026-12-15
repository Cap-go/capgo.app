SELECT a.name, a.icon_url, a.owner_org, br.owner_org AS build_owner_org, br.build_mode, br.build_config, br.created_at, br.completed_at
FROM public.apps AS a
LEFT JOIN public.build_requests AS br
  ON br.app_id = a.app_id AND br.builder_job_id = :jobId
WHERE a.app_id = :appId
ORDER BY br.created_at DESC NULLS LAST
LIMIT 1
