SELECT id, is_invite, rbac_role_name
FROM public.org_users
WHERE org_id = :orgId
  AND user_id = :userId
LIMIT 1
