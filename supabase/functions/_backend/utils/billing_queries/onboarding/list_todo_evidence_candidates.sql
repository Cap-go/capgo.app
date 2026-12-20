SELECT app_id, created_at, onboarding, owner_org
FROM public.apps
WHERE app_id = ANY(:appIds::varchar[])
ORDER BY app_id
