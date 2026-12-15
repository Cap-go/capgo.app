SELECT app_id
FROM public.apps
WHERE owner_org = :orgId::uuid AND app_id > :afterAppId
ORDER BY app_id
LIMIT 101
