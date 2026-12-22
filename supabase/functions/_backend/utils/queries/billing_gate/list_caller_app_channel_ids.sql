SELECT c.id AS channel_id, rb.expires_at
FROM public.apps AS a
INNER JOIN public.channels AS c ON c.app_id = a.app_id AND c.owner_org = a.owner_org
INNER JOIN public.role_bindings AS rb
  ON rb.scope_type = public.rbac_scope_channel()
  AND rb.org_id = a.owner_org
  AND rb.app_id = a.id
  AND rb.channel_id = c.rbac_id
WHERE a.app_id = :appId
  AND (
    (:principalType = 'apikey' AND rb.principal_type = public.rbac_principal_apikey() AND rb.principal_id = :principalId::uuid)
    OR (:principalType = 'user' AND rb.principal_type = public.rbac_principal_user() AND rb.principal_id = :principalId::uuid)
    OR (:principalType = 'user' AND rb.principal_type = public.rbac_principal_group() AND EXISTS (
      SELECT 1
      FROM public.group_members AS gm
      INNER JOIN public.groups AS g ON g.id = gm.group_id
      WHERE gm.user_id = :principalId::uuid
        AND gm.group_id = rb.principal_id
        AND g.org_id = a.owner_org
    ))
  )
ORDER BY c.id ASC
