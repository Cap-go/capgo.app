SELECT br.platform, br.status, a.name, a.owner_org, br.build_config
FROM public.build_requests AS br
JOIN public.apps AS a ON a.app_id = br.app_id
WHERE br.app_id = :appId AND br.builder_job_id = :jobId
ORDER BY br.created_at DESC
LIMIT 1
