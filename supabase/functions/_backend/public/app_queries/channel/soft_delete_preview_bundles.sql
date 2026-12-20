UPDATE public.app_versions
SET deleted = true
WHERE id = ANY(:versionIds::bigint[])
  AND app_id = :appId
  AND owner_org = :ownerOrg::uuid
  AND deleted = false
  AND created_by_apikey_rbac_id = :apikeyRbacId::uuid
RETURNING id
