WITH input AS (
  SELECT :userId::uuid AS user_id,
         :orgId::uuid AS org_id,
         :groupIds::uuid[] AS group_ids
)
INSERT INTO public.group_members (group_id, user_id, added_by)
SELECT g.id, input.user_id, input.user_id
FROM input
INNER JOIN public.groups g
  ON g.id = ANY(input.group_ids)
  AND g.org_id = input.org_id
ON CONFLICT DO NOTHING
