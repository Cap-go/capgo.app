SELECT app_id
FROM public.apps
WHERE created_at < :createdBefore::timestamptz
