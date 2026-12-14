SELECT id, name, scope_type, description, priority_rank::float8 AS priority_rank, is_assignable, created_at, created_by
FROM public.roles
WHERE roles.name = :roleName AND roles.scope_type = 'org'
LIMIT 1
