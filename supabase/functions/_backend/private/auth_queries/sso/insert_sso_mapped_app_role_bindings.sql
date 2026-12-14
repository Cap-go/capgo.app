WITH input AS (
  SELECT :userId::uuid AS user_id,
         :orgId::uuid AS org_id,
         :appRoles::jsonb AS app_roles
)
INSERT INTO public.role_bindings (principal_type, principal_id, role_id, scope_type, org_id, app_id, granted_by, reason, is_direct)
SELECT public.rbac_principal_user(), input.user_id, r.id, public.rbac_scope_app(), input.org_id, a.id, input.user_id, 'SSO role mapping', true
FROM input
CROSS JOIN LATERAL jsonb_each_text(input.app_roles) mapped
JOIN public.apps a ON a.id = mapped.key::uuid AND a.owner_org = input.org_id
JOIN public.roles r ON r.name = mapped.value AND r.scope_type = public.rbac_scope_app()
ON CONFLICT DO NOTHING
