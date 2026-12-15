SELECT channels.rbac_id AS "rbacId",
       channels.id AS "legacyId"
FROM public.channels
WHERE channels.id = :legacyChannelId
  AND channels.app_id = :publicAppId
  AND channels.owner_org = :orgId
LIMIT 1
