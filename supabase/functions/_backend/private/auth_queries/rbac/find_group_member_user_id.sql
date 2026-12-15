SELECT group_members.user_id AS "userId"
FROM public.group_members
WHERE group_members.group_id = :groupId
  AND group_members.user_id = :userId
LIMIT 1
