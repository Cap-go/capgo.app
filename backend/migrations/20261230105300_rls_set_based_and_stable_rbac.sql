-- Round 4 10WH: eliminate per-row rbac_check_permission_direct() loops in core
-- RLS set-returning helpers and mark remaining strictly read-only RBAC/auth
-- helpers STABLE so PostgreSQL can evaluate them as InitPlans / index quals.

-- =============================================================================
-- 1. Mark strictly read-only RBAC/auth helpers STABLE
-- =============================================================================
-- Every function below was audited against pg_proc on a freshly migrated DB
-- and performs zero writes, zero pg_log calls, zero advisory locks, and zero
-- session-variable mutations.
-- Intentionally kept VOLATILE:
--   - public.reject_access_due_to_2fa(uuid, uuid)              (calls pg_log)
--   - public.reject_access_due_to_password_policy(uuid, uuid)  (calls pg_log)
--   - public.groups_is_insert_returning_row(uuid, uuid)       (trigger GUC)
--   - rbac_internal.*write/delete/principal_allowed*          (lock_rbac_orgs)

ALTER FUNCTION public.get_apikey_header() STABLE;
ALTER FUNCTION public.has_2fa_enabled() STABLE;
ALTER FUNCTION public.has_2fa_enabled(uuid) STABLE;
ALTER FUNCTION public.is_apikey_expired(timestamp with time zone) STABLE;
ALTER FUNCTION public.user_meets_password_policy(uuid, uuid) STABLE;

ALTER FUNCTION public.rbac_has_permission(
    text, uuid, text, uuid, character varying, bigint
) STABLE;
ALTER FUNCTION public.rbac_resolve_permission_scope(
    uuid, character varying, bigint
) STABLE;
ALTER FUNCTION public.rbac_should_use_apikey_principal(uuid, text) STABLE;
ALTER FUNCTION public.rbac_caller_can_check_user_permission(
    uuid, uuid, boolean
) STABLE;
ALTER FUNCTION public.rbac_check_permission_direct_no_password_policy(
    text, uuid, uuid, character varying, bigint, text
) STABLE;
ALTER FUNCTION public.rbac_check_permission_no_password_policy(
    text, uuid, character varying, bigint
) STABLE;
ALTER FUNCTION public.rbac_check_permissions(jsonb) STABLE;

ALTER FUNCTION public.readable_group_ids() STABLE;
ALTER FUNCTION public.request_actor_user_id() STABLE;
ALTER FUNCTION public.request_actor_email_adress() STABLE;
ALTER FUNCTION public.request_has_org_read_access(uuid) STABLE;
ALTER FUNCTION public.request_has_app_read_access(
    uuid, character varying
) STABLE;
ALTER FUNCTION public.request_has_org_or_app_read_access(
    uuid, character varying
) STABLE;

ALTER FUNCTION public.is_platform_admin() STABLE;
ALTER FUNCTION public.is_platform_admin(uuid) STABLE;
ALTER FUNCTION public.is_member_of_org(uuid, uuid) STABLE;
ALTER FUNCTION public.is_account_disabled(uuid) STABLE;
ALTER FUNCTION public.is_not_deleted(character varying) STABLE;
ALTER FUNCTION public.user_has_app_update_user_roles(uuid, uuid) STABLE;

ALTER FUNCTION public.cli_check_permission(
    text, text, uuid, text, bigint
) STABLE;
ALTER FUNCTION public.get_user_id(text) STABLE;
ALTER FUNCTION public.get_user_id(text, text) STABLE;
ALTER FUNCTION public.get_org_perm_for_apikey(text, text) STABLE;
ALTER FUNCTION public.get_org_perm_for_apikey_v2(text, text) STABLE;
ALTER FUNCTION public.get_user_main_org_id(uuid) STABLE;
ALTER FUNCTION public.get_user_main_org_id_by_app_id(text) STABLE;
ALTER FUNCTION public.get_user_org_ids() STABLE;
ALTER FUNCTION public.get_app_access_rbac(uuid) STABLE;
ALTER FUNCTION public.get_org_user_access_rbac(uuid, uuid) STABLE;
ALTER FUNCTION public.reject_access_due_to_2fa_for_app(
    character varying
) STABLE;
ALTER FUNCTION public.reject_access_due_to_2fa_for_org(uuid) STABLE;

-- ============================================================================
-- 2. Set-based public.rbac_org_ids_for_permission(text)
-- ============================================================================

CREATE OR REPLACE FUNCTION public.rbac_org_ids_for_permission(
    p_permission_key text
)
RETURNS uuid[]
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_auth_user_id uuid;
  v_api_key_text text;
  v_api_key public.apikeys%ROWTYPE;
  v_principal_type text;
  v_principal_id uuid;
  v_has_2fa boolean := false;
  v_allowed uuid[] := '{}'::uuid[];
