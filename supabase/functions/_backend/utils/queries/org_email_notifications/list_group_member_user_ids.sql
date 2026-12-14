SELECT group_members.user_id
FROM public.group_members
WHERE group_members.group_id = ANY(:groupIds::uuid[])
