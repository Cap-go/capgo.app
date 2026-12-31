-- Set-based rewrite of public.rbac_check_permissions(p_checks jsonb).
--
-- Previously public.rbac_check_permissions() called rbac_check_permission() or
-- rbac_check_permission_direct() once per entry (up to 500 entries per RPC),
-- repeating apps/channels scope lookups, find_apikey_by_value(), orgs 2FA and
-- password-policy lookups, recursive role_hierarchy closures, and
-- channel_permission_overrides lookups row-by-row.
--
-- This migration moves the batch evaluation into a single set-based query in
-- rbac_internal.check_permissions_batch(jsonb) that resolves distinct apps,
-- channels, API keys, (user_id, org_id) 2FA/password gates, active bindings,
-- role hierarchy closure, and channel overrides once per batch.
-- public.rbac_check_permissions(jsonb) stays SECURITY INVOKER with its exact
-- signature, grants, search_path, error handling, and output ordering.

CREATE OR REPLACE FUNCTION rbac_internal.check_permissions_batch(p_checks jsonb)
RETURNS TABLE (idx integer, key text, allowed boolean)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
#variable_conflict use_column
DECLARE
  v_max_checks constant integer := 500;
  v_auth_uid uuid;
  v_headers_text text;
  v_header_apikey text;
  v_is_internal_role boolean;
  v_now timestamp with time zone;
  v_principal_user text := public.rbac_principal_user();
  v_principal_apikey text := public.rbac_principal_apikey();
  v_principal_group text := public.rbac_principal_group();
  v_scope_org text := public.rbac_scope_org();
  v_scope_app text := public.rbac_scope_app();
  v_scope_channel text := public.rbac_scope_channel();
  v_perm_org_read text := public.rbac_perm_org_read();
