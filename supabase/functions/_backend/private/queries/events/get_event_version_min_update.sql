SELECT id, min_update_version
FROM public.app_versions
WHERE app_id = :appId
  AND name = :versionName
LIMIT 2
