SELECT owner_org
FROM public.apps
WHERE app_id = :appId
FOR UPDATE
