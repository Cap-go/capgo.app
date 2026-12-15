SELECT owner_org, need_onboarding
FROM public.apps
WHERE app_id = :appId
LIMIT 1
