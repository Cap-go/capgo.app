SELECT *
FROM public.sso_providers
WHERE org_id = :orgId
ORDER BY created_at DESC
LIMIT 1000
