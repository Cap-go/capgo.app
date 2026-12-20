SELECT app_id
FROM public.apps
WHERE app_id = ANY(:dueIds::varchar[])
ORDER BY app_id
FOR UPDATE
