-- Record the creating API key on orgs that existed before created_via_apikey_rbac_id, and
-- end their bootstrap binding with the key, like orgs created from 20261230080300 on. A
-- binding that already ends earlier keeps its own expiry.
--
-- An org matches only when its single bootstrap binding belongs to a key of the org creator
-- and was granted at the org's creation. The org row and the binding are written in one
-- transaction and both timestamps come from now(), the transaction start, so they are equal
-- to the microsecond: no tolerance is needed, and a later grant never matches.
--
-- guard_org_created_via_apikey_rbac_id accepts this write because migrations run as
-- postgres. Client roles stay denied.
--
-- A key that does not meet the org's expiration policy keeps its binding expiry: the policy
-- trigger would reject the change. The next accepted change of the key's expiry aligns it.
--
-- backend/tests/135_test_backfill_org_created_via_apikey.sql runs the same block.

DO $backfill$
DECLARE
  v_principals uuid[];
  v_orgs uuid[];
BEGIN
  SELECT
    pg_catalog.array_agg(DISTINCT rb.principal_id),
    pg_catalog.array_agg(DISTINCT rb.org_id)
  INTO v_principals, v_orgs
  FROM public.role_bindings AS rb
  INNER JOIN public.orgs AS o ON o.id = rb.org_id
  WHERE rb.principal_type = public.rbac_principal_apikey()
    AND rb.scope_type = public.rbac_scope_org()
    AND rb.is_direct = true
    AND rb.reason = 'Auto-granted to API key on org creation'
    AND rb.granted_at = o.created_at
    AND o.created_via_apikey_rbac_id IS NULL;

  -- Usual lock order: API-key principals, then orgs, each in UUID order.
  PERFORM public.lock_rbac_apikey_principals(v_principals);
  PERFORM public.lock_rbac_orgs(ids.org_id)
  FROM (
    SELECT locked.org_id
    FROM pg_catalog.unnest(v_orgs) AS locked (org_id)
    ORDER BY locked.org_id
  ) AS ids;

  -- Read again under the locks.
  WITH bootstrap AS (
    SELECT
      rb.id AS binding_id,
      rb.org_id,
      rb.principal_id,
      rb.granted_at,
      pg_catalog.count(*) OVER (PARTITION BY rb.org_id) AS org_bootstrap_count
    FROM public.role_bindings AS rb
    INNER JOIN public.roles AS r ON r.id = rb.role_id
    WHERE rb.org_id = ANY(v_orgs)
      AND rb.principal_type = public.rbac_principal_apikey()
      AND rb.scope_type = public.rbac_scope_org()
      AND rb.is_direct = true
      AND rb.reason = 'Auto-granted to API key on org creation'
      AND r.scope_type = public.rbac_scope_org()
      AND r.name = public.rbac_role_org_super_admin()
  ),
  stamped AS (
    UPDATE public.orgs AS o
    SET created_via_apikey_rbac_id = b.principal_id
    FROM bootstrap AS b
    INNER JOIN public.apikeys AS ak ON ak.rbac_id = b.principal_id
    WHERE o.id = b.org_id
      AND b.org_bootstrap_count = 1
      AND b.principal_id = ANY(v_principals)
      AND ak.user_id = o.created_by
      AND b.granted_at = o.created_at
      AND o.created_via_apikey_rbac_id IS NULL
    RETURNING
      b.binding_id,
      ak.expires_at AS key_expires_at,
      o.require_apikey_expiration,
      o.max_apikey_expiration_days
  )
  UPDATE public.role_bindings AS rb
  SET expires_at = LEAST(rb.expires_at, s.key_expires_at)
  FROM stamped AS s
  WHERE rb.id = s.binding_id
    -- LEAST ignores NULL (no end): an expiry already set never moves later or goes away.
    AND rb.expires_at IS DISTINCT FROM LEAST(rb.expires_at, s.key_expires_at)
    -- role_bindings_enforce_apikey_expiration_policy rejects these keys.
    AND NOT (s.require_apikey_expiration AND s.key_expires_at IS NULL)
    AND NOT COALESCE(
      s.key_expires_at > pg_catalog.clock_timestamp() + pg_catalog.make_interval(days => s.max_apikey_expiration_days),
      false
    );
END;
$backfill$;
