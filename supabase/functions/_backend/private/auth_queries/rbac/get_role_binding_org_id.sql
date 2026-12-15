SELECT role_bindings.org_id AS "orgId"
FROM public.role_bindings
WHERE role_bindings.id = :bindingId
LIMIT 1
