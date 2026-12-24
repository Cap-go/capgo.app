INSERT INTO public.org_users (user_id, org_id, rbac_role_name, is_invite)
VALUES (:userId, :orgId, :rbacRoleName, false)
ON CONFLICT DO NOTHING
RETURNING 1 AS ok