BEGIN
  IF p_permission_key IS NULL OR p_permission_key = '' THEN
    RETURN v_allowed;
  END IF;

  SELECT auth.uid() INTO v_auth_user_id;
  v_api_key_text := NULLIF(pg_catalog.btrim(public.get_apikey_header()), '');

  IF v_auth_user_id IS NOT NULL THEN
    v_principal_type := public.rbac_principal_user();
    v_principal_id := v_auth_user_id;
    v_has_2fa := public.has_2fa_enabled(v_auth_user_id);
  ELSIF v_api_key_text IS NOT NULL THEN
    SELECT *
    INTO v_api_key
    FROM public.find_apikey_by_value(v_api_key_text)
    LIMIT 1;

    IF v_api_key.id IS NULL
      OR v_api_key.rbac_id IS NULL
      OR public.is_apikey_expired(v_api_key.expires_at)
    THEN
      RETURN v_allowed;
    END IF;

    v_principal_type := public.rbac_principal_apikey();
    v_principal_id := v_api_key.rbac_id;
  ELSE
    RETURN v_allowed;
  END IF;

  WITH RECURSIVE granting_roles AS (
    SELECT r.id AS role_id, r.name AS role_name
    FROM public.permissions AS p
    INNER JOIN public.role_permissions AS rp
      ON rp.permission_id = p.id
    INNER JOIN public.roles AS r
      ON r.id = rp.role_id
      AND r.scope_type = public.rbac_scope_org()
    WHERE p.key = p_permission_key

    UNION

    SELECT parent_role.id AS role_id, parent_role.name AS role_name
    FROM granting_roles AS gr
    INNER JOIN public.role_hierarchy AS rh
      ON rh.child_role_id = gr.role_id
    INNER JOIN public.roles AS parent_role
      ON parent_role.id = rh.parent_role_id
      AND parent_role.scope_type = public.rbac_scope_org()
  ),
  matching_orgs AS (
    SELECT rb.org_id
    FROM public.role_bindings AS rb
    INNER JOIN granting_roles AS gr
      ON gr.role_id = rb.role_id
    WHERE rb.principal_type = v_principal_type
      AND rb.principal_id = v_principal_id
      AND rb.scope_type = public.rbac_scope_org()
      AND rb.org_id IS NOT NULL
      AND gr.role_name <> 'channel_preview'
      AND (rb.expires_at IS NULL OR rb.expires_at > pg_catalog.now())

    UNION

    SELECT rb.org_id
    FROM public.group_members AS gm
    INNER JOIN public.groups AS g
      ON g.id = gm.group_id
    INNER JOIN public.role_bindings AS rb
      ON rb.principal_type = public.rbac_principal_group()
      AND rb.principal_id = gm.group_id
      AND rb.scope_type = public.rbac_scope_org()
      AND rb.org_id = g.org_id
    INNER JOIN granting_roles AS gr
      ON gr.role_id = rb.role_id
    WHERE v_principal_type = public.rbac_principal_user()
      AND gm.user_id = v_principal_id
      AND rb.org_id IS NOT NULL
      AND gr.role_name <> 'channel_preview'
      AND (rb.expires_at IS NULL OR rb.expires_at > pg_catalog.now())
  )
  SELECT COALESCE(pg_catalog.array_agg(DISTINCT mo.org_id), '{}'::uuid[])
  INTO v_allowed
  FROM matching_orgs AS mo
  LEFT JOIN public.orgs AS o
    ON o.id = mo.org_id
  WHERE v_principal_type = public.rbac_principal_apikey()
    OR (
      (o.enforcing_2fa IS NOT TRUE OR v_has_2fa)
      AND (
        o.password_policy_config IS NULL
        OR COALESCE((o.password_policy_config ->> 'enabled')::boolean, false) IS FALSE
        OR public.user_meets_password_policy(v_auth_user_id, mo.org_id) IS DISTINCT FROM false
      )
    );

  RETURN v_allowed;
END;
$$;

-- =============================================================================
-- 3. Set-based public.rbac_direct_channel_ids_for_permission(text)
-- =============================================================================

CREATE OR REPLACE FUNCTION public.rbac_direct_channel_ids_for_permission(
    p_permission_key text
)
RETURNS bigint[]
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
  v_has_2fa boolean := false;
  v_allowed bigint[] := '{}'::bigint[];
