SELECT icon_url, owner_org
FROM public.apps
WHERE app_id = :appId
