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
       role_bindings.is_direct
FROM public.role_bindings
INNER JOIN public.roles ON role_bindings.role_id = roles.id
WHERE role_bindings.org_id = :orgId
ORDER BY role_bindings.granted_at