BEGIN
  IF p_checks IS NULL OR pg_catalog.jsonb_typeof(p_checks) <> 'array' THEN
    RAISE EXCEPTION 'p_checks must be a JSON array'
      USING ERRCODE = '22023';
  END IF;

  IF pg_catalog.jsonb_array_length(p_checks) > v_max_checks THEN
    RAISE EXCEPTION 'p_checks accepts at most % entries', v_max_checks
      USING ERRCODE = '22023';
  END IF;

  IF pg_catalog.jsonb_array_length(p_checks) = 0 THEN
    RETURN;
  END IF;

  v_auth_uid := auth.uid();
  v_headers_text := pg_catalog.current_setting('request.headers', true);
  IF v_headers_text IS NOT NULL AND v_headers_text <> '' THEN
    BEGIN
      v_header_apikey := NULLIF(pg_catalog.btrim(v_headers_text::json ->> 'capgkey'), '');
    EXCEPTION
      WHEN OTHERS THEN
        v_header_apikey := NULL;
    END;
  END IF;
  v_is_internal_role := public.is_internal_request_role(public.current_request_role());
  v_now := pg_catalog.now();

  RETURN QUERY
  WITH RECURSIVE parsed AS MATERIALIZED (
    SELECT
      r.check_idx,
      r.check_key,
      r.permission_key,
      CASE WHEN r.is_valid THEN r.org_text::uuid END AS in_org_id,
      CASE WHEN r.is_valid THEN r.app_id END AS in_app_id,
      CASE WHEN r.is_valid THEN r.channel_text::bigint END AS in_channel_id,
      CASE
        WHEN r.is_valid AND r.use_direct THEN r.user_text::uuid
        WHEN r.is_valid AND NOT r.use_direct THEN v_auth_uid
      END AS in_user_id,
      CASE
        WHEN r.is_valid AND r.use_direct THEN r.request_apikey
      END AS request_apikey,
      r.is_valid
      AND r.permission_key IS NOT NULL
      AND (r.use_direct OR v_auth_uid IS NOT NULL) AS is_evaluable
    FROM (
      SELECT
        t.check_idx,
        t.check_key,
        t.permission_key,
        t.org_text,
        t.app_id,
        t.channel_text,
        t.user_text,
        t.request_apikey,
        t.use_direct,
        (
          t.org_text IS NULL
          OR (
            pg_catalog.length(t.org_text) = 36
            AND pg_catalog.substr(t.org_text, 9, 1) = '-'
            AND pg_catalog.substr(t.org_text, 14, 1) = '-'
            AND pg_catalog.substr(t.org_text, 19, 1) = '-'
            AND pg_catalog.substr(t.org_text, 24, 1) = '-'
            AND pg_catalog.pg_input_is_valid(t.org_text, 'uuid')
          )
        )
        AND (
          t.user_text IS NULL
          OR (
            pg_catalog.length(t.user_text) = 36
            AND pg_catalog.substr(t.user_text, 9, 1) = '-'
            AND pg_catalog.substr(t.user_text, 14, 1) = '-'
            AND pg_catalog.substr(t.user_text, 19, 1) = '-'
            AND pg_catalog.substr(t.user_text, 24, 1) = '-'
            AND pg_catalog.pg_input_is_valid(t.user_text, 'uuid')
          )
        )
        AND (
          t.channel_text IS NULL
          OR t.channel_text ~ '^-?[0-9]{1,18}$'
        ) AS is_valid
      FROM (
        SELECT
          (e.ord - 1)::integer AS check_idx,
          obj.item ->> 'key' AS check_key,
          NULLIF(obj.item ->> 'permission_key', '') AS permission_key,
          NULLIF(obj.item ->> 'org_id', '') AS org_text,
          NULLIF(obj.item ->> 'app_id', '')::character varying AS app_id,
          NULLIF(obj.item ->> 'channel_id', '') AS channel_text,
          NULLIF(obj.item ->> 'user_id', '') AS user_text,
          NULLIF(pg_catalog.btrim(obj.item ->> 'apikey'), '') AS request_apikey,
          (obj.item ? 'user_id' OR obj.item ? 'apikey') AS use_direct
        FROM pg_catalog.jsonb_array_elements(p_checks) WITH ORDINALITY AS e (value, ord)
        CROSS JOIN LATERAL (
          SELECT CASE
            WHEN pg_catalog.jsonb_typeof(e.value) = 'object' THEN e.value
            ELSE '{}'::jsonb
          END AS item
        ) AS obj
        OFFSET 0
      ) AS t
      OFFSET 0
    ) AS r
  ),
  resolved_channels AS MATERIALIZED (
    SELECT
      c.id AS channel_id,
      c.rbac_id AS channel_uuid,
      c.app_id,
      c.owner_org
    FROM (
      SELECT DISTINCT p.in_channel_id AS channel_id
      FROM parsed AS p
      WHERE p.is_evaluable
        AND p.in_channel_id IS NOT NULL
    ) AS dc
    INNER JOIN public.channels AS c
      ON c.id = dc.channel_id
  ),
  resolved_apps AS MATERIALIZED (
    SELECT
      a.app_id,
      a.id AS app_uuid,
      a.owner_org
    FROM (
      SELECT DISTINCT p.in_app_id AS app_id
      FROM parsed AS p
      WHERE p.is_evaluable
        AND p.in_app_id IS NOT NULL
      UNION
      SELECT DISTINCT rc.app_id
      FROM resolved_channels AS rc
      WHERE rc.app_id IS NOT NULL
    ) AS da
    INNER JOIN public.apps AS a
      ON a.app_id = da.app_id
  ),
  scoped_checks AS MATERIALIZED (
    SELECT
      p.check_idx,
      p.permission_key,
      p.in_channel_id,
      p.in_user_id,
      p.request_apikey,
      (
        p.request_apikey IS NOT NULL
        AND NOT (
          v_auth_uid IS NOT NULL
          AND p.in_user_id IS NOT DISTINCT FROM v_auth_uid
          AND p.request_apikey IS NOT DISTINCT FROM v_header_apikey
        )
      ) AS use_apikey,
      CASE
        WHEN p.in_channel_id IS NOT NULL THEN rc.owner_org
        WHEN p.in_app_id IS NOT NULL THEN in_app.owner_org
        ELSE p.in_org_id
      END AS effective_org_id,
      CASE
        WHEN p.in_channel_id IS NOT NULL THEN ch_app.app_uuid
        WHEN p.in_app_id IS NOT NULL THEN in_app.app_uuid
      END AS effective_app_uuid,
      rc.channel_uuid AS effective_channel_uuid
    FROM parsed AS p
    LEFT JOIN resolved_apps AS in_app
      ON p.in_app_id IS NOT NULL
      AND in_app.app_id = p.in_app_id
    LEFT JOIN resolved_channels AS rc
      ON p.in_channel_id IS NOT NULL
      AND rc.channel_id = p.in_channel_id
    LEFT JOIN resolved_apps AS ch_app
      ON p.in_channel_id IS NOT NULL
      AND ch_app.app_id = rc.app_id
    WHERE p.is_evaluable
      AND (
        p.in_app_id IS NULL
        OR (
          in_app.owner_org IS NOT NULL
          AND (p.in_org_id IS NULL OR p.in_org_id = in_app.owner_org)
        )
      )
      AND (
        p.in_channel_id IS NULL
        OR (
          rc.owner_org IS NOT NULL
          AND (
            CASE
              WHEN p.in_app_id IS NOT NULL THEN in_app.owner_org
              ELSE p.in_org_id
            END IS NULL
            OR CASE
              WHEN p.in_app_id IS NOT NULL THEN in_app.owner_org
              ELSE p.in_org_id
            END = rc.owner_org
          )
          AND (p.in_app_id IS NULL OR p.in_app_id = rc.app_id)
        )
      )
      AND (
        CASE
          WHEN p.in_channel_id IS NOT NULL THEN rc.owner_org
          WHEN p.in_app_id IS NOT NULL THEN in_app.owner_org
          ELSE p.in_org_id
        END IS NOT NULL
      )
  ),
  resolved_apikeys AS MATERIALIZED (
    SELECT
      da.request_apikey,
      ak.id AS apikey_id,
      ak.user_id AS apikey_user_id,
      ak.rbac_id AS apikey_rbac_id,
      (ak.expires_at IS NOT NULL AND v_now > ak.expires_at) AS is_expired
    FROM (
      SELECT DISTINCT sc.request_apikey
      FROM scoped_checks AS sc
      WHERE sc.use_apikey
    ) AS da
    INNER JOIN LATERAL (
      SELECT
        k.id,
        k.user_id,
        k.rbac_id,
        k.expires_at
      FROM public.find_apikey_by_value(da.request_apikey) AS k
      LIMIT 1
    ) AS ak
      ON true
  ),
  distinct_user_orgs AS MATERIALIZED (
    SELECT DISTINCT
      sc.in_user_id AS user_id,
      sc.effective_org_id AS org_id
    FROM scoped_checks AS sc
    WHERE NOT sc.use_apikey
      AND sc.in_user_id IS NOT NULL
    UNION
    SELECT DISTINCT
      v_auth_uid AS user_id,
      sc.effective_org_id AS org_id
    FROM scoped_checks AS sc
    WHERE NOT sc.use_apikey
      AND sc.in_user_id IS NOT NULL
      AND NOT v_is_internal_role
      AND v_auth_uid IS NOT NULL
      AND sc.in_user_id IS DISTINCT FROM v_auth_uid
  ),
  org_policies AS MATERIALIZED (
    SELECT
      o.id AS org_id,
      COALESCE(o.enforcing_2fa, false) AS enforcing_2fa,
      COALESCE((o.password_policy_config ->> 'enabled')::boolean, false) AS password_policy_enabled,
      CASE
        WHEN o.password_policy_config IS NOT NULL
          AND COALESCE((o.password_policy_config ->> 'enabled')::boolean, false)
          THEN public.get_password_policy_hash(o.password_policy_config)
      END AS password_policy_hash
    FROM (
      SELECT DISTINCT duo.org_id
      FROM distinct_user_orgs AS duo
    ) AS doi
    INNER JOIN public.orgs AS o
      ON o.id = doi.org_id
  ),
  user_org_gates AS MATERIALIZED (
    SELECT
      duo.user_id,
      duo.org_id,
      (
        NOT COALESCE(op.enforcing_2fa, false)
        OR u2.user_id IS NOT NULL
      )
      AND (
        NOT COALESCE(op.password_policy_enabled, false)
        OR pw.user_id IS NOT NULL
      ) AS gates_ok
    FROM distinct_user_orgs AS duo
    LEFT JOIN org_policies AS op
      ON op.org_id = duo.org_id
    LEFT JOIN (
      SELECT DISTINCT mfa.user_id
      FROM (
        SELECT DISTINCT d2.user_id
        FROM distinct_user_orgs AS d2
        INNER JOIN org_policies AS op2
          ON op2.org_id = d2.org_id
          AND op2.enforcing_2fa
      ) AS u2fa
      INNER JOIN auth_cf.mfa_factors AS mfa
        ON mfa.user_id = u2fa.user_id
        AND mfa.status = 'verified'
    ) AS u2
      ON u2.user_id = duo.user_id
    LEFT JOIN (
      SELECT
        dpw.user_id,
        dpw.org_id
      FROM (
        SELECT
          d3.user_id,
          d3.org_id,
          op3.password_policy_hash
        FROM distinct_user_orgs AS d3
        INNER JOIN org_policies AS op3
          ON op3.org_id = d3.org_id
          AND op3.password_policy_enabled
      ) AS dpw
      INNER JOIN public.user_password_compliance AS upc
        ON upc.user_id = dpw.user_id
        AND upc.org_id = dpw.org_id
        AND upc.policy_hash IS NOT NULL
        AND upc.policy_hash = dpw.password_policy_hash
    ) AS pw
      ON pw.user_id = duo.user_id
      AND pw.org_id = duo.org_id
  ),
  gated_checks AS MATERIALIZED (
    SELECT
      sc.check_idx,
      sc.permission_key,
      sc.in_channel_id,
      sc.effective_org_id,
      sc.effective_app_uuid,
      sc.effective_channel_uuid,
      CASE
        WHEN sc.use_apikey THEN v_principal_apikey
        ELSE v_principal_user
      END AS principal_type,
      CASE
        WHEN sc.use_apikey THEN ra.apikey_rbac_id
        ELSE sc.in_user_id
      END AS principal_id,
      (
        NOT sc.use_apikey
        AND NOT v_is_internal_role
        AND v_auth_uid IS NOT NULL
        AND sc.in_user_id IS DISTINCT FROM v_auth_uid
      ) AS needs_caller_org_read
    FROM scoped_checks AS sc
    LEFT JOIN resolved_apikeys AS ra
      ON sc.use_apikey
      AND ra.request_apikey = sc.request_apikey
    LEFT JOIN user_org_gates AS target_gate
      ON NOT sc.use_apikey
      AND target_gate.user_id = sc.in_user_id
      AND target_gate.org_id = sc.effective_org_id
    WHERE (
      sc.use_apikey
      AND ra.apikey_id IS NOT NULL
      AND NOT ra.is_expired
      AND (sc.in_user_id IS NULL OR sc.in_user_id = ra.apikey_user_id)
      AND ra.apikey_rbac_id IS NOT NULL
    )
      OR (
        NOT sc.use_apikey
        AND sc.in_user_id IS NOT NULL
        AND COALESCE(target_gate.gates_ok, false)
        AND (
          v_is_internal_role
          OR v_auth_uid IS NULL
          OR sc.in_user_id = v_auth_uid
          OR EXISTS (
            SELECT 1
            FROM user_org_gates AS caller_gate
            WHERE caller_gate.user_id = v_auth_uid
              AND caller_gate.org_id = sc.effective_org_id
              AND caller_gate.gates_ok
          )
        )
      )
  ),
  distinct_principal_orgs AS MATERIALIZED (
    SELECT DISTINCT
      gc.principal_type,
      gc.principal_id,
      gc.effective_org_id AS org_id
    FROM gated_checks AS gc
    UNION
    SELECT DISTINCT
      v_principal_user AS principal_type,
      v_auth_uid AS principal_id,
      gc.effective_org_id AS org_id
    FROM gated_checks AS gc
    WHERE gc.needs_caller_org_read
  ),
  batch_app_uuids AS MATERIALIZED (
    SELECT DISTINCT gc.effective_app_uuid AS app_uuid
    FROM gated_checks AS gc
    WHERE gc.effective_app_uuid IS NOT NULL
  ),
  batch_channel_uuids AS MATERIALIZED (
    SELECT DISTINCT gc.effective_channel_uuid AS channel_uuid
    FROM gated_checks AS gc
    WHERE gc.effective_channel_uuid IS NOT NULL
  ),
  active_bindings AS MATERIALIZED (
    SELECT
      po.principal_type,
      po.principal_id,
      rb.scope_type,
      rb.org_id,
      rb.app_id,
      rb.channel_id,
      rb.role_id
    FROM distinct_principal_orgs AS po
    INNER JOIN public.role_bindings AS rb
      ON rb.principal_type = po.principal_type
      AND rb.principal_id = po.principal_id
      AND rb.org_id = po.org_id
      AND (rb.expires_at IS NULL OR rb.expires_at > v_now)
    INNER JOIN public.roles AS r
      ON r.id = rb.role_id
      AND r.scope_type = rb.scope_type
    WHERE (
      rb.scope_type = v_scope_org
      OR (
        rb.scope_type = v_scope_app
        AND rb.app_id IN (SELECT bau.app_uuid FROM batch_app_uuids AS bau)
      )
      OR (
        rb.scope_type = v_scope_channel
        AND rb.app_id IN (SELECT bau.app_uuid FROM batch_app_uuids AS bau)
        AND rb.channel_id IN (SELECT bcu.channel_uuid FROM batch_channel_uuids AS bcu)
      )
    )
      AND (
        r.name <> 'channel_preview'
        OR (
          rb.principal_type = v_principal_apikey
          AND rb.scope_type IN (v_scope_app, v_scope_channel)
          AND rb.is_direct IS FALSE
          AND rb.parent_binding_id IS NOT NULL
          AND EXISTS (
            SELECT 1
            FROM public.role_bindings AS pb
            INNER JOIN public.roles AS pr
              ON pr.id = pb.role_id
              AND pr.scope_type = pb.scope_type
            WHERE pb.id = rb.parent_binding_id
              AND pb.principal_type = rb.principal_type
              AND pb.principal_id = rb.principal_id
              AND pb.scope_type = v_scope_app
              AND pb.org_id = rb.org_id
              AND pb.app_id = rb.app_id
              AND pr.name = 'app_preview'
              AND (pb.expires_at IS NULL OR pb.expires_at > v_now)
          )
        )
      )

    UNION ALL

    SELECT
      po.principal_type,
      po.principal_id,
      rb.scope_type,
      rb.org_id,
      rb.app_id,
      rb.channel_id,
      rb.role_id
    FROM distinct_principal_orgs AS po
    INNER JOIN public.group_members AS gm
      ON po.principal_type = v_principal_user
      AND gm.user_id = po.principal_id
    INNER JOIN public.groups AS g
      ON g.id = gm.group_id
      AND g.org_id = po.org_id
    INNER JOIN public.role_bindings AS rb
      ON rb.principal_type = v_principal_group
      AND rb.principal_id = gm.group_id
      AND rb.org_id = po.org_id
      AND (rb.expires_at IS NULL OR rb.expires_at > v_now)
    INNER JOIN public.roles AS r
      ON r.id = rb.role_id
      AND r.scope_type = rb.scope_type
    WHERE r.name <> 'channel_preview'
      AND (
        rb.scope_type = v_scope_org
        OR (
          rb.scope_type = v_scope_app
          AND rb.app_id IN (SELECT bau.app_uuid FROM batch_app_uuids AS bau)
        )
        OR (
          rb.scope_type = v_scope_channel
          AND rb.app_id IN (SELECT bau.app_uuid FROM batch_app_uuids AS bau)
          AND rb.channel_id IN (SELECT bcu.channel_uuid FROM batch_channel_uuids AS bcu)
        )
      )
  ),
  distinct_permissions AS MATERIALIZED (
    SELECT DISTINCT gc.permission_key
    FROM gated_checks AS gc
    UNION
    SELECT v_perm_org_read
    WHERE EXISTS (SELECT 1 FROM gated_checks AS gc WHERE gc.needs_caller_org_read)
  ),
  role_closure (root_role_id, role_id, scope_type) AS (
    SELECT DISTINCT
      ab.role_id,
      ab.role_id,
      ab.scope_type
    FROM active_bindings AS ab
    UNION
    SELECT
      rc.root_role_id,
      rh.child_role_id,
      rc.scope_type
    FROM public.role_hierarchy AS rh
    INNER JOIN role_closure AS rc
      ON rc.role_id = rh.parent_role_id
    INNER JOIN public.roles AS cr
      ON cr.id = rh.child_role_id
      AND cr.scope_type = rc.scope_type
  ),
  needed_permissions AS MATERIALIZED (
    SELECT
      perm.id,
      perm.key AS permission_key
    FROM public.permissions AS perm
    WHERE perm.key = ANY (ARRAY(SELECT dp.permission_key FROM distinct_permissions AS dp))
  ),
  role_perm_keys AS MATERIALIZED (
    SELECT DISTINCT
      rc.root_role_id AS role_id,
      np.permission_key
    FROM role_closure AS rc
    INNER JOIN public.role_permissions AS rp
      ON rp.role_id = rc.role_id
    INNER JOIN needed_permissions AS np
      ON np.id = rp.permission_id
  ),
  granted_org_perms AS MATERIALIZED (
    SELECT
      ab.principal_type,
      ab.principal_id,
      ab.org_id,
      pg_catalog.array_agg(DISTINCT rpk.permission_key) AS perm_keys
    FROM active_bindings AS ab
    INNER JOIN role_perm_keys AS rpk
      ON rpk.role_id = ab.role_id
    WHERE ab.scope_type = v_scope_org
    GROUP BY ab.principal_type, ab.principal_id, ab.org_id
  ),
  granted_app_perms AS MATERIALIZED (
    SELECT
      ab.principal_type,
      ab.principal_id,
      ab.org_id,
      ab.app_id,
      pg_catalog.array_agg(DISTINCT rpk.permission_key) AS perm_keys
    FROM active_bindings AS ab
    INNER JOIN role_perm_keys AS rpk
      ON rpk.role_id = ab.role_id
    WHERE ab.scope_type = v_scope_app
    GROUP BY ab.principal_type, ab.principal_id, ab.org_id, ab.app_id
  ),
  granted_channel_perms AS MATERIALIZED (
    SELECT
      ab.principal_type,
      ab.principal_id,
      ab.org_id,
      ab.app_id,
      ab.channel_id,
      pg_catalog.array_agg(DISTINCT rpk.permission_key) AS perm_keys
    FROM active_bindings AS ab
    INNER JOIN role_perm_keys AS rpk
      ON rpk.role_id = ab.role_id
    WHERE ab.scope_type = v_scope_channel
    GROUP BY ab.principal_type, ab.principal_id, ab.org_id, ab.app_id, ab.channel_id
  ),
  caller_allowed_orgs AS MATERIALIZED (
    SELECT gop.org_id
    FROM granted_org_perms AS gop
    WHERE EXISTS (SELECT 1 FROM gated_checks AS gc WHERE gc.needs_caller_org_read)
      AND gop.principal_type = v_principal_user
      AND gop.principal_id = v_auth_uid
      AND v_perm_org_read = ANY (gop.perm_keys)
  ),
  principals_with_org_binding AS MATERIALIZED (
    SELECT
      cpo_org.principal_type,
      cpo_org.principal_id,
      cpo_org.org_id
    FROM (
      SELECT DISTINCT
        gc2.principal_type,
        gc2.principal_id,
        gc2.effective_org_id AS org_id
      FROM gated_checks AS gc2
      WHERE gc2.in_channel_id IS NOT NULL
    ) AS cpo_org
    WHERE EXISTS (
      SELECT 1
      FROM public.role_bindings AS rb
      WHERE rb.principal_type = cpo_org.principal_type
        AND rb.principal_id = cpo_org.principal_id
        AND rb.org_id = cpo_org.org_id
        AND (rb.expires_at IS NULL OR rb.expires_at > v_now)
    )
      OR (
        cpo_org.principal_type = v_principal_user
        AND EXISTS (
          SELECT 1
          FROM public.group_members AS gm
          INNER JOIN public.role_bindings AS gb
            ON gb.principal_type = v_principal_group
            AND gb.principal_id = gm.group_id
          WHERE gm.user_id = cpo_org.principal_id
            AND gb.org_id = cpo_org.org_id
            AND (gb.expires_at IS NULL OR gb.expires_at > v_now)
        )
      )
  ),
  resolved_channel_overrides AS MATERIALIZED (
    SELECT
      cpo.principal_type,
      cpo.principal_id,
      cpo.channel_id,
      cpo.permission_key,
      cpo.is_allowed
    FROM (
      SELECT DISTINCT
        gc.principal_type,
        gc.principal_id,
        gc.in_channel_id AS channel_id
      FROM gated_checks AS gc
      INNER JOIN principals_with_org_binding AS pob
        ON pob.principal_type = gc.principal_type
        AND pob.principal_id = gc.principal_id
        AND pob.org_id = gc.effective_org_id
      WHERE gc.in_channel_id IS NOT NULL
    ) AS cot
    INNER JOIN public.channel_permission_overrides AS cpo
      ON cpo.principal_type = cot.principal_type
      AND cpo.principal_id = cot.principal_id
      AND cpo.channel_id = cot.channel_id
    INNER JOIN distinct_permissions AS dp
      ON dp.permission_key = cpo.permission_key
  ),
  evaluated AS (
    SELECT
      gc.check_idx,
      CASE
        WHEN gc.needs_caller_org_read AND caller_org.org_id IS NULL THEN false
        WHEN rco.is_allowed IS NOT NULL THEN rco.is_allowed
        ELSE (
          COALESCE(gc.permission_key = ANY (gop.perm_keys), false)
          OR COALESCE(gc.permission_key = ANY (gap.perm_keys), false)
          OR COALESCE(gc.permission_key = ANY (gcp.perm_keys), false)
        )
      END AS is_allowed
    FROM gated_checks AS gc
    LEFT JOIN caller_allowed_orgs AS caller_org
      ON gc.needs_caller_org_read
      AND caller_org.org_id = gc.effective_org_id
    LEFT JOIN granted_org_perms AS gop
      ON gop.principal_type = gc.principal_type
      AND gop.principal_id = gc.principal_id
      AND gop.org_id = gc.effective_org_id
    LEFT JOIN granted_app_perms AS gap
      ON gc.effective_app_uuid IS NOT NULL
      AND gap.principal_type = gc.principal_type
      AND gap.principal_id = gc.principal_id
      AND gap.org_id = gc.effective_org_id
      AND gap.app_id = gc.effective_app_uuid
    LEFT JOIN granted_channel_perms AS gcp
      ON gc.effective_channel_uuid IS NOT NULL
      AND gc.effective_app_uuid IS NOT NULL
      AND gcp.principal_type = gc.principal_type
      AND gcp.principal_id = gc.principal_id
      AND gcp.org_id = gc.effective_org_id
      AND gcp.app_id = gc.effective_app_uuid
      AND gcp.channel_id = gc.effective_channel_uuid
    LEFT JOIN resolved_channel_overrides AS rco
      ON gc.in_channel_id IS NOT NULL
      AND rco.principal_type = gc.principal_type
      AND rco.principal_id = gc.principal_id
      AND rco.channel_id = gc.in_channel_id
      AND rco.permission_key = gc.permission_key
  )
  SELECT
    p.check_idx AS idx,
    p.check_key AS key,
    COALESCE(ev.is_allowed, false) AS allowed
  FROM parsed AS p
  LEFT JOIN evaluated AS ev
    ON ev.check_idx = p.check_idx
  ORDER BY p.check_idx;
