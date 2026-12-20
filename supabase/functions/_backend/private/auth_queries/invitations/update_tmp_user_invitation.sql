UPDATE public.tmp_users
SET cancelled_at = NULL,
    first_name = :firstName,
    last_name = :lastName,
    rbac_role_name = :rbacRoleName,
    invited_by_user_id = :invitedByUserId,
    invite_magic_string = :inviteMagicString
WHERE email = :email
  AND org_id = :orgId
RETURNING 1 AS ok
