DELETE FROM public.group_members gm
USING auth_cf.users u, public.groups g
WHERE u.id = gm.user_id
  AND g.id = gm.group_id
  AND g.org_id = :orgId
  AND gm.group_id = ANY(:groupIds::uuid[])
  AND gm.added_by = gm.user_id
  AND lower(split_part(u.email, '@', 2)) = lower(:domain)
