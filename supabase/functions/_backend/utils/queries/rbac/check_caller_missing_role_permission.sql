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