BEGIN
  IF p_permission_key IS NULL OR p_permission_key = '' THEN
    RETURN v_allowed;
  END IF;

  SELECT auth.uid() INTO v_user_id;
  v_api_key_text := NULLIF(pg_catalog.btrim(public.get_apikey_header()), '');

  IF v_user_id IS NOT NULL THEN
    v_principal_type := public.rbac_principal_user();
    v_principal_id := v_user_id;
    v_has_2fa := public.has_2fa_enabled(v_user_id);
  ELSIF v_api_key_text IS NOT NULL THEN
    SELECT *
    INTO v_api_key
    FROM public.find_apikey_by_value(v_api_key_text)
    LIMIT 1;

    IF v_api_key.id IS NULL
      OR v_api_key.rbac_id IS NULL
      OR public.is_apikey_expired(v_api_key.expires_at)
    THEN
      RETURN v_allowed;
    END IF;

    v_user_id := v_api_key.user_id;
    v_principal_type := public.rbac_principal_apikey();
    v_principal_id := v_api_key.rbac_id;
  ELSE
    RETURN v_allowed;
  END IF;

  WITH RECURSIVE granting_roles AS (
    SELECT r.id AS role_id, r.name AS role_name, r.scope_type
    FROM public.permissions AS p
    INNER JOIN public.role_permissions AS rp
      ON rp.permission_id = p.id
    INNER JOIN public.roles AS r
      ON r.id = rp.role_id
      AND r.scope_type IN (
        public.rbac_scope_org(),
        public.rbac_scope_app(),
        public.rbac_scope_channel()
      )
    WHERE p.key = p_permission_key

    UNION

    SELECT parent_role.id AS role_id, parent_role.name AS role_name, gr.scope_type
    FROM granting_roles AS gr
    INNER JOIN public.role_hierarchy AS rh
      ON rh.child_role_id = gr.role_id
    INNER JOIN public.roles AS parent_role
      ON parent_role.id = rh.parent_role_id
      AND parent_role.scope_type = gr.scope_type
  ),
  direct_channel_bindings AS (
    SELECT rb.channel_id AS channel_rbac_id
    FROM public.role_bindings AS rb
    WHERE rb.principal_type = v_principal_type
      AND rb.principal_id = v_principal_id
      AND rb.scope_type = public.rbac_scope_channel()
      AND rb.channel_id IS NOT NULL
      AND (rb.expires_at IS NULL OR rb.expires_at > pg_catalog.now())

    UNION

    SELECT rb.channel_id AS channel_rbac_id
    FROM public.group_members AS gm
    INNER JOIN public.groups AS g
      ON g.id = gm.group_id
    INNER JOIN public.role_bindings AS rb
      ON rb.principal_type = public.rbac_principal_group()
      AND rb.principal_id = gm.group_id
      AND rb.scope_type = public.rbac_scope_channel()
      AND rb.org_id = g.org_id
    WHERE v_principal_type = public.rbac_principal_user()
      AND gm.user_id = v_principal_id
      AND rb.channel_id IS NOT NULL
      AND (rb.expires_at IS NULL OR rb.expires_at > pg_catalog.now())
  ),
  candidate_channels AS (
    SELECT ch.id, ch.rbac_id, ch.owner_org, ch.app_id
    FROM direct_channel_bindings AS dcb
    INNER JOIN public.channels AS ch
      ON ch.rbac_id = dcb.channel_rbac_id

    UNION

    SELECT ch.id, ch.rbac_id, ch.owner_org, ch.app_id
    FROM public.channel_permission_overrides AS ov
    INNER JOIN public.channels AS ch
      ON ch.id = ov.channel_id
    WHERE ov.principal_type = v_principal_type
      AND ov.principal_id = v_principal_id
      AND ov.permission_key = p_permission_key
      AND ov.is_allowed
  ),
  scoped_candidates AS MATERIALIZED (
    -- Matches rbac_resolve_permission_scope(ch.owner_org, ch.app_id, ch.id).
    SELECT
      cc.id,
      cc.rbac_id,
      cc.owner_org,
      a.id AS app_uuid
    FROM candidate_channels AS cc
    INNER JOIN public.apps AS a
      ON a.app_id = cc.app_id
      AND a.owner_org = cc.owner_org
    WHERE cc.owner_org IS NOT NULL
  ),
  candidate_orgs AS (
    SELECT DISTINCT sc.owner_org AS org_id
    FROM scoped_candidates AS sc
  ),
  policy_passed_orgs AS MATERIALIZED (
    SELECT co.org_id
    FROM candidate_orgs AS co
    LEFT JOIN public.orgs AS o
      ON o.id = co.org_id
    WHERE v_principal_type = public.rbac_principal_apikey()
      OR (
        (o.enforcing_2fa IS NOT TRUE OR v_has_2fa)
        AND (
          o.password_policy_config IS NULL
          OR COALESCE((o.password_policy_config ->> 'enabled')::boolean, false) IS FALSE
          OR public.user_meets_password_policy(v_user_id, co.org_id) IS DISTINCT FROM false
        )
      )
  ),
  org_bound_orgs AS MATERIALIZED (
    SELECT rb.org_id
    FROM public.role_bindings AS rb
    INNER JOIN policy_passed_orgs AS ppo
      ON ppo.org_id = rb.org_id
    WHERE rb.principal_type = v_principal_type
      AND rb.principal_id = v_principal_id
      AND (rb.expires_at IS NULL OR rb.expires_at > pg_catalog.now())

    UNION

    SELECT rb.org_id
    FROM public.group_members AS gm
    INNER JOIN public.role_bindings AS rb
      ON rb.principal_type = public.rbac_principal_group()
      AND rb.principal_id = gm.group_id
    INNER JOIN policy_passed_orgs AS ppo
      ON ppo.org_id = rb.org_id
    WHERE v_principal_type = public.rbac_principal_user()
      AND gm.user_id = v_principal_id
      AND (rb.expires_at IS NULL OR rb.expires_at > pg_catalog.now())
  ),
  granting_bindings AS MATERIALIZED (
    SELECT
      rb.scope_type,
      rb.org_id,
      rb.app_id,
      rb.channel_id
    FROM public.role_bindings AS rb
    INNER JOIN policy_passed_orgs AS ppo
      ON ppo.org_id = rb.org_id
    INNER JOIN granting_roles AS gr
      ON gr.role_id = rb.role_id
      AND gr.scope_type = rb.scope_type
    WHERE rb.principal_type = v_principal_type
      AND rb.principal_id = v_principal_id
      AND (rb.expires_at IS NULL OR rb.expires_at > pg_catalog.now())
      AND (
        gr.role_name <> 'channel_preview'
        OR (
          rb.principal_type = public.rbac_principal_apikey()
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
      rb.scope_type,
      rb.org_id,
      rb.app_id,
      rb.channel_id
    FROM public.group_members AS gm
    INNER JOIN public.groups AS g
      ON g.id = gm.group_id
    INNER JOIN policy_passed_orgs AS ppo
      ON ppo.org_id = g.org_id
    INNER JOIN public.role_bindings AS rb
      ON rb.principal_type = public.rbac_principal_group()
      AND rb.principal_id = gm.group_id
      AND rb.org_id = g.org_id
    INNER JOIN granting_roles AS gr
      ON gr.role_id = rb.role_id
      AND gr.scope_type = rb.scope_type
    WHERE v_principal_type = public.rbac_principal_user()
      AND gm.user_id = v_principal_id
      AND gr.role_name <> 'channel_preview'
      AND (rb.expires_at IS NULL OR rb.expires_at > pg_catalog.now())
  )
  SELECT COALESCE(pg_catalog.array_agg(DISTINCT sc.id), '{}'::bigint[])
  INTO v_allowed
  FROM scoped_candidates AS sc
  INNER JOIN policy_passed_orgs AS ppo
    ON ppo.org_id = sc.owner_org
  LEFT JOIN org_bound_orgs AS obo
    ON obo.org_id = sc.owner_org
  LEFT JOIN public.channel_permission_overrides AS ov
    ON obo.org_id IS NOT NULL
    AND ov.principal_type = v_principal_type
    AND ov.principal_id = v_principal_id
    AND ov.channel_id = sc.id
    AND ov.permission_key = p_permission_key
  WHERE COALESCE(
    ov.is_allowed,
    EXISTS (
      SELECT 1
      FROM granting_bindings AS gb
      WHERE gb.org_id = sc.owner_org
        AND (
          gb.scope_type = public.rbac_scope_org()
          OR (gb.scope_type = public.rbac_scope_app() AND gb.app_id = sc.app_uuid)
          OR (
            gb.scope_type = public.rbac_scope_channel()
            AND gb.app_id = sc.app_uuid
            AND gb.channel_id = sc.rbac_id
          )
        )
    )
  );

  RETURN v_allowed;
END;
$$;

-- =============================================================================
-- 4. Set-based public.channel_permission_override_readable_channel_ids()
-- =============================================================================

CREATE OR REPLACE FUNCTION
public.channel_permission_override_readable_channel_ids()
RETURNS bigint[]
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_user_id uuid;
  v_has_2fa boolean := false;
  v_allowed bigint[] := '{}'::bigint[];
BEGIN
  SELECT auth.uid() INTO v_user_id;

  IF v_user_id IS NULL THEN
    RETURN v_allowed;
  END IF;

  v_has_2fa := public.has_2fa_enabled(v_user_id);

  WITH RECURSIVE granting_roles AS (
    SELECT r.id AS role_id, r.name AS role_name, r.scope_type
    FROM public.permissions AS p
    INNER JOIN public.role_permissions AS rp
      ON rp.permission_id = p.id
    INNER JOIN public.roles AS r
      ON r.id = rp.role_id
      AND r.scope_type IN (public.rbac_scope_org(), public.rbac_scope_app())
    WHERE p.key = public.rbac_perm_app_update_user_roles()

    UNION

    SELECT parent_role.id AS role_id, parent_role.name AS role_name, gr.scope_type
    FROM granting_roles AS gr
    INNER JOIN public.role_hierarchy AS rh
      ON rh.child_role_id = gr.role_id
    INNER JOIN public.roles AS parent_role
      ON parent_role.id = rh.parent_role_id
      AND parent_role.scope_type = gr.scope_type
  ),
  granting_bindings AS (
    SELECT rb.scope_type, rb.org_id, rb.app_id
    FROM public.role_bindings AS rb
    INNER JOIN granting_roles AS gr
      ON gr.role_id = rb.role_id
      AND gr.scope_type = rb.scope_type
    WHERE rb.principal_type = public.rbac_principal_user()
      AND rb.principal_id = v_user_id
      AND rb.org_id IS NOT NULL
      AND gr.role_name <> 'channel_preview'
      AND (rb.expires_at IS NULL OR rb.expires_at > pg_catalog.now())

    UNION

    SELECT rb.scope_type, rb.org_id, rb.app_id
    FROM public.group_members AS gm
    INNER JOIN public.groups AS g
      ON g.id = gm.group_id
    INNER JOIN public.role_bindings AS rb
      ON rb.principal_type = public.rbac_principal_group()
      AND rb.principal_id = gm.group_id
      AND rb.org_id = g.org_id
    INNER JOIN granting_roles AS gr
      ON gr.role_id = rb.role_id
      AND gr.scope_type = rb.scope_type
    WHERE gm.user_id = v_user_id
      AND rb.org_id IS NOT NULL
      AND gr.role_name <> 'channel_preview'
      AND (rb.expires_at IS NULL OR rb.expires_at > pg_catalog.now())
  ),
  candidate_orgs AS (
    SELECT DISTINCT gb.org_id
    FROM granting_bindings AS gb
  ),
  policy_passed_orgs AS (
    SELECT co.org_id
    FROM candidate_orgs AS co
    LEFT JOIN public.orgs AS o
      ON o.id = co.org_id
    WHERE (o.enforcing_2fa IS NOT TRUE OR v_has_2fa)
      AND (
        o.password_policy_config IS NULL
        OR COALESCE((o.password_policy_config ->> 'enabled')::boolean, false) IS FALSE
        OR public.user_meets_password_policy(v_user_id, co.org_id) IS DISTINCT FROM false
      )
  ),
  manager_apps AS (
    SELECT a.app_id
    FROM granting_bindings AS gb
    INNER JOIN policy_passed_orgs AS ppo
      ON ppo.org_id = gb.org_id
    INNER JOIN public.apps AS a
      ON a.owner_org = gb.org_id
    WHERE gb.scope_type = public.rbac_scope_org()

    UNION

    SELECT a.app_id
    FROM granting_bindings AS gb
    INNER JOIN policy_passed_orgs AS ppo
      ON ppo.org_id = gb.org_id
    INNER JOIN public.apps AS a
      ON a.id = gb.app_id
      AND a.owner_org = gb.org_id
    WHERE gb.scope_type = public.rbac_scope_app()
      AND gb.app_id IS NOT NULL
  )
  SELECT COALESCE(pg_catalog.array_agg(DISTINCT ch.id), '{}'::bigint[])
  INTO v_allowed
  FROM public.channels AS ch
  WHERE ch.app_id IN (SELECT ma.app_id FROM manager_apps AS ma);

  RETURN v_allowed;
END;
$$;

-- =============================================================================
-- 5. Set-based rbac_internal.deploy_history_allowed_org_ids()
-- =============================================================================

CREATE OR REPLACE FUNCTION rbac_internal.deploy_history_allowed_org_ids()
RETURNS uuid[]
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_user_id uuid;
  v_member_orgs uuid[];
  v_has_2fa boolean := false;
  v_allowed uuid[] := '{}'::uuid[];
BEGIN
  SELECT auth.uid() INTO v_user_id;

  IF v_user_id IS NULL THEN
    RETURN v_allowed;
  END IF;

  v_member_orgs := COALESCE(public.current_user_member_org_ids(), '{}'::uuid[]);

  IF pg_catalog.cardinality(v_member_orgs) = 0 THEN
    RETURN v_allowed;
  END IF;

  v_has_2fa := public.has_2fa_enabled(v_user_id);

  WITH RECURSIVE granting_roles AS (
    SELECT r.id AS role_id, r.name AS role_name
    FROM public.permissions AS p
    INNER JOIN public.role_permissions AS rp
      ON rp.permission_id = p.id
    INNER JOIN public.roles AS r
      ON r.id = rp.role_id
      AND r.scope_type = public.rbac_scope_org()
    WHERE p.key = public.rbac_perm_channel_read_history()

    UNION

    SELECT parent_role.id AS role_id, parent_role.name AS role_name
    FROM granting_roles AS gr
    INNER JOIN public.role_hierarchy AS rh
      ON rh.child_role_id = gr.role_id
    INNER JOIN public.roles AS parent_role
      ON parent_role.id = rh.parent_role_id
      AND parent_role.scope_type = public.rbac_scope_org()
  ),
  matching_orgs AS (
    SELECT rb.org_id
    FROM public.role_bindings AS rb
    INNER JOIN granting_roles AS gr
      ON gr.role_id = rb.role_id
    WHERE rb.principal_type = public.rbac_principal_user()
      AND rb.principal_id = v_user_id
      AND rb.scope_type = public.rbac_scope_org()
      AND rb.org_id = ANY(v_member_orgs)
      AND gr.role_name <> 'channel_preview'
      AND (rb.expires_at IS NULL OR rb.expires_at > pg_catalog.now())

    UNION

    SELECT rb.org_id
    FROM public.group_members AS gm
    INNER JOIN public.groups AS g
      ON g.id = gm.group_id
    INNER JOIN public.role_bindings AS rb
      ON rb.principal_type = public.rbac_principal_group()
      AND rb.principal_id = gm.group_id
      AND rb.scope_type = public.rbac_scope_org()
      AND rb.org_id = g.org_id
    INNER JOIN granting_roles AS gr
      ON gr.role_id = rb.role_id
    WHERE gm.user_id = v_user_id
      AND rb.org_id = ANY(v_member_orgs)
      AND gr.role_name <> 'channel_preview'
      AND (rb.expires_at IS NULL OR rb.expires_at > pg_catalog.now())
  )
  SELECT COALESCE(pg_catalog.array_agg(DISTINCT mo.org_id), '{}'::uuid[])
  INTO v_allowed
  FROM matching_orgs AS mo
  LEFT JOIN public.orgs AS o
    ON o.id = mo.org_id
  WHERE (o.enforcing_2fa IS NOT TRUE OR v_has_2fa)
    AND (
      o.password_policy_config IS NULL
      OR COALESCE((o.password_policy_config ->> 'enabled')::boolean, false) IS FALSE
      OR public.user_meets_password_policy(v_user_id, mo.org_id) IS DISTINCT FROM false
    );

  RETURN v_allowed;
END;
$$;

-- =============================================================================
-- 6. Set-based rbac_internal.deploy_history_allowed_app_ids()
-- =============================================================================

CREATE OR REPLACE FUNCTION rbac_internal.deploy_history_allowed_app_ids()
RETURNS character varying[]
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_user_id uuid;
  v_member_orgs uuid[];
  v_has_2fa boolean := false;
  v_allowed character varying[] := '{}'::character varying[];
BEGIN
  SELECT auth.uid() INTO v_user_id;

  IF v_user_id IS NULL THEN
    RETURN v_allowed;
  END IF;

  v_member_orgs := COALESCE(public.current_user_member_org_ids(), '{}'::uuid[]);

  IF pg_catalog.cardinality(v_member_orgs) = 0 THEN
    RETURN v_allowed;
  END IF;

  v_has_2fa := public.has_2fa_enabled(v_user_id);

  WITH RECURSIVE granting_roles AS (
    SELECT r.id AS role_id, r.name AS role_name, r.scope_type
    FROM public.permissions AS p
    INNER JOIN public.role_permissions AS rp
      ON rp.permission_id = p.id
    INNER JOIN public.roles AS r
      ON r.id = rp.role_id
      AND r.scope_type IN (public.rbac_scope_org(), public.rbac_scope_app())
    WHERE p.key = public.rbac_perm_channel_read_history()

    UNION

    SELECT parent_role.id AS role_id, parent_role.name AS role_name, gr.scope_type
    FROM granting_roles AS gr
    INNER JOIN public.role_hierarchy AS rh
      ON rh.child_role_id = gr.role_id
    INNER JOIN public.roles AS parent_role
      ON parent_role.id = rh.parent_role_id
      AND parent_role.scope_type = gr.scope_type
  ),
  bound_apps AS (
    SELECT rb.app_id
    FROM public.role_bindings AS rb
    WHERE rb.principal_type = public.rbac_principal_user()
      AND rb.principal_id = v_user_id
      AND rb.scope_type = public.rbac_scope_app()
      AND rb.app_id IS NOT NULL

    UNION

    SELECT rb.app_id
    FROM public.group_members AS gm
    INNER JOIN public.role_bindings AS rb
      ON rb.principal_type = public.rbac_principal_group()
      AND rb.principal_id = gm.group_id
      AND rb.scope_type = public.rbac_scope_app()
    WHERE gm.user_id = v_user_id
      AND rb.app_id IS NOT NULL
  ),
  candidate_apps AS MATERIALIZED (
    SELECT a.id, a.app_id, a.owner_org
    FROM bound_apps AS bapp
    INNER JOIN public.apps AS a
      ON a.id = bapp.app_id
    WHERE a.owner_org = ANY(v_member_orgs)
  ),
  candidate_orgs AS (
    SELECT DISTINCT ca.owner_org AS org_id
    FROM candidate_apps AS ca
  ),
  policy_passed_orgs AS MATERIALIZED (
    SELECT co.org_id
    FROM candidate_orgs AS co
    LEFT JOIN public.orgs AS o
      ON o.id = co.org_id
    WHERE (o.enforcing_2fa IS NOT TRUE OR v_has_2fa)
      AND (
        o.password_policy_config IS NULL
        OR COALESCE((o.password_policy_config ->> 'enabled')::boolean, false) IS FALSE
        OR public.user_meets_password_policy(v_user_id, co.org_id) IS DISTINCT FROM false
      )
  ),
  granting_bindings AS MATERIALIZED (
    SELECT rb.scope_type, rb.org_id, rb.app_id
    FROM public.role_bindings AS rb
    INNER JOIN policy_passed_orgs AS ppo
      ON ppo.org_id = rb.org_id
    INNER JOIN granting_roles AS gr
      ON gr.role_id = rb.role_id
      AND gr.scope_type = rb.scope_type
    WHERE rb.principal_type = public.rbac_principal_user()
      AND rb.principal_id = v_user_id
      AND gr.role_name <> 'channel_preview'
      AND (rb.expires_at IS NULL OR rb.expires_at > pg_catalog.now())

    UNION

    SELECT rb.scope_type, rb.org_id, rb.app_id
    FROM public.group_members AS gm
    INNER JOIN public.groups AS g
      ON g.id = gm.group_id
    INNER JOIN policy_passed_orgs AS ppo
      ON ppo.org_id = g.org_id
    INNER JOIN public.role_bindings AS rb
      ON rb.principal_type = public.rbac_principal_group()
      AND rb.principal_id = gm.group_id
      AND rb.org_id = g.org_id
    INNER JOIN granting_roles AS gr
      ON gr.role_id = rb.role_id
      AND gr.scope_type = rb.scope_type
    WHERE gm.user_id = v_user_id
      AND gr.role_name <> 'channel_preview'
      AND (rb.expires_at IS NULL OR rb.expires_at > pg_catalog.now())
  )
  SELECT COALESCE(pg_catalog.array_agg(DISTINCT ca.app_id), '{}'::character varying[])
  INTO v_allowed
  FROM candidate_apps AS ca
  INNER JOIN policy_passed_orgs AS ppo
    ON ppo.org_id = ca.owner_org
  WHERE EXISTS (
    SELECT 1
    FROM granting_bindings AS gb
    WHERE gb.org_id = ca.owner_org
      AND (
        gb.scope_type = public.rbac_scope_org()
        OR (gb.scope_type = public.rbac_scope_app() AND gb.app_id = ca.id)
      )
  );

  RETURN v_allowed;
END;
$$;

-- =============================================================================
-- 7. Set-based rbac_internal.deploy_history_channel_candidates()
-- =============================================================================

CREATE OR REPLACE FUNCTION rbac_internal.deploy_history_channel_candidates()
RETURNS TABLE (channel_id bigint, allowed boolean)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
#variable_conflict use_column
DECLARE
  v_user_id uuid;
  v_member_orgs uuid[];
  v_has_2fa boolean := false;
BEGIN
  SELECT auth.uid() INTO v_user_id;

  IF v_user_id IS NULL THEN
    RETURN;
  END IF;

  v_member_orgs := COALESCE(public.current_user_member_org_ids(), '{}'::uuid[]);

  IF pg_catalog.cardinality(v_member_orgs) = 0 THEN
    RETURN;
  END IF;

  v_has_2fa := public.has_2fa_enabled(v_user_id);

  RETURN QUERY
  WITH RECURSIVE granting_roles AS (
    SELECT r.id AS role_id, r.name AS role_name, r.scope_type
    FROM public.permissions AS p
    INNER JOIN public.role_permissions AS rp
      ON rp.permission_id = p.id
    INNER JOIN public.roles AS r
      ON r.id = rp.role_id
      AND r.scope_type IN (
        public.rbac_scope_org(),
        public.rbac_scope_app(),
        public.rbac_scope_channel()
      )
    WHERE p.key = public.rbac_perm_channel_read_history()

    UNION

    SELECT parent_role.id AS role_id, parent_role.name AS role_name, gr.scope_type
    FROM granting_roles AS gr
    INNER JOIN public.role_hierarchy AS rh
      ON rh.child_role_id = gr.role_id
    INNER JOIN public.roles AS parent_role
      ON parent_role.id = rh.parent_role_id
      AND parent_role.scope_type = gr.scope_type
  ),
  candidates AS (
    SELECT ch.id
    FROM public.role_bindings AS rb
    INNER JOIN public.channels AS ch
      ON ch.rbac_id = rb.channel_id
    WHERE rb.principal_type = public.rbac_principal_user()
      AND rb.principal_id = v_user_id
      AND rb.scope_type = public.rbac_scope_channel()

    UNION

    SELECT ch.id
    FROM public.group_members AS gm
    INNER JOIN public.role_bindings AS rb
      ON rb.principal_type = public.rbac_principal_group()
      AND rb.principal_id = gm.group_id
      AND rb.scope_type = public.rbac_scope_channel()
    INNER JOIN public.channels AS ch
      ON ch.rbac_id = rb.channel_id
    WHERE gm.user_id = v_user_id

    UNION

    SELECT o.channel_id AS id
    FROM public.channel_permission_overrides AS o
    WHERE o.principal_type = public.rbac_principal_user()
      AND o.principal_id = v_user_id
      AND o.permission_key = public.rbac_perm_channel_read_history()
  ),
  candidate_channels AS MATERIALIZED (
    SELECT ch.id, ch.rbac_id, ch.owner_org, ch.app_id
    FROM candidates AS c
    INNER JOIN public.channels AS ch
      ON ch.id = c.id
    WHERE ch.owner_org = ANY(v_member_orgs)
  ),
  candidate_orgs AS (
    SELECT DISTINCT cc.owner_org AS org_id
    FROM candidate_channels AS cc
  ),
  policy_passed_orgs AS MATERIALIZED (
    SELECT co.org_id
    FROM candidate_orgs AS co
    LEFT JOIN public.orgs AS o
      ON o.id = co.org_id
    WHERE (o.enforcing_2fa IS NOT TRUE OR v_has_2fa)
      AND (
        o.password_policy_config IS NULL
        OR COALESCE((o.password_policy_config ->> 'enabled')::boolean, false) IS FALSE
        OR public.user_meets_password_policy(v_user_id, co.org_id) IS DISTINCT FROM false
      )
  ),
  granting_bindings AS MATERIALIZED (
    SELECT rb.scope_type, rb.org_id, rb.app_id, rb.channel_id
    FROM public.role_bindings AS rb
    INNER JOIN policy_passed_orgs AS ppo
      ON ppo.org_id = rb.org_id
    INNER JOIN granting_roles AS gr
      ON gr.role_id = rb.role_id
      AND gr.scope_type = rb.scope_type
    WHERE rb.principal_type = public.rbac_principal_user()
      AND rb.principal_id = v_user_id
      AND gr.role_name <> 'channel_preview'
      AND (rb.expires_at IS NULL OR rb.expires_at > pg_catalog.now())

    UNION

    SELECT rb.scope_type, rb.org_id, rb.app_id, rb.channel_id
    FROM public.group_members AS gm
    INNER JOIN public.groups AS g
      ON g.id = gm.group_id
    INNER JOIN policy_passed_orgs AS ppo
      ON ppo.org_id = g.org_id
    INNER JOIN public.role_bindings AS rb
      ON rb.principal_type = public.rbac_principal_group()
      AND rb.principal_id = gm.group_id
      AND rb.org_id = g.org_id
    INNER JOIN granting_roles AS gr
      ON gr.role_id = rb.role_id
      AND gr.scope_type = rb.scope_type
    WHERE gm.user_id = v_user_id
      AND gr.role_name <> 'channel_preview'
      AND (rb.expires_at IS NULL OR rb.expires_at > pg_catalog.now())
  )
  SELECT
    cc.id AS channel_id,
    CASE
      WHEN a.id IS NULL OR ppo.org_id IS NULL THEN false
      WHEN ov.is_allowed IS NOT NULL THEN ov.is_allowed
      ELSE EXISTS (
        SELECT 1
        FROM granting_bindings AS gb
        WHERE gb.org_id = cc.owner_org
          AND (
            gb.scope_type = public.rbac_scope_org()
            OR (gb.scope_type = public.rbac_scope_app() AND gb.app_id = a.id)
            OR (
              gb.scope_type = public.rbac_scope_channel()
              AND gb.app_id = a.id
              AND gb.channel_id = cc.rbac_id
            )
          )
      )
    END AS allowed
  FROM candidate_channels AS cc
  LEFT JOIN public.apps AS a
    ON a.app_id = cc.app_id
    AND a.owner_org = cc.owner_org
  LEFT JOIN policy_passed_orgs AS ppo
    ON ppo.org_id = cc.owner_org
  LEFT JOIN public.channel_permission_overrides AS ov
    ON ov.principal_type = public.rbac_principal_user()
    AND ov.principal_id = v_user_id
    AND ov.channel_id = cc.id
    AND ov.permission_key = public.rbac_perm_channel_read_history();
END;
$$;
