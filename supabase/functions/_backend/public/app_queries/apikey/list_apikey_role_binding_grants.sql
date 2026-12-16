SELECT DISTINCT r.name AS role_name, rb.org_id::text AS org_id, COALESCE(rb.app_id::text, '') AS app_id, COALESCE(rb.channel_id::text, '') AS channel_id
FROM public.role_bindings rb
JOIN public.roles r ON r.id = rb.role_id
WHERE rb.principal_type = public.rbac_principal_apikey()
  AND rb.principal_id = :apikeyRbacId::uuid
  AND rb.org_id IS NOT NULL
  AND (rb.expires_at IS NULL OR rb.expires_at > now())
