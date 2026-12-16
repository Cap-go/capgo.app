DELETE FROM public.group_members
WHERE user_id = :userId
  AND group_id = ANY(:groupIds::uuid[])
