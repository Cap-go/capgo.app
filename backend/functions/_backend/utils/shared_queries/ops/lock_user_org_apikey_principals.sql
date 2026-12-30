SELECT public.lock_rbac_apikey_principals(ARRAY(
  SELECT rb.principal_id
  FROM public.role_bindings rb
  JOIN public.apikeys a ON a.rbac_id = rb.principal_id
  WHERE rb.principal_type = public.rbac_principal_apikey()
    AND rb.org_id = ANY(:orgIds::uuid[])
    AND a.user_id = :userId::uuid
))
