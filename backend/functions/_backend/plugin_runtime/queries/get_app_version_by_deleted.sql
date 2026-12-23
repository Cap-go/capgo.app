SELECT id::float8 AS id, owner_org
FROM public.app_versions
WHERE app_id = :appId
  AND name = :versionName
  AND deleted = :allowedDeleted
LIMIT 1
