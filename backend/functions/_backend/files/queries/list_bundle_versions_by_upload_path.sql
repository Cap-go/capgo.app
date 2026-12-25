SELECT id
FROM public.app_versions
WHERE owner_org = :ownerOrg
  AND app_id = :appId
  AND (name = :bundleName OR r2_path = :r2Path)
  AND COALESCE(deleted, false) = false
