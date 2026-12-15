WITH target_org AS (
  SELECT id, created_by
  FROM public.orgs
  WHERE id = :orgId
),
current_admins AS (
  SELECT
    role_bindings.principal_id AS user_id,
    auth_cf.users.email,
    role_bindings.granted_at
  FROM target_org
  JOIN public.role_bindings
    ON role_bindings.org_id = target_org.id
    AND role_bindings.principal_type = public.rbac_principal_user()
    AND role_bindings.scope_type = public.rbac_scope_org()
    AND (role_bindings.expires_at IS NULL OR role_bindings.expires_at > now())
  JOIN public.roles
    ON roles.id = role_bindings.role_id
    AND roles.name = public.rbac_role_org_super_admin()
    AND roles.scope_type = public.rbac_scope_org()
  JOIN auth_cf.users
    ON auth_cf.users.id = role_bindings.principal_id
    AND auth_cf.users.email IS NOT NULL
)
SELECT current_admins.user_id, current_admins.email
FROM target_org
JOIN current_admins ON true
ORDER BY
  (current_admins.user_id = target_org.created_by) DESC,
  current_admins.granted_at ASC,
  current_admins.user_id ASC
LIMIT 1
