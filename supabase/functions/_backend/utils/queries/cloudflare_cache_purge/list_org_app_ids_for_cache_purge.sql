SELECT app_id
FROM public.apps
WHERE owner_org = :orgId::uuid
ORDER BY app_id
