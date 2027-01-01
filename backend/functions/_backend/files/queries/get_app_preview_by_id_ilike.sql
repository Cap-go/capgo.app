SELECT app_id, allow_preview
FROM public.apps
WHERE pg_catalog.lower(app_id) = pg_catalog.lower(:appId)
LIMIT 1
