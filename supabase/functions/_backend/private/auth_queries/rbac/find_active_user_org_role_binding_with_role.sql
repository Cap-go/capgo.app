SELECT role_bindings.id
FROM public.role_bindings
INNER JOIN public.roles ON (role_bindings.role_id = roles.id AND role_bindings.scope_type = roles.scope_type)
WHERE role_bindings.principal_type = 'user'
  AND role_bindings.principal_id = :principalId
  AND role_bindings.org_id = :orgId
  AND (role_bindings.expires_at IS NULL OR role_bindings.expires_at > now())
LIMIT 1
