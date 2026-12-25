SELECT ou.org_id
FROM public.org_users ou
WHERE ou.user_id = :userId
UNION
SELECT rb.org_id
FROM public.role_bindings rb
WHERE rb.principal_type = public.rbac_principal_user()
  AND rb.principal_id = :userId
  AND rb.org_id IS NOT NULL
