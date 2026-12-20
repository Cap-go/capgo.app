SELECT org_users.id
FROM public.org_users
WHERE org_users.user_id = :userId
  AND org_users.org_id = :orgId
  AND org_users.is_invite = true
LIMIT 1
