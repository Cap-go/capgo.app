SELECT need_onboarding, owner_org, name, app_id, onboarding, device_data_collection
FROM public.apps
WHERE app_id = :appId
