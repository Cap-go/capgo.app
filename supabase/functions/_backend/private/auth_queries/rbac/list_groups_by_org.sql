SELECT groups.id,
       groups.name,
       groups.description,
       groups.is_system,
       groups.created_at
FROM public.groups
WHERE groups.org_id = :orgId
ORDER BY groups.name
