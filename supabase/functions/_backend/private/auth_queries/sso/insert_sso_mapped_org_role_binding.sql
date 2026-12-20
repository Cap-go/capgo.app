WITH input AS (
  SELECT :userId::uuid AS user_id,
         :orgId::uuid AS org_id,
         :roleName::text AS role_name
)
INSERT INTO public.role_bindings (principal_type, principal_id, role_id, scope_type, org_id, granted_by, reason, is_direct)
SELECT public.rbac_principal_user(), input.user_id, r.id, public.rbac_scope_org(), input.org_id, input.user_id, 'SSO role mapping', true
FROM input
INNER JOIN public.roles r
  ON r.name = input.role_name
  AND r.scope_type = public.rbac_scope_org()
