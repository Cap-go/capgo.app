SELECT DISTINCT rb.org_id::text AS id
FROM public.role_bindings AS rb
JOIN public.roles AS r ON r.id = rb.role_id
WHERE rb.principal_type = public.rbac_principal_apikey()
  AND rb.principal_id = :apikeyRbacId::uuid
  AND rb.scope_type = public.rbac_scope_org()
  AND rb.org_id IS NOT NULL
  AND rb.is_direct = true
  AND rb.reason = 'Auto-granted to API key on org creation'
  AND r.name = public.rbac_role_org_super_admin()