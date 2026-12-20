DELETE FROM public.org_users
WHERE user_id = :userId
  AND org_id = :orgId
