SELECT app_id, existing_app, name, need_onboarding, onboarding
FROM public.apps
WHERE app_id = :appId
LIMIT 2
