DELETE FROM public.group_members
WHERE group_members.group_id = :groupId
  AND group_members.user_id = :userId
