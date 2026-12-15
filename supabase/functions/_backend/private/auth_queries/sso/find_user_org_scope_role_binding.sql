SELECT id
FROM public.role_bindings
WHERE principal_type = public.rbac_principal_user()
  AND principal_id = :userId
  AND scope_type = public.rbac_scope_org()
  AND org_id = :orgId
LIMIT 1
