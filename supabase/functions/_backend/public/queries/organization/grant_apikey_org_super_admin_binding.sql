INSERT INTO public.role_bindings (
  principal_type,
  principal_id,
  role_id,
  scope_type,
  org_id,
  granted_by,
  granted_at,
  expires_at,
  reason,
  is_direct
)
VALUES (
  public.rbac_principal_apikey(),
  :apikeyRbacId::uuid,
  :roleId::uuid,
  public.rbac_scope_org(),
  :orgId::uuid,
  :grantedBy::uuid,
  pg_catalog.now(),
  :expiresAt::nullable(timestamptz),
  'Auto-granted to API key on org creation',
  true
)
ON CONFLICT DO NOTHING
