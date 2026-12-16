SELECT rb.org_id, rb.expires_at
FROM public.role_bindings rb
JOIN public.roles r ON r.id = rb.role_id
WHERE rb.principal_type = 'user' AND rb.principal_id = :userId AND rb.scope_type = 'org' AND r.name = ANY(:roleNames::text[])
