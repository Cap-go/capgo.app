WITH input AS (
  SELECT :rbacId::uuid AS rbac_id, :appId::varchar AS app_id, :orgId::uuid AS org_id
)
SELECT
  (SELECT bool_or(rb.expires_at IS NULL)
    FROM public.role_bindings AS rb
    INNER JOIN public.apps AS a ON a.id = rb.app_id
    WHERE rb.principal_type = public.rbac_principal_apikey()
      AND rb.principal_id = input.rbac_id
      AND rb.scope_type = public.rbac_scope_app()
      AND a.app_id = input.app_id) AS app_forever,
  (SELECT floor(extract(epoch FROM max(rb.expires_at)) * 1000)::bigint
    FROM public.role_bindings AS rb
    INNER JOIN public.apps AS a ON a.id = rb.app_id
    WHERE rb.principal_type = public.rbac_principal_apikey()
      AND rb.principal_id = input.rbac_id
      AND rb.scope_type = public.rbac_scope_app()
      AND a.app_id = input.app_id) AS app_until_ms,
  (SELECT bool_or(rb.expires_at IS NULL)
    FROM public.role_bindings AS rb
    WHERE rb.principal_type = public.rbac_principal_apikey()
      AND rb.principal_id = input.rbac_id
      AND rb.scope_type = public.rbac_scope_org()
      AND rb.org_id = input.org_id) AS org_forever,
  (SELECT floor(extract(epoch FROM max(rb.expires_at)) * 1000)::bigint
    FROM public.role_bindings AS rb
    WHERE rb.principal_type = public.rbac_principal_apikey()
      AND rb.principal_id = input.rbac_id
      AND rb.scope_type = public.rbac_scope_org()
      AND rb.org_id = input.org_id) AS org_until_ms
FROM input
