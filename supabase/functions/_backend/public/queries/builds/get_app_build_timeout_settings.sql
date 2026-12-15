SELECT build_timeout_seconds, build_timeout_updated_at
FROM public.apps
WHERE app_id = :appId
LIMIT 2
