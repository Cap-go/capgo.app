SELECT role_bindings.id,
       role_bindings.principal_type,
       role_bindings.principal_id,
       role_bindings.role_id,
       roles.name AS "role_name",
       roles.description AS "role_description",
       role_bindings.scope_type,
       role_bindings.org_id,
       role_bindings.app_id,
       role_bindings.channel_id,
       role_bindings.granted_at,
       role_bindings.granted_by,
       role_bindings.expires_at,
       role_bindings.reason,
       role_bindings.is_direct,
       CASE
         WHEN role_bindings.principal_type = 'user' THEN users.email
         WHEN role_bindings.principal_type = 'group' THEN groups.name
         ELSE role_bindings.principal_id::text
       END AS "principal_name"
FROM public.role_bindings
INNER JOIN public.roles ON role_bindings.role_id = roles.id
LEFT JOIN public.users ON (role_bindings.principal_type = 'user' AND role_bindings.principal_id = users.id)
LEFT JOIN public.groups ON (role_bindings.principal_type = 'group' AND role_bindings.principal_id = groups.id)
WHERE role_bindings.scope_type = 'channel'
  AND role_bindings.app_id = :appId
  AND role_bindings.org_id = :orgId
ORDER BY role_bindings.granted_at
