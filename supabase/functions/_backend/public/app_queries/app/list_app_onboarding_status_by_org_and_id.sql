SELECT id, need_onboarding
FROM public.apps
WHERE owner_org = :ownerOrg::uuid AND app_id = :appId
LIMIT 2
