SELECT owner_org
FROM public.apps
WHERE id = :appId::uuid
FOR SHARE
