SELECT EXISTS (
  SELECT 1
  FROM public.role_bindings
  WHERE principal_type = public.rbac_principal_apikey()
    AND principal_id = :rbacId::uuid
    AND scope_type <> public.rbac_scope_org()
    AND (expires_at IS NULL OR expires_at > now())
) AS has_app_scope
