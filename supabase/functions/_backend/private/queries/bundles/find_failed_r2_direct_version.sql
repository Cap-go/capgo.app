SELECT id, r2_path, owner_org
FROM public.app_versions
WHERE name = :name
  AND app_id = :appId
  AND storage_provider = 'r2-direct'
  AND deleted = false
LIMIT 2
