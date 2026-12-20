WITH input AS (
  SELECT
    :callerPrincipalId::uuid AS caller_principal_id,
    :orgId::uuid AS org_id,
    :targetUserId::uuid AS target_user_id,
    :authType::text AS auth_type
),
active_caller_bindings AS (
  SELECT role_bindings.role_id, role_bindings.scope_type
  FROM public.role_bindings role_bindings, input
  WHERE role_bindings.principal_id = input.caller_principal_id
    AND role_bindings.org_id = input.org_id
    AND (role_bindings.expires_at IS NULL OR role_bindings.expires_at > now())
    AND (
      (input.auth_type = 'apikey' AND role_bindings.principal_type = public.rbac_principal_apikey())
      OR (input.auth_type = 'jwt' AND role_bindings.principal_type = public.rbac_principal_user())
    )

  UNION ALL

  SELECT role_bindings.role_id, role_bindings.scope_type
  FROM public.group_members group_members
  CROSS JOIN input
  INNER JOIN public.groups groups
    ON groups.id = group_members.group_id
    AND groups.org_id = input.org_id
  INNER JOIN public.role_bindings role_bindings
    ON role_bindings.principal_type = public.rbac_principal_group()
    AND role_bindings.principal_id = group_members.group_id
    AND role_bindings.org_id = groups.org_id
  WHERE input.auth_type = 'jwt'
    AND group_members.user_id = input.caller_principal_id
    AND (role_bindings.expires_at IS NULL OR role_bindings.expires_at > now())
),
active_target_bindings AS (
  SELECT role_bindings.role_id, role_bindings.scope_type
  FROM public.role_bindings role_bindings, input
  WHERE role_bindings.principal_type = public.rbac_principal_user()
    AND role_bindings.principal_id = input.target_user_id
    AND role_bindings.org_id = input.org_id
    AND (role_bindings.expires_at IS NULL OR role_bindings.expires_at > now())

  UNION ALL

  SELECT role_bindings.role_id, role_bindings.scope_type
  FROM public.group_members group_members
  CROSS JOIN input
  INNER JOIN public.groups groups
    ON groups.id = group_members.group_id
    AND groups.org_id = input.org_id
  INNER JOIN public.role_bindings role_bindings
    ON role_bindings.principal_type = public.rbac_principal_group()
    AND role_bindings.principal_id = group_members.group_id
    AND role_bindings.org_id = groups.org_id
  WHERE group_members.user_id = input.target_user_id
    AND (role_bindings.expires_at IS NULL OR role_bindings.expires_at > now())
)
SELECT
  COALESCE((
    SELECT MAX(roles.priority_rank)
    FROM active_caller_bindings
    INNER JOIN public.roles roles
      ON roles.id = active_caller_bindings.role_id
      AND roles.scope_type = active_caller_bindings.scope_type
  ), 0) AS caller_max_rank,
  COALESCE((
    SELECT MAX(roles.priority_rank)
    FROM active_target_bindings
    INNER JOIN public.roles roles
      ON roles.id = active_target_bindings.role_id
      AND roles.scope_type = active_target_bindings.scope_type
  ), 0) AS target_max_rank
