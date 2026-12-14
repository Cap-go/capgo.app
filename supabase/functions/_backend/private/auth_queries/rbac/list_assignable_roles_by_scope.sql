SELECT roles.id,
       roles.name,
       roles.scope_type,
       roles.description,
       roles.priority_rank,
       roles.is_assignable
FROM public.roles
WHERE roles.scope_type = :scopeType
  AND roles.is_assignable = true
ORDER BY roles.priority_rank
