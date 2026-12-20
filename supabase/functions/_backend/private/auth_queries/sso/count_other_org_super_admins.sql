SELECT count(*)::int AS count
FROM public.role_bindings rb
JOIN public.roles r ON r.id = rb.role_id
WHERE rb.scope_type = public.rbac_scope_org()
  AND rb.org_id = :orgId
  AND rb.principal_type = public.rbac_principal_user()
  AND rb.principal_id <> :userId
  AND r.name = public.rbac_role_org_super_admin()
  AND (rb.expires_at IS NULL OR rb.expires_at > now())
