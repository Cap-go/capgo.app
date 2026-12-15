SELECT *
FROM public.apps
WHERE owner_org = :ownerOrg::uuid AND app_id = :appId AND need_onboarding = true
LIMIT 2
