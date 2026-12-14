SELECT *
FROM public.tmp_users
WHERE email = :email
  AND org_id = :orgId
