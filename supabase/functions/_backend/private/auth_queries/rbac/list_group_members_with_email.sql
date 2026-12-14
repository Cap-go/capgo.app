SELECT group_members.user_id,
       users.email,
       group_members.added_at
FROM public.group_members
INNER JOIN public.users ON group_members.user_id = users.id
WHERE group_members.group_id = :groupId
ORDER BY users.email
