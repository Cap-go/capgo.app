DELETE FROM public.role_bindings
WHERE principal_type = public.rbac_principal_user()
  AND principal_id = :userId
  AND org_id = :orgId
