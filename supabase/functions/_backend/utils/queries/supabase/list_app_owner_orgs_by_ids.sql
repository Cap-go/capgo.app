SELECT app_id, owner_org
FROM public.apps
WHERE app_id = ANY(:appIds::text[])
