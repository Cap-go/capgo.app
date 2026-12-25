DELETE FROM public.role_bindings rb
USING public.roles r
WHERE r.id = rb.role_id
  AND rb.principal_type = public.rbac_principal_user()
  AND rb.principal_id = :userId
  AND rb.scope_type = public.rbac_scope_app()
  AND rb.org_id = :orgId::uuid
  AND rb.app_id = ANY(:managedAppIds::uuid[])
  AND r.name IS DISTINCT FROM (:appRoles::jsonb ->> rb.app_id::text)
