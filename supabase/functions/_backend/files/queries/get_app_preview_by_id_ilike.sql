SELECT app_id, allow_preview
FROM public.apps
WHERE app_id ILIKE :pattern
LIMIT 1
