SELECT r.name
FROM public.role_bindings rb
JOIN public.roles r ON r.id = rb.role_id
WHERE rb.principal_type = public.rbac_principal_user()
  AND rb.principal_id = :userId
  AND rb.scope_type = public.rbac_scope_org()
  AND rb.org_id = :orgId
LIMIT 1
