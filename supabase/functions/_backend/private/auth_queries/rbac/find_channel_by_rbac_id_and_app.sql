SELECT channels.rbac_id AS "rbacId",
       channels.id AS "legacyId"
FROM public.channels
WHERE channels.rbac_id = :channelRbacId
  AND channels.app_id = :publicAppId
  AND channels.owner_org = :orgId
LIMIT 1