END;
$function$;

ALTER FUNCTION rbac_internal.check_permissions_batch(
    p_checks jsonb
) OWNER TO postgres;

REVOKE ALL ON FUNCTION rbac_internal.check_permissions_batch(
    p_checks jsonb
) FROM public;
REVOKE ALL ON FUNCTION rbac_internal.check_permissions_batch(
    p_checks jsonb
) FROM anon;
GRANT EXECUTE ON FUNCTION rbac_internal.check_permissions_batch(
    p_checks jsonb
) TO authenticated;
GRANT EXECUTE ON FUNCTION rbac_internal.check_permissions_batch(
    p_checks jsonb
) TO service_role;

COMMENT ON FUNCTION rbac_internal.check_permissions_batch(p_checks jsonb) IS
'Internal set-based batch RBAC evaluator backing '
'public.rbac_check_permissions(jsonb). Enforces the exact same limits, '
'scope resolution, caller org.read gate, 2FA/password policy gates, '
'API-key validation, role hierarchy closure, and channel overrides as '
'rbac_check_permission / rbac_check_permission_direct while evaluating '
'distinct lookups once per batch.';

CREATE OR REPLACE FUNCTION public.rbac_check_permissions(p_checks jsonb)
RETURNS TABLE (idx integer, key text, allowed boolean)
LANGUAGE sql
STABLE
SET search_path TO ''
AS $function$
  SELECT b.idx, b.key, b.allowed
  FROM rbac_internal.check_permissions_batch(p_checks) AS b;
$function$;

ALTER FUNCTION public.rbac_check_permissions(p_checks jsonb) OWNER TO postgres;

COMMENT ON FUNCTION public.rbac_check_permissions(p_checks jsonb) IS
'Batch RBAC check. p_checks is a JSON array (max 500) of {key?, '
'permission_key, org_id?, app_id?, channel_id?, user_id?, apikey?}. '
'Entries without user_id/apikey match rbac_check_permission (auth.uid()); '
'entries with either match rbac_check_permission_direct. SECURITY INVOKER: '
'callers need EXECUTE on rbac_internal.check_permissions_batch. Returns '
'(idx 0-based, key, allowed) in input order.';
