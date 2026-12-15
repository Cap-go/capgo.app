SELECT *
FROM public.apps
WHERE owner_org = :ownerOrg::uuid AND need_onboarding = true
ORDER BY created_at DESC
LIMIT 2
