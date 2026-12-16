SELECT EXISTS (
  SELECT 1
  FROM public.role_permissions AS role_permission
  INNER JOIN public.permissions AS permission
    ON permission.id = role_permission.permission_id
  WHERE role_permission.role_id = :roleId::uuid
    AND (
      permission.key LIKE 'app.%'
      OR permission.key LIKE 'channel.%'
      OR permission.key LIKE 'bundle.%'
      OR (
        permission.key LIKE 'org.%'
        AND NOT EXISTS (
          SELECT 1
          FROM public.role_permissions AS baseline_permission
          INNER JOIN public.roles AS baseline_role
            ON baseline_role.id = baseline_permission.role_id
          WHERE baseline_role.name = public.rbac_role_org_member()
            AND baseline_permission.permission_id = permission.id
        )
      )
    )
    AND NOT public.rbac_check_permission_direct(
      permission.key,
      :callerUserId::uuid,
      :orgId::uuid,
      :publicAppId::nullable(text),
      :channelId::nullable(int8),
      NULL
    )
) AS missing_permission
