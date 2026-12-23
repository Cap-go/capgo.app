SELECT DISTINCT principal_id::text AS principal_id, org_id::text AS org_id
FROM public.role_bindings
WHERE principal_type = public.rbac_principal_apikey()
  AND principal_id = ANY(:rbacIds::uuid[])
  AND org_id IS NOT NULL
  AND (expires_at IS NULL OR expires_at > now())
