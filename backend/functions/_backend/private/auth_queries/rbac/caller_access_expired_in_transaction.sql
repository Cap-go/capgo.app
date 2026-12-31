-- True when access of the caller in these orgs, or the calling API key itself, expired after the
-- transaction started. Checks that compare with now() still count that access.
-- principalId is the calling key's rbac_id for an API key, the user id otherwise.
SELECT (
  EXISTS (
    SELECT 1
    FROM public.role_bindings AS rb
    WHERE rb.org_id = ANY(:orgIds::uuid[])
      AND rb.expires_at > pg_catalog.now()
      AND rb.expires_at <= pg_catalog.clock_timestamp()
      AND (
        (rb.principal_type = public.rbac_principal_user() AND rb.principal_id = :userId::uuid)
        OR (rb.principal_type = public.rbac_principal_apikey() AND rb.principal_id = :principalId::uuid)
        OR (
          rb.principal_type = public.rbac_principal_group()
          AND rb.principal_id IN (
            SELECT gm.group_id FROM public.group_members AS gm WHERE gm.user_id = :userId::uuid
          )
        )
      )
  )
  OR EXISTS (
    SELECT 1
    FROM public.apikeys
    WHERE apikeys.rbac_id = :principalId::uuid
      AND apikeys.expires_at >= pg_catalog.now()
      AND apikeys.expires_at <= pg_catalog.clock_timestamp()
  )
) AS expired
