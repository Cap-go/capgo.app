SELECT DISTINCT rb.org_id
FROM public.apikeys ak
INNER JOIN public.role_bindings rb
  ON rb.principal_id = ak.rbac_id
 AND rb.principal_type = public.rbac_principal_apikey()
WHERE ak.user_id = :userId
  AND rb.org_id IS NOT NULL
