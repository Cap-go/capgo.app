DELETE FROM public.role_bindings rb
USING auth_cf.users u
WHERE u.id = rb.principal_id
  AND rb.principal_type = public.rbac_principal_user()
  AND rb.scope_type = public.rbac_scope_app()
  AND rb.org_id = :orgId
  AND rb.app_id = ANY(:appIds::uuid[])
  AND rb.reason = 'SSO role mapping'
  AND lower(split_part(u.email, '@', 2)) = lower(:domain)
