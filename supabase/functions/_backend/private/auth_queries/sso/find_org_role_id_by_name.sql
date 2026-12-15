SELECT id
FROM public.roles
WHERE name = :roleName
  AND scope_type = public.rbac_scope_org()
LIMIT 1
