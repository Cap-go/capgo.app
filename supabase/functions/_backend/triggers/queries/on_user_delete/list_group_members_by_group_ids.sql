SELECT group_id, user_id
FROM public.group_members
WHERE group_id = ANY(:groupIds::uuid[])
