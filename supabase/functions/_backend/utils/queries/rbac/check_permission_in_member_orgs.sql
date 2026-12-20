SELECT EXISTS (
  SELECT 1
  FROM public.org_users ou
  WHERE ou.user_id = :memberUserId::uuid
    AND public.rbac_check_permission_direct(
      :permission,
      :callerUserId::uuid,
      ou.org_id,
      NULL::character varying,
      NULL::bigint,
      :apikey::nullable(text)
    )
) AS allowed
