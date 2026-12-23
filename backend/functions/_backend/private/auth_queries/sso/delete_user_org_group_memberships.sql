DELETE FROM public.group_members gm
USING public.groups g
WHERE g.id = gm.group_id
  AND g.org_id = :orgId
  AND gm.user_id = :userId
