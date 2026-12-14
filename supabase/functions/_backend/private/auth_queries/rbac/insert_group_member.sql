INSERT INTO public.group_members (group_id, user_id, added_by)
VALUES (:groupId, :userId, :addedBy)
ON CONFLICT DO NOTHING
RETURNING group_id, user_id, added_by, added_at
