WITH input AS (
  SELECT :lifetimeSeconds::integer AS lifetime_seconds
)
UPDATE public.apikeys a
SET expires_at = now() + make_interval(secs => LEAST(input.lifetime_seconds, COALESCE((
  SELECT min(o.max_apikey_expiration_days) * 86400
  FROM public.role_bindings rb
  JOIN public.orgs o ON o.id = rb.org_id
  WHERE rb.principal_type = public.rbac_principal_apikey()
    AND rb.principal_id = a.rbac_id
), input.lifetime_seconds)))
FROM input
WHERE a.id = :apikeyId
  AND a.expires_at IS NOT NULL
  AND a.expires_at + make_interval(secs => :graceSeconds) > now()
RETURNING a.expires_at
