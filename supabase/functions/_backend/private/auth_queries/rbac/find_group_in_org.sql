SELECT id, org_id, name, description, is_system, created_by, created_at
FROM public.groups
WHERE groups.id = :groupId
  AND groups.org_id = :orgId
LIMIT 1
