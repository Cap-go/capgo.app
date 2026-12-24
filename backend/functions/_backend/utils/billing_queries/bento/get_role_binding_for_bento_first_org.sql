SELECT
  binding.id,
  binding.principal_type,
  binding.principal_id,
  binding.scope_type,
  binding.org_id,
  binding.granted_at,
  binding.is_direct,
  (binding.expires_at IS NULL OR binding.expires_at > pg_catalog.now()) AS is_active,
  users.email
FROM public.role_bindings AS binding
LEFT JOIN public.users AS users
  ON users.id = binding.principal_id
WHERE binding.id = :roleBindingId::uuid
LIMIT 1
