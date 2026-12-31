-- Optimize public.get_accessible_apps_for_apikey_v2(text) to drive candidate apps
-- from public.role_bindings (and public.group_members when a JWT caller matches
-- the key owner so rbac_should_use_apikey_principal prefers the user principal)
-- instead of scanning all public.apps across all tenants and calling
-- public.rbac_check_permission_direct per app row.
--
-- Semantics are strictly equivalent to filtering public.apps with
-- public.rbac_check_permission_direct(public.rbac_perm_app_read(),
--   v_api_key.user_id, apps.owner_org, apps.app_id, NULL, v_request_apikey)
-- and ordering by apps.created_at DESC.

CREATE OR REPLACE FUNCTION public.get_accessible_apps_for_apikey_v2(apikey text DEFAULT NULL::text)
RETURNS SETOF public.apps
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_request_apikey text;
  v_trimmed_apikey text;
  v_api_key public.apikeys%ROWTYPE;
  v_trimmed_api_key public.apikeys%ROWTYPE;
  v_use_apikey boolean;
  v_user_has_2fa boolean;
BEGIN
  SELECT public.get_apikey_header() INTO v_request_apikey;

  IF v_request_apikey IS NULL OR v_request_apikey = '' THEN
    RETURN;
  END IF;

  IF apikey IS NOT NULL AND apikey <> '' AND apikey IS DISTINCT FROM v_request_apikey THEN
    RETURN;
  END IF;

  SELECT * INTO v_api_key
  FROM public.find_apikey_by_value(v_request_apikey)
  LIMIT 1;

  IF v_api_key.id IS NULL OR public.is_apikey_expired(v_api_key.expires_at) THEN
    RETURN;
  END IF;

  v_use_apikey := public.rbac_should_use_apikey_principal(v_api_key.user_id, v_request_apikey);

  IF v_use_apikey THEN
    v_trimmed_apikey := NULLIF(pg_catalog.btrim(v_request_apikey), '');

    IF v_trimmed_apikey IS DISTINCT FROM v_request_apikey THEN
      SELECT * INTO v_trimmed_api_key
      FROM public.find_apikey_by_value(v_trimmed_apikey)
      LIMIT 1;

      IF v_trimmed_api_key.id IS NULL
        OR (v_api_key.user_id IS NOT NULL AND v_api_key.user_id IS DISTINCT FROM v_trimmed_api_key.user_id)
        OR public.is_apikey_expired(v_trimmed_api_key.expires_at)
      THEN
        RETURN;
      END IF;

      v_api_key := v_trimmed_api_key;
    END IF;

    IF v_api_key.rbac_id IS NULL THEN
      RETURN;
    END IF;

    RETURN QUERY
    WITH RECURSIVE app_read_roles AS (
      SELECT r.id AS role_id, r.scope_type
      FROM public.permissions AS p
      INNER JOIN public.role_permissions AS rp
        ON rp.permission_id = p.id
      INNER JOIN public.roles AS r
        ON r.id = rp.role_id
      WHERE p.key = public.rbac_perm_app_read()
        AND r.scope_type IN (public.rbac_scope_org(), public.rbac_scope_app())
        AND r.name <> 'channel_preview'

      UNION

      SELECT parent_role.id AS role_id, parent_role.scope_type
      FROM app_read_roles AS child_role
      INNER JOIN public.role_hierarchy AS rh
        ON rh.child_role_id = child_role.role_id
      INNER JOIN public.roles AS parent_role
        ON parent_role.id = rh.parent_role_id
        AND parent_role.scope_type = child_role.scope_type
      WHERE parent_role.name <> 'channel_preview'
    ),
    readable_scopes AS (
      SELECT DISTINCT rb.scope_type, rb.org_id, rb.app_id
      FROM public.role_bindings AS rb
      INNER JOIN app_read_roles AS arr
        ON arr.role_id = rb.role_id
        AND arr.scope_type = rb.scope_type
      WHERE rb.principal_type = public.rbac_principal_apikey()
        AND rb.principal_id = v_api_key.rbac_id
        AND rb.scope_type IN (public.rbac_scope_org(), public.rbac_scope_app())
        AND rb.org_id IS NOT NULL
        AND (rb.expires_at IS NULL OR rb.expires_at > pg_catalog.now())
    ),
    matched_app_ids AS (
      SELECT a.app_id
      FROM readable_scopes AS rs
      INNER JOIN public.apps AS a
        ON a.owner_org = rs.org_id
      WHERE rs.scope_type = public.rbac_scope_org()

      UNION

      SELECT a.app_id
      FROM readable_scopes AS rs
      INNER JOIN public.apps AS a
        ON a.id = rs.app_id
        AND a.owner_org = rs.org_id
      WHERE rs.scope_type = public.rbac_scope_app()
        AND rs.app_id IS NOT NULL
    )
    SELECT a.*
    FROM matched_app_ids AS matched
    INNER JOIN public.apps AS a
      ON a.app_id = matched.app_id
    ORDER BY a.created_at DESC;

    RETURN;
  END IF;

  IF v_api_key.user_id IS NULL THEN
    RETURN;
  END IF;

  v_user_has_2fa := public.has_2fa_enabled(v_api_key.user_id);

  RETURN QUERY
  WITH RECURSIVE app_read_roles AS (
    SELECT r.id AS role_id, r.scope_type
    FROM public.permissions AS p
    INNER JOIN public.role_permissions AS rp
      ON rp.permission_id = p.id
    INNER JOIN public.roles AS r
      ON r.id = rp.role_id
    WHERE p.key = public.rbac_perm_app_read()
      AND r.scope_type IN (public.rbac_scope_org(), public.rbac_scope_app())
      AND r.name <> 'channel_preview'

    UNION

    SELECT parent_role.id AS role_id, parent_role.scope_type
    FROM app_read_roles AS child_role
    INNER JOIN public.role_hierarchy AS rh
      ON rh.child_role_id = child_role.role_id
    INNER JOIN public.roles AS parent_role
      ON parent_role.id = rh.parent_role_id
      AND parent_role.scope_type = child_role.scope_type
    WHERE parent_role.name <> 'channel_preview'
  ),
  readable_scopes AS (
    SELECT rb.scope_type, rb.org_id, rb.app_id
    FROM public.role_bindings AS rb
    INNER JOIN app_read_roles AS arr
      ON arr.role_id = rb.role_id
      AND arr.scope_type = rb.scope_type
    WHERE rb.principal_type = public.rbac_principal_user()
      AND rb.principal_id = v_api_key.user_id
      AND rb.scope_type IN (public.rbac_scope_org(), public.rbac_scope_app())
      AND rb.org_id IS NOT NULL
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
    INNER JOIN app_read_roles AS arr
      ON arr.role_id = rb.role_id
      AND arr.scope_type = rb.scope_type
    WHERE gm.user_id = v_api_key.user_id
      AND rb.scope_type IN (public.rbac_scope_org(), public.rbac_scope_app())
      AND rb.org_id IS NOT NULL
      AND (rb.expires_at IS NULL OR rb.expires_at > pg_catalog.now())
  ),
  allowed_orgs AS (
    SELECT cand.org_id
    FROM (SELECT DISTINCT rs.org_id FROM readable_scopes AS rs) AS cand
    LEFT JOIN public.orgs AS o
      ON o.id = cand.org_id
    WHERE public.rbac_caller_can_check_user_permission(v_api_key.user_id, cand.org_id)
      AND (o.enforcing_2fa IS NOT TRUE OR v_user_has_2fa)
      AND public.user_meets_password_policy(v_api_key.user_id, cand.org_id) IS DISTINCT FROM false
  ),
  matched_app_ids AS (
    SELECT a.app_id
    FROM readable_scopes AS rs
    INNER JOIN allowed_orgs AS ao
      ON ao.org_id = rs.org_id
    INNER JOIN public.apps AS a
      ON a.owner_org = rs.org_id
    WHERE rs.scope_type = public.rbac_scope_org()

    UNION

    SELECT a.app_id
    FROM readable_scopes AS rs
    INNER JOIN allowed_orgs AS ao
      ON ao.org_id = rs.org_id
    INNER JOIN public.apps AS a
      ON a.id = rs.app_id
      AND a.owner_org = rs.org_id
    WHERE rs.scope_type = public.rbac_scope_app()
      AND rs.app_id IS NOT NULL
  )
  SELECT a.*
  FROM matched_app_ids AS matched
  INNER JOIN public.apps AS a
    ON a.app_id = matched.app_id
  ORDER BY a.created_at DESC;
END;
$$;
