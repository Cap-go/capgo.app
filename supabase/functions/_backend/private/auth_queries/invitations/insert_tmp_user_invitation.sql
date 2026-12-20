INSERT INTO public.tmp_users (email, org_id, rbac_role_name, first_name, last_name, invited_by_user_id)
VALUES (:email, :orgId, :rbacRoleName, :firstName, :lastName, :invitedByUserId)
