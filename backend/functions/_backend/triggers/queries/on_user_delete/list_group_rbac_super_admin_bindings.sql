SELECT rb.org_id, rb.principal_id, rb.expires_at
FROM public.role_bindings rb
JOIN public.roles r ON r.id = rb.role_id
WHERE rb.principal_type = 'group' AND rb.scope_type = 'org' AND rb.principal_id = ANY(:groupIds::uuid[]) AND r.name = ANY(:roleNames::text[])
