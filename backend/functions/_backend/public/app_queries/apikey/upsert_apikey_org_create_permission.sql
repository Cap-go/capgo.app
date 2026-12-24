INSERT INTO public.apikey_global_permissions (
  apikey_rbac_id,
  permission_key,
  granted_by,
  reason
)
VALUES (
  :apikeyRbacId::uuid,
  public.rbac_perm_org_create(),
  :grantedBy::uuid,
  'Granted from API key management'
)
ON CONFLICT (apikey_rbac_id, permission_key) DO UPDATE
SET
  granted_by = EXCLUDED.granted_by,
  reason = EXCLUDED.reason
