SELECT id
FROM public.app_versions
WHERE owner_org = :ownerOrg
  AND app_id = :appId
  AND r2_path = :r2Path
  AND COALESCE(deleted, false) = false
  AND storage_provider IS DISTINCT FROM 'r2-direct'
LIMIT 1
