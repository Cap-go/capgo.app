UPDATE public.apps
SET last_version = :lastVersion
WHERE app_id = :appId AND owner_org = :ownerOrg
