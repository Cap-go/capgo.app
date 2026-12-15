SELECT id, name
FROM public.app_versions
WHERE app_id = :appId AND name = ANY(:versionNames::varchar[])
