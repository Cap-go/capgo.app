SELECT
  id,
  app_id AS "appId",
  deleted,
  deleted_at AS "deletedAt",
  storage_provider AS "storageProvider",
  session_key AS "sessionKey"
FROM public.app_versions
WHERE id = :versionId::int8
LIMIT 1
