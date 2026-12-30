-- Replace per-org/per-app RBAC permission loops in the remaining RLS helpers
-- with single set-based recursive role_hierarchy + role_permissions CTEs, and
-- split hot row triggers so unchanged updates skip trigger execution entirely.

-- =============================================================================
-- 1. public.role_bindings_readable_ids() — set-based RBAC evaluation
-- =============================================================================

CREATE OR REPLACE FUNCTION public.role_bindings_readable_ids() RETURNS uuid[]
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_user_id uuid;
  v_admin_orgs uuid[] := '{}'::uuid[];
  v_admin_manager_orgs uuid[] := '{}'::uuid[];
  v_non_admin_manager_app_ids uuid[] := '{}'::uuid[];
  v_non_admin_manager_app_keys character varying[] := '{}'::character varying[];
  v_member_app_ids uuid[] := '{}'::uuid[];
  v_result uuid[] := '{}'::uuid[];
BEGIN
  SELECT auth.uid() INTO v_user_id;

  IF v_user_id IS NULL THEN
    RETURN v_result;
  END IF;

  WITH RECURSIVE actor_bindings AS (
    SELECT
      rb.role_id,
      rb.scope_type,
      rb.org_id,
      rb.app_id,
      (bound_role.id IS NOT NULL) AS role_scope_valid
    FROM public.role_bindings AS rb
    LEFT JOIN public.roles AS bound_role
      ON bound_role.id = rb.role_id
      AND bound_role.scope_type = rb.scope_type
    WHERE rb.principal_type = public.rbac_principal_user()
      AND rb.principal_id = v_user_id
      AND rb.scope_type IN (public.rbac_scope_org(), public.rbac_scope_app())
      AND rb.org_id IS NOT NULL
      AND (rb.expires_at IS NULL OR rb.expires_at > pg_catalog.now())

    UNION

    SELECT
      rb.role_id,
      rb.scope_type,
      rb.org_id,
      rb.app_id,
      (bound_role.id IS NOT NULL) AS role_scope_valid
    FROM public.group_members AS gm
    INNER JOIN public.groups AS g
      ON g.id = gm.group_id
    INNER JOIN public.role_bindings AS rb
      ON rb.principal_type = public.rbac_principal_group()
      AND rb.principal_id = gm.group_id
      AND rb.org_id = g.org_id
    LEFT JOIN public.roles AS bound_role
      ON bound_role.id = rb.role_id
      AND bound_role.scope_type = rb.scope_type
    WHERE gm.user_id = v_user_id
      AND rb.scope_type IN (public.rbac_scope_org(), public.rbac_scope_app())
      AND rb.org_id IS NOT NULL
      AND (rb.expires_at IS NULL OR rb.expires_at > pg_catalog.now())
  ),
  distinct_valid_roles AS (
    SELECT DISTINCT
      ab.role_id,
      ab.scope_type
    FROM actor_bindings AS ab
    WHERE ab.role_scope_valid
  ),
  role_closure AS (
    SELECT
      dvr.role_id,
      dvr.role_id AS effective_role_id,
      dvr.scope_type
    FROM distinct_valid_roles AS dvr

    UNION

    SELECT
      rc.role_id,
      rh.child_role_id AS effective_role_id,
      rc.scope_type
    FROM role_closure AS rc
    INNER JOIN public.role_hierarchy AS rh
      ON rh.parent_role_id = rc.effective_role_id
    INNER JOIN public.roles AS child_role
      ON child_role.id = rh.child_role_id
      AND child_role.scope_type = rc.scope_type
  ),
  role_granted_perms AS (
    SELECT DISTINCT
      rc.role_id,
      rc.scope_type,
      p.key AS perm_key
    FROM role_closure AS rc
    INNER JOIN public.role_permissions AS rp
      ON rp.role_id = rc.effective_role_id
    INNER JOIN public.permissions AS p
      ON p.id = rp.permission_id
    WHERE p.key IN (
      public.rbac_perm_org_update_user_roles(),
      public.rbac_perm_app_update_user_roles()
    )
  ),
  candidate_perm_orgs AS (
    SELECT DISTINCT ab.org_id
    FROM actor_bindings AS ab
    INNER JOIN role_granted_perms AS rgp
      ON rgp.role_id = ab.role_id
      AND rgp.scope_type = ab.scope_type
    WHERE ab.role_scope_valid
  ),
  org_gate_rows AS (
    SELECT
      cpo.org_id,
      COALESCE(o.enforcing_2fa, false) AS enforcing_2fa,
      o.password_policy_config
    FROM candidate_perm_orgs AS cpo
    LEFT JOIN public.orgs AS o
      ON o.id = cpo.org_id
  ),
  actor_mfa AS (
    SELECT
      CASE
        WHEN EXISTS (
          SELECT 1
          FROM org_gate_rows AS ogr
          WHERE ogr.enforcing_2fa
        ) THEN COALESCE(public.has_2fa_enabled(v_user_id), false)
        ELSE true
      END AS passes_2fa
  ),
  eligible_orgs AS (
    SELECT ogr.org_id
    FROM org_gate_rows AS ogr
    CROSS JOIN actor_mfa
    WHERE (NOT ogr.enforcing_2fa OR actor_mfa.passes_2fa)
      AND (
        ogr.password_policy_config IS NULL
        OR COALESCE((ogr.password_policy_config ->> 'enabled')::boolean, false) = false
        OR EXISTS (
          SELECT 1
          FROM public.user_password_compliance AS upc
          WHERE upc.user_id = v_user_id
            AND upc.org_id = ogr.org_id
            AND upc.policy_hash = public.get_password_policy_hash(ogr.password_policy_config)
        )
      )
  ),
  admin_orgs AS (
    SELECT DISTINCT ab.org_id
    FROM actor_bindings AS ab
    INNER JOIN eligible_orgs AS eo
      ON eo.org_id = ab.org_id
    INNER JOIN role_granted_perms AS rgp
      ON rgp.role_id = ab.role_id
      AND rgp.scope_type = ab.scope_type
      AND rgp.perm_key = public.rbac_perm_org_update_user_roles()
    WHERE ab.role_scope_valid
      AND ab.scope_type = public.rbac_scope_org()
  ),
  org_app_manager_orgs AS (
    SELECT DISTINCT ab.org_id
    FROM actor_bindings AS ab
    INNER JOIN eligible_orgs AS eo
      ON eo.org_id = ab.org_id
    INNER JOIN role_granted_perms AS rgp
      ON rgp.role_id = ab.role_id
      AND rgp.scope_type = ab.scope_type
      AND rgp.perm_key = public.rbac_perm_app_update_user_roles()
    WHERE ab.role_scope_valid
      AND ab.scope_type = public.rbac_scope_org()
  ),
  admin_manager_orgs AS (
    SELECT ao.org_id
    FROM admin_orgs AS ao
    INNER JOIN org_app_manager_orgs AS oamo
      ON oamo.org_id = ao.org_id
  ),
  non_admin_manager_apps AS (
    SELECT DISTINCT
      a.id,
      a.app_id
    FROM actor_bindings AS ab
    INNER JOIN public.apps AS a
      ON a.id = ab.app_id
      AND a.owner_org = ab.org_id
    INNER JOIN eligible_orgs AS eo
      ON eo.org_id = a.owner_org
    WHERE ab.scope_type = public.rbac_scope_app()
      AND ab.app_id IS NOT NULL
      AND NOT EXISTS (
        SELECT 1
        FROM admin_manager_orgs AS amo
        WHERE amo.org_id = a.owner_org
      )
      AND (
        (
          ab.role_scope_valid
          AND EXISTS (
            SELECT 1
            FROM role_granted_perms AS rgp
            WHERE rgp.role_id = ab.role_id
              AND rgp.scope_type = ab.scope_type
              AND rgp.perm_key = public.rbac_perm_app_update_user_roles()
          )
        )
        OR EXISTS (
          SELECT 1
          FROM org_app_manager_orgs AS oamo
          WHERE oamo.org_id = a.owner_org
        )
      )
  ),
  member_apps AS (
    SELECT DISTINCT a.id
    FROM actor_bindings AS ab
    INNER JOIN public.apps AS a
      ON a.id = ab.app_id
      AND (
        a.owner_org = ab.org_id
        OR EXISTS (
          SELECT 1
          FROM admin_orgs AS ao
          WHERE ao.org_id = a.owner_org
        )
      )
    WHERE ab.scope_type = public.rbac_scope_app()
      AND ab.app_id IS NOT NULL
      AND NOT EXISTS (
        SELECT 1
        FROM admin_manager_orgs AS amo
        WHERE amo.org_id = a.owner_org
      )
      AND NOT EXISTS (
        SELECT 1
        FROM non_admin_manager_apps AS nama
        WHERE nama.id = a.id
      )
  )
  SELECT
    COALESCE((SELECT pg_catalog.array_agg(ao.org_id) FROM admin_orgs AS ao), '{}'::uuid[]),
    COALESCE((SELECT pg_catalog.array_agg(amo.org_id) FROM admin_manager_orgs AS amo), '{}'::uuid[]),
    COALESCE((SELECT pg_catalog.array_agg(nama.id) FROM non_admin_manager_apps AS nama), '{}'::uuid[]),
    COALESCE((SELECT pg_catalog.array_agg(nama.app_id) FROM non_admin_manager_apps AS nama), '{}'::character varying[]),
    COALESCE((SELECT pg_catalog.array_agg(ma.id) FROM member_apps AS ma), '{}'::uuid[])
  INTO
    v_admin_orgs,
    v_admin_manager_orgs,
    v_non_admin_manager_app_ids,
    v_non_admin_manager_app_keys,
    v_member_app_ids;

  IF pg_catalog.cardinality(v_admin_orgs) = 0
    AND pg_catalog.cardinality(v_non_admin_manager_app_ids) = 0
    AND pg_catalog.cardinality(v_member_app_ids) = 0 THEN
    RETURN v_result;
  END IF;

  -- Run only the branches that have matching scopes so empty branches do not
  -- touch role_bindings or channels at all.
  IF pg_catalog.cardinality(v_admin_orgs) > 0 THEN
    SELECT COALESCE(pg_catalog.array_agg(rb.id), '{}'::uuid[])
    INTO v_result
    FROM public.role_bindings AS rb
    WHERE rb.org_id = ANY(v_admin_orgs);

    -- Preserve visibility of stale cross-org app/channel bindings left on moved
    -- apps now owned by admin_manager_orgs without re-scanning in-org rows or
    -- expanding every channel of the org.
    IF pg_catalog.cardinality(v_admin_manager_orgs) > 0 THEN
      SELECT v_result || COALESCE(pg_catalog.array_agg(rb.id), '{}'::uuid[])
      INTO v_result
      FROM public.apps AS a
      INNER JOIN public.role_bindings AS rb
        ON rb.app_id = a.id
        AND rb.scope_type IN (public.rbac_scope_app(), public.rbac_scope_channel())
        AND rb.org_id <> ALL(v_admin_orgs)
      WHERE a.owner_org = ANY(v_admin_manager_orgs)
        AND (
          rb.scope_type = public.rbac_scope_app()
          OR EXISTS (
            SELECT 1
            FROM public.channels AS c
            WHERE c.rbac_id = rb.channel_id
              AND c.app_id = a.app_id
          )
        );
    END IF;
  END IF;

  IF pg_catalog.cardinality(v_non_admin_manager_app_ids) > 0 THEN
    SELECT v_result || COALESCE(pg_catalog.array_agg(vb.id), '{}'::uuid[])
    INTO v_result
    FROM (
      SELECT rb.id
      FROM public.role_bindings AS rb
      WHERE rb.scope_type = public.rbac_scope_app()
        AND rb.app_id = ANY(v_non_admin_manager_app_ids)

      UNION ALL

      SELECT rb.id
      FROM public.channels AS c
      INNER JOIN public.role_bindings AS rb
        ON rb.scope_type = public.rbac_scope_channel()
        AND rb.channel_id = c.rbac_id
      WHERE c.app_id = ANY(v_non_admin_manager_app_keys)
        AND c.rbac_id IS NOT NULL
    ) AS vb;
  END IF;

  IF pg_catalog.cardinality(v_member_app_ids) > 0 THEN
    SELECT v_result || COALESCE(pg_catalog.array_agg(rb.id), '{}'::uuid[])
    INTO v_result
    FROM public.role_bindings AS rb
    WHERE rb.scope_type = public.rbac_scope_app()
      AND rb.app_id = ANY(v_member_app_ids);
  END IF;

  IF pg_catalog.cardinality(v_result) <= 1 THEN
    RETURN v_result;
  END IF;

  -- Deduplicate only when multiple branches contributed IDs.
  IF (
    (CASE WHEN pg_catalog.cardinality(v_admin_orgs) > 0 THEN 1 ELSE 0 END)
    + (CASE WHEN pg_catalog.cardinality(v_non_admin_manager_app_ids) > 0 THEN 1 ELSE 0 END)
    + (CASE WHEN pg_catalog.cardinality(v_member_app_ids) > 0 THEN 1 ELSE 0 END)
  ) > 1 THEN
    SELECT COALESCE(pg_catalog.array_agg(DISTINCT id), '{}'::uuid[])
    INTO v_result
    FROM pg_catalog.unnest(v_result) AS u(id);
  END IF;

  RETURN v_result;
