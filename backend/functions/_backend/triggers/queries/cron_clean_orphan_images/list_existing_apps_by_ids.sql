SELECT app_id
FROM public.apps
WHERE app_id = ANY(:appIds::varchar[])
