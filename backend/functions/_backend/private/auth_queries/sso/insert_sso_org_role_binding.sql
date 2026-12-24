WITH input AS (
  SELECT :userId::uuid AS user_id,
         :orgId::uuid AS org_id,
         :roleId::uuid AS role_id
)
INSERT INTO public.role_bindings (
  principal_type,
  principal_id,
  role_id,
  scope_type,
  org_id,
  granted_by,
  reason,
  is_direct
)
SELECT
  public.rbac_principal_user(),
  input.user_id,
  input.role_id,
  public.rbac_scope_org(),
  input.org_id,
  input.user_id,
  'SSO org membership provisioning',
  true
FROM input
ON CONFLICT DO NOTHING