END;
$$;

ALTER FUNCTION public.role_bindings_readable_ids() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.role_bindings_readable_ids() FROM public;
GRANT EXECUTE ON FUNCTION public.role_bindings_readable_ids()
TO authenticated, service_role;

COMMENT ON FUNCTION public.role_bindings_readable_ids() IS
'Returns role-binding IDs visible through set-based RBAC scope checks.';

-- =============================================================================
-- 2. public.channel_forced_devices_manageable_scopes() — set-based RBAC
-- =============================================================================

CREATE OR REPLACE FUNCTION public.channel_forced_devices_manageable_scopes()
RETURNS text[]
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_user_id uuid;
  v_api_key_text text;
  v_api_key public.apikeys%ROWTYPE;
  v_principal_type text;
  v_principal_id uuid;
  v_is_apikey boolean := false;
  v_perm_key text := public.rbac_perm_channel_manage_forced_devices();
  v_allowed_orgs uuid[] := '{}'::uuid[];
  v_allowed_apps character varying[] := '{}'::character varying[];
  v_direct_scopes text[] := '{}'::text[];
  v_denied_channels bigint[] := '{}'::bigint[];
  v_scopes text[] := '{}'::text[];
BEGIN
  SELECT auth.uid() INTO v_user_id;
  v_api_key_text := NULLIF(pg_catalog.btrim(public.get_apikey_header()), '');

  IF v_user_id IS NOT NULL THEN
    v_principal_type := public.rbac_principal_user();
    v_principal_id := v_user_id;
  ELSIF v_api_key_text IS NOT NULL THEN
    SELECT *
    INTO v_api_key
    FROM public.find_apikey_by_value(v_api_key_text)
    LIMIT 1;

    IF v_api_key.id IS NULL OR public.is_apikey_expired(v_api_key.expires_at) THEN
      RETURN v_scopes;
    END IF;

    v_principal_type := public.rbac_principal_apikey();
    v_principal_id := v_api_key.rbac_id;
    v_is_apikey := true;
  ELSE
    RETURN v_scopes;
  END IF;

  IF v_principal_id IS NULL THEN
    RETURN v_scopes;
  END IF;

  WITH RECURSIVE direct_bindings AS (
    SELECT
      rb.role_id,
      rb.scope_type,
      rb.org_id,
      rb.app_id,
      rb.channel_id
    FROM public.role_bindings AS rb
    INNER JOIN public.roles AS bound_role
      ON bound_role.id = rb.role_id
      AND bound_role.scope_type = rb.scope_type
    WHERE rb.principal_type = v_principal_type
      AND rb.principal_id = v_principal_id
      AND rb.scope_type IN (
        public.rbac_scope_org(),
        public.rbac_scope_app(),
        public.rbac_scope_channel()
      )
      AND rb.org_id IS NOT NULL
      AND (rb.expires_at IS NULL OR rb.expires_at > pg_catalog.now())
      AND (
        bound_role.name <> 'channel_preview'
        OR (
          v_is_apikey
          AND rb.is_direct IS FALSE
          AND rb.parent_binding_id IS NOT NULL
          AND EXISTS (
            SELECT 1
            FROM public.role_bindings AS parent_binding
            INNER JOIN public.roles AS parent_role
              ON parent_role.id = parent_binding.role_id
              AND parent_role.scope_type = parent_binding.scope_type
            WHERE parent_binding.id = rb.parent_binding_id
              AND parent_binding.principal_type = rb.principal_type
              AND parent_binding.principal_id = rb.principal_id
              AND parent_binding.scope_type = public.rbac_scope_app()
              AND parent_binding.org_id = rb.org_id
              AND parent_binding.app_id = rb.app_id
              AND parent_role.name = 'app_preview'
              AND (parent_binding.expires_at IS NULL OR parent_binding.expires_at > pg_catalog.now())
          )
        )
      )

    UNION

    SELECT
      rb.role_id,
      rb.scope_type,
      rb.org_id,
      rb.app_id,
      rb.channel_id
    FROM public.group_members AS gm
    INNER JOIN public.groups AS g
      ON g.id = gm.group_id
    INNER JOIN public.role_bindings AS rb
      ON rb.principal_type = public.rbac_principal_group()
      AND rb.principal_id = gm.group_id
      AND rb.org_id = g.org_id
    INNER JOIN public.roles AS bound_role
      ON bound_role.id = rb.role_id
      AND bound_role.scope_type = rb.scope_type
    WHERE NOT v_is_apikey
      AND gm.user_id = v_principal_id
      AND bound_role.name <> 'channel_preview'
      AND rb.scope_type IN (
        public.rbac_scope_org(),
        public.rbac_scope_app(),
        public.rbac_scope_channel()
      )
      AND rb.org_id IS NOT NULL
      AND (rb.expires_at IS NULL OR rb.expires_at > pg_catalog.now())
  ),
  distinct_roles AS (
    SELECT DISTINCT
      db.role_id,
      db.scope_type
    FROM direct_bindings AS db
  ),
  role_closure AS (
    SELECT
      dr.role_id,
      dr.role_id AS effective_role_id,
      dr.scope_type
    FROM distinct_roles AS dr

    UNION

    SELECT
      rc.role_id,
      rh.child_role_id AS effective_role_id,
      rc.scope_type
    FROM role_closure AS rc
    INNER JOIN public.role_hierarchy AS rh
      ON rh.parent_role_id = rc.effective_role_id
    INNER JOIN public.roles AS child_role
      ON child_role.id = rh.child_role_id
      AND child_role.scope_type = rc.scope_type
  ),
  granting_roles AS (
    SELECT DISTINCT
      rc.role_id,
      rc.scope_type
    FROM role_closure AS rc
    INNER JOIN public.role_permissions AS rp
      ON rp.role_id = rc.effective_role_id
    INNER JOIN public.permissions AS p
      ON p.id = rp.permission_id
    WHERE p.key = v_perm_key
  ),
  granting_bindings AS (
    SELECT
      db.scope_type,
      db.org_id,
      db.app_id,
      db.channel_id
    FROM direct_bindings AS db
    INNER JOIN granting_roles AS gr
      ON gr.role_id = db.role_id
      AND gr.scope_type = db.scope_type
  ),
  channel_overrides AS (
    SELECT
      o.channel_id,
      o.is_allowed
    FROM public.channel_permission_overrides AS o
    WHERE o.principal_type = v_principal_type
      AND o.principal_id = v_principal_id
      AND o.permission_key = v_perm_key
  ),
  denied_channels AS (
    SELECT co.channel_id
    FROM channel_overrides AS co
    WHERE co.is_allowed = false
  ),
  allowed_override_channels AS (
    SELECT
      c.id,
      c.owner_org,
      c.app_id
    FROM channel_overrides AS co
    INNER JOIN public.channels AS c
      ON c.id = co.channel_id
    INNER JOIN public.apps AS a
      ON a.app_id = c.app_id
      AND a.owner_org = c.owner_org
    WHERE co.is_allowed = true
      AND (
        EXISTS (
          SELECT 1
          FROM public.role_bindings AS rb
          WHERE rb.principal_type = v_principal_type
            AND rb.principal_id = v_principal_id
            AND rb.org_id = c.owner_org
            AND (rb.expires_at IS NULL OR rb.expires_at > pg_catalog.now())
        )
        OR (
          NOT v_is_apikey
          AND EXISTS (
            SELECT 1
            FROM public.group_members AS gm
            INNER JOIN public.role_bindings AS rb
              ON rb.principal_type = public.rbac_principal_group()
              AND rb.principal_id = gm.group_id
            WHERE gm.user_id = v_principal_id
              AND rb.org_id = c.owner_org
              AND (rb.expires_at IS NULL OR rb.expires_at > pg_catalog.now())
          )
        )
      )
  ),
  candidate_orgs AS (
    SELECT gb.org_id
    FROM granting_bindings AS gb

    UNION

    SELECT aoc.owner_org AS org_id
    FROM allowed_override_channels AS aoc
  ),
  org_gate_rows AS (
    SELECT
      co.org_id,
      COALESCE(o.enforcing_2fa, false) AS enforcing_2fa,
      o.password_policy_config
    FROM candidate_orgs AS co
    LEFT JOIN public.orgs AS o
      ON o.id = co.org_id
  ),
  actor_mfa AS (
    SELECT
      CASE
        WHEN v_is_apikey THEN true
        WHEN EXISTS (
          SELECT 1
          FROM org_gate_rows AS ogr
          WHERE ogr.enforcing_2fa
        ) THEN COALESCE(public.has_2fa_enabled(v_user_id), false)
        ELSE true
      END AS passes_2fa
  ),
  eligible_orgs AS (
    SELECT ogr.org_id
    FROM org_gate_rows AS ogr
    CROSS JOIN actor_mfa
    WHERE v_is_apikey
      OR (
        (NOT ogr.enforcing_2fa OR actor_mfa.passes_2fa)
        AND (
          ogr.password_policy_config IS NULL
          OR COALESCE((ogr.password_policy_config ->> 'enabled')::boolean, false) = false
          OR EXISTS (
            SELECT 1
            FROM public.user_password_compliance AS upc
            WHERE upc.user_id = v_user_id
              AND upc.org_id = ogr.org_id
              AND upc.policy_hash = public.get_password_policy_hash(ogr.password_policy_config)
          )
        )
      )
  ),
  allowed_orgs AS (
    SELECT DISTINCT gb.org_id
    FROM granting_bindings AS gb
    INNER JOIN eligible_orgs AS eo
      ON eo.org_id = gb.org_id
    WHERE gb.scope_type = public.rbac_scope_org()
  ),
  allowed_apps AS (
    SELECT DISTINCT a.app_id
    FROM granting_bindings AS gb
    INNER JOIN eligible_orgs AS eo
      ON eo.org_id = gb.org_id
    INNER JOIN public.apps AS a
      ON a.id = gb.app_id
      AND a.owner_org = gb.org_id
    WHERE gb.scope_type = public.rbac_scope_app()
      AND gb.app_id IS NOT NULL
      AND NOT EXISTS (
        SELECT 1
        FROM allowed_orgs AS ao
        WHERE ao.org_id = gb.org_id
      )
  ),
  direct_channels AS (
    SELECT
      c.id,
      c.owner_org,
      c.app_id
    FROM granting_bindings AS gb
    INNER JOIN eligible_orgs AS eo
      ON eo.org_id = gb.org_id
    INNER JOIN public.apps AS a
      ON a.id = gb.app_id
      AND a.owner_org = gb.org_id
    INNER JOIN public.channels AS c
      ON c.rbac_id = gb.channel_id
      AND c.app_id = a.app_id
      AND c.owner_org = gb.org_id
    WHERE gb.scope_type = public.rbac_scope_channel()
      AND gb.app_id IS NOT NULL
      AND gb.channel_id IS NOT NULL
      AND NOT EXISTS (
        SELECT 1
        FROM denied_channels AS dc
        WHERE dc.channel_id = c.id
      )

    UNION

    SELECT
      aoc.id,
      aoc.owner_org,
      aoc.app_id
    FROM allowed_override_channels AS aoc
    INNER JOIN eligible_orgs AS eo
      ON eo.org_id = aoc.owner_org
  )
  SELECT
    COALESCE((SELECT pg_catalog.array_agg(ao.org_id) FROM allowed_orgs AS ao), '{}'::uuid[]),
    COALESCE((SELECT pg_catalog.array_agg(aa.app_id) FROM allowed_apps AS aa), '{}'::character varying[]),
    COALESCE(
      (
        SELECT pg_catalog.array_agg(DISTINCT (dc.id::text || '|' || dc.owner_org::text || '|' || dc.app_id::text))
        FROM direct_channels AS dc
      ),
      '{}'::text[]
    ),
    COALESCE((SELECT pg_catalog.array_agg(d.channel_id) FROM denied_channels AS d), '{}'::bigint[])
  INTO
    v_allowed_orgs,
    v_allowed_apps,
    v_direct_scopes,
    v_denied_channels;

  IF pg_catalog.cardinality(v_allowed_orgs) = 0
    AND pg_catalog.cardinality(v_allowed_apps) = 0
    AND pg_catalog.cardinality(v_direct_scopes) = 0 THEN
    RETURN v_scopes;
  END IF;

  IF pg_catalog.cardinality(v_allowed_orgs) > 0 THEN
    SELECT COALESCE(
      pg_catalog.array_agg(c.id::text || '|' || c.owner_org::text || '|' || c.app_id::text),
      '{}'::text[]
    )
    INTO v_scopes
    FROM public.channels AS c
    WHERE c.owner_org = ANY(v_allowed_orgs)
      AND NOT (c.id = ANY(v_denied_channels));
  END IF;

  IF pg_catalog.cardinality(v_allowed_apps) > 0 THEN
    SELECT v_scopes || COALESCE(
      pg_catalog.array_agg(c.id::text || '|' || c.owner_org::text || '|' || c.app_id::text),
      '{}'::text[]
    )
    INTO v_scopes
    FROM public.channels AS c
    WHERE c.app_id = ANY(v_allowed_apps)
      AND NOT (c.id = ANY(v_denied_channels));
  END IF;

  IF pg_catalog.cardinality(v_direct_scopes) > 0 THEN
    v_scopes := v_scopes || v_direct_scopes;
  END IF;

  IF pg_catalog.cardinality(v_scopes) <= 1 THEN
    RETURN v_scopes;
  END IF;

  IF (
    (CASE WHEN pg_catalog.cardinality(v_allowed_orgs) > 0 THEN 1 ELSE 0 END)
    + (CASE WHEN pg_catalog.cardinality(v_allowed_apps) > 0 THEN 1 ELSE 0 END)
    + (CASE WHEN pg_catalog.cardinality(v_direct_scopes) > 0 THEN 1 ELSE 0 END)
  ) > 1 THEN
    SELECT COALESCE(pg_catalog.array_agg(DISTINCT scope_val), '{}'::text[])
    INTO v_scopes
    FROM pg_catalog.unnest(v_scopes) AS u(scope_val);
  END IF;

  RETURN v_scopes;
