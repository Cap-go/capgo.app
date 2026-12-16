UPDATE public.org_users
SET is_invite = false,
    rbac_role_name = :rbacRoleName
WHERE id = :membershipId
