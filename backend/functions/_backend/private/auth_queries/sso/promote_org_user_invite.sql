UPDATE public.org_users
SET is_invite = false,
    rbac_role_name = coalesce(:roleName::nullable(text), rbac_role_name, :fallbackRole::text)
WHERE id = :membershipId
