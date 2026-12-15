SELECT users.email,
       org_users.org_id AS "orgId"
FROM public.users
INNER JOIN public.org_users ON org_users.user_id = users.id
WHERE users.id = :userId AND org_users.is_invite = false
ORDER BY org_users.rbac_role_name IN ('org_super_admin', 'org_admin') DESC, org_users.id ASC
LIMIT 1
