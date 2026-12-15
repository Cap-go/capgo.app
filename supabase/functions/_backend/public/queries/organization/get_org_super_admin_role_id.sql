SELECT id
FROM public.roles
WHERE name = public.rbac_role_org_super_admin()
  AND scope_type = public.rbac_scope_org()
LIMIT 1
