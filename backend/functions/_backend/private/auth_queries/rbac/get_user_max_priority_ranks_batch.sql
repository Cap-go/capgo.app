WITH input AS (
  SELECT
    :principalId::uuid AS principal_id,
    org_id
  FROM unnest(:orgIds::uuid[]) AS u(org_id)
),
active_caller_bindings AS (
  SELECT input.org_id, role_bindings.role_id, role_bindings.scope_type
  FROM input
  INNER JOIN public.role_bindings role_bindings
    ON role_bindings.principal_type = public.rbac_principal_user()
    AND role_bindings.principal_id = input.principal_id
    AND role_bindings.org_id = input.org_id
    AND (role_bindings.expires_at IS NULL OR role_bindings.expires_at > now())

  UNION ALL

  SELECT input.org_id, role_bindings.role_id, role_bindings.scope_type
  FROM input
  INNER JOIN public.group_members group_members
    ON group_members.user_id = input.principal_id
  INNER JOIN public.groups groups
    ON groups.id = group_members.group_id
    AND groups.org_id = input.org_id
  INNER JOIN public.role_bindings role_bindings
    ON role_bindings.principal_type = public.rbac_principal_group()
    AND role_bindings.principal_id = group_members.group_id
    AND role_bindings.org_id = groups.org_id
  WHERE role_bindings.expires_at IS NULL OR role_bindings.expires_at > now()
)
SELECT
  active_caller_bindings.org_id,
  MAX(roles.priority_rank) AS max_rank
FROM active_caller_bindings
INNER JOIN public.roles roles
  ON roles.id = active_caller_bindings.role_id
  AND roles.scope_type = active_caller_bindings.scope_type
GROUP BY active_caller_bindings.org_id
