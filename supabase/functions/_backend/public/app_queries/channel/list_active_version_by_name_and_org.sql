SELECT id
FROM public.app_versions
WHERE app_id = :appId
  AND name = :name
  AND owner_org = :ownerOrg::uuid
  AND deleted = false
LIMIT 2
