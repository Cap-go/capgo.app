SELECT roles.priority_rank
FROM public.roles
WHERE roles.id = :roleId
LIMIT 1
