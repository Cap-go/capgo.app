SELECT id, is_invite, rbac_role_name
FROM public.org_users
WHERE user_id = :userId
  AND org_id = :orgId
FOR UPDATE
