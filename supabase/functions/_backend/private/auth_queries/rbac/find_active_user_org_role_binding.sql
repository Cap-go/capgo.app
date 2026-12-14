SELECT role_bindings.id
FROM public.role_bindings
WHERE role_bindings.principal_type = 'user'
  AND role_bindings.principal_id = :userId
  AND role_bindings.org_id = :orgId
  AND (role_bindings.expires_at IS NULL OR role_bindings.expires_at > now())
LIMIT 1
