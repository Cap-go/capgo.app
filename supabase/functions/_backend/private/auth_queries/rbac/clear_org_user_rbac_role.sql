UPDATE public.org_users
SET rbac_role_name = NULL,
    is_invite = false,
    updated_at = now()
WHERE org_users.user_id = :userId
  AND org_users.org_id = :orgId
  AND org_users.app_id IS NULL
  AND org_users.channel_id IS NULL
  AND org_users.is_invite = false
