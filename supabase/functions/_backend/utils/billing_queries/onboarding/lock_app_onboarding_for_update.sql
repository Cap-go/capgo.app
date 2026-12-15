SELECT onboarding, owner_org, need_onboarding
FROM public.apps
WHERE app_id = :appId
FOR UPDATE
