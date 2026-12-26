-- True when deleting the account would lose something that provisioning cannot
-- give back. grantedRoles maps each organization this login provisions to the
-- role it grants there.
WITH input AS (
  SELECT :userId::uuid AS user_id,
         :grantedRoles::jsonb AS granted_roles
)
SELECT (
  EXISTS (SELECT 1 FROM public.orgs o WHERE o.created_by = input.user_id)
  OR EXISTS (SELECT 1 FROM public.apps a WHERE a.user_id = input.user_id)
  OR EXISTS (SELECT 1 FROM public.deploy_history dh WHERE dh.created_by = input.user_id)
  -- Every new user gets the default keys (create_default_api_keys.sql). Unchanged
  -- ones do not count.
  OR EXISTS (
    SELECT 1
    FROM public.apikeys ak
    WHERE ak.user_id = input.user_id
      AND (
        ak.name NOT IN ('default org admin', 'default app uploader', 'default app reader')
        OR ak.updated_at IS DISTINCT FROM ak.created_at
      )
  )
  OR EXISTS (SELECT 1 FROM auth_cf.mfa_factors mf WHERE mf.user_id = input.user_id AND mf.status::text = 'verified')
  OR EXISTS (
    SELECT 1
    FROM public.org_users ou
    WHERE ou.user_id = input.user_id
      AND ou.rbac_role_name IS DISTINCT FROM input.granted_roles ->> ou.org_id::text
  )
  OR EXISTS (
    SELECT 1
    FROM public.role_bindings rb
    INNER JOIN public.roles r
      ON r.id = rb.role_id
    WHERE rb.principal_type = public.rbac_principal_user()
      AND rb.principal_id = input.user_id
      AND CASE WHEN rb.scope_type = public.rbac_scope_org()
        THEN r.name IS DISTINCT FROM input.granted_roles ->> rb.org_id::text
        ELSE rb.reason IS DISTINCT FROM 'SSO role mapping'
      END
  )
  -- The role mapping adds a user to its groups on the user's own behalf.
  OR EXISTS (
    SELECT 1
    FROM public.group_members gm
    WHERE gm.user_id = input.user_id
      AND gm.added_by IS DISTINCT FROM input.user_id
  )
  OR EXISTS (
    SELECT 1
    FROM public.channel_permission_overrides cpo
    WHERE cpo.principal_type = public.rbac_principal_user()
      AND cpo.principal_id = input.user_id
  )
)::boolean AS in_use
FROM input
