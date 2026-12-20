SELECT block_provider_infra_requests
FROM public.apps
WHERE app_id = :appId
LIMIT 1
