SELECT groups.org_id AS "orgId"
FROM public.groups
WHERE groups.id = :groupId
LIMIT 1