END;
$$;

ALTER FUNCTION public.channel_forced_devices_manageable_scopes()
OWNER TO postgres;
REVOKE ALL ON FUNCTION public.channel_forced_devices_manageable_scopes()
FROM public;
GRANT EXECUTE ON FUNCTION public.channel_forced_devices_manageable_scopes()
TO anon, authenticated, service_role;

COMMENT ON FUNCTION public.channel_forced_devices_manageable_scopes() IS
'Set-based candidate evaluator for channel_devices write RLS.';

-- =============================================================================
-- 3. Split force_valid_owner_org_* and aggregate_build_log_to_daily_trigger
--    so unchanged updates never invoke the trigger functions.
-- =============================================================================

DO $$
DECLARE
  v_prev_lock_timeout text := pg_catalog.current_setting('lock_timeout');
BEGIN
  SET LOCAL lock_timeout = '5s';

  CREATE OR REPLACE TRIGGER force_valid_owner_org_app_versions
    BEFORE INSERT ON public.app_versions
    FOR EACH ROW
    EXECUTE FUNCTION public.auto_owner_org_by_app_id();

  CREATE OR REPLACE TRIGGER force_valid_owner_org_app_versions_on_update
    BEFORE UPDATE ON public.app_versions
    FOR EACH ROW
    WHEN (
      OLD.app_id IS DISTINCT FROM NEW.app_id
      OR OLD.owner_org IS DISTINCT FROM NEW.owner_org
      OR NEW.owner_org IS NULL
    )
    EXECUTE FUNCTION public.auto_owner_org_by_app_id();

  CREATE OR REPLACE TRIGGER force_valid_owner_org_app_versions_meta
    BEFORE INSERT ON public.app_versions_meta
    FOR EACH ROW
    EXECUTE FUNCTION public.auto_owner_org_by_app_id();

  CREATE OR REPLACE TRIGGER force_valid_owner_org_app_versions_meta_on_update
    BEFORE UPDATE ON public.app_versions_meta
    FOR EACH ROW
    WHEN (
      OLD.app_id IS DISTINCT FROM NEW.app_id
      OR OLD.owner_org IS DISTINCT FROM NEW.owner_org
      OR NEW.owner_org IS NULL
    )
    EXECUTE FUNCTION public.auto_owner_org_by_app_id();

  CREATE OR REPLACE TRIGGER force_valid_owner_org_channel_devices
    BEFORE INSERT ON public.channel_devices
    FOR EACH ROW
    EXECUTE FUNCTION public.auto_owner_org_by_app_id();

  CREATE OR REPLACE TRIGGER force_valid_owner_org_channel_devices_on_update
    BEFORE UPDATE ON public.channel_devices
    FOR EACH ROW
    WHEN (
      OLD.app_id IS DISTINCT FROM NEW.app_id
      OR OLD.owner_org IS DISTINCT FROM NEW.owner_org
      OR NEW.owner_org IS NULL
    )
    EXECUTE FUNCTION public.auto_owner_org_by_app_id();

  CREATE OR REPLACE TRIGGER force_valid_owner_org_channels
    BEFORE INSERT ON public.channels
    FOR EACH ROW
    EXECUTE FUNCTION public.auto_owner_org_by_app_id();

  CREATE OR REPLACE TRIGGER force_valid_owner_org_channels_on_update
    BEFORE UPDATE ON public.channels
    FOR EACH ROW
    WHEN (
      OLD.app_id IS DISTINCT FROM NEW.app_id
      OR OLD.owner_org IS DISTINCT FROM NEW.owner_org
      OR NEW.owner_org IS NULL
    )
    EXECUTE FUNCTION public.auto_owner_org_by_app_id();

  CREATE OR REPLACE TRIGGER aggregate_build_log_to_daily_trigger
    AFTER INSERT OR DELETE ON public.build_logs
    FOR EACH ROW
    EXECUTE FUNCTION public.aggregate_build_log_to_daily();

  CREATE OR REPLACE TRIGGER aggregate_build_log_to_daily_on_update_trigger
    AFTER UPDATE ON public.build_logs
    FOR EACH ROW
    WHEN (
      OLD.app_id IS DISTINCT FROM NEW.app_id
      OR OLD.billable_seconds IS DISTINCT FROM NEW.billable_seconds
      OR (OLD.created_at AT TIME ZONE 'UTC')::date IS DISTINCT FROM (NEW.created_at AT TIME ZONE 'UTC')::date
    )
    EXECUTE FUNCTION public.aggregate_build_log_to_daily();

  PERFORM pg_catalog.set_config('lock_timeout', v_prev_lock_timeout, true);
EXCEPTION
  WHEN OTHERS THEN
    PERFORM pg_catalog.set_config('lock_timeout', v_prev_lock_timeout, true);
    RAISE;
END;
$$;
