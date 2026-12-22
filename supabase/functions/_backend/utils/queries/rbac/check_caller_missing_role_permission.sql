WITH RECURSIVE target_roles AS (
  SELECT roles.id AS role_id, roles.scope_type
  FROM public.roles
  WHERE roles.id = :roleId::uuid

  UNION

  SELECT role_hierarchy.child_role_id, target_roles.scope_type
  FROM target_roles
  INNER JOIN public.role_hierarchy
    ON role_hierarchy.parent_role_id = target_roles.role_id
  INNER JOIN public.roles AS child_role
    ON child_role.id = role_hierarchy.child_role_id
    AND child_role.scope_type = target_roles.scope_type
)
SELECT EXISTS (
  SELECT 1
  FROM target_roles
  INNER JOIN public.role_permissions AS role_permission
    ON role_permission.role_id = target_roles.role_id
  INNER JOIN public.permissions AS permission
    ON permission.id = role_permission.permission_id
  WHERE NOT EXISTS (
      SELECT 1
      FROM public.role_permissions AS baseline_permission
      INNER JOIN public.roles AS baseline_role
        ON baseline_role.id = baseline_permission.role_id
      WHERE baseline_role.name = public.rbac_role_org_member()
        AND baseline_permission.permission_id = permission.id
    )
    AND NOT public.rbac_check_permission_direct(
      permission.key,
      :callerUserId::uuid,
      :orgId::uuid,
      :publicAppId::nullable(text),
      :channelId::nullable(int8),
      :callerApikey::nullable(text)
    )
) AS missing_permission
