DELETE FROM public.role_bindings
WHERE role_bindings.principal_type = public.rbac_principal_apikey()
  AND role_bindings.principal_id = :apikeyRbacId::uuid
