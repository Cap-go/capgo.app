WITH input AS (
  SELECT :userId::uuid AS user_id
)
SELECT
  EXISTS (
    SELECT 1
    FROM public.users AS users
    CROSS JOIN input
    WHERE users.id = input.user_id
      AND NOT EXISTS (
        SELECT 1
        FROM public.to_delete_accounts AS deleted
        WHERE deleted.account_id = users.id
      )
  ) AS user_is_recovery_eligible,
  EXISTS (
    SELECT 1
    FROM public.role_bindings
    CROSS JOIN input
    WHERE principal_type = 'user'
      AND principal_id = input.user_id
      AND scope_type = 'org'
      AND org_id IS NOT NULL
      AND is_direct IS TRUE
      AND (expires_at IS NULL OR expires_at > pg_catalog.now())
  ) AS has_active_direct_org_access
