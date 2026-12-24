SELECT id, app_id, name, storage_provider, deleted, owner_org
FROM public.app_versions
WHERE name = :name
  AND app_id = :appId
  AND deleted = false
LIMIT 2
