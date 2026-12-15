SELECT onboarding, created_at, owner_org
FROM public.apps
WHERE app_id = :appId
LIMIT 2
