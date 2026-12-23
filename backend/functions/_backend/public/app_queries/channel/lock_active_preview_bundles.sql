SELECT id, created_by_apikey_rbac_id
FROM public.app_versions
WHERE id = ANY(:versionIds::bigint[])
  AND app_id = :appId
  AND owner_org = :ownerOrg::uuid
  AND deleted = false
ORDER BY id
FOR UPDATE
