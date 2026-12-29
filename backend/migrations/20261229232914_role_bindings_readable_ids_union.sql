-- role_bindings_readable_ids() is the RLS helper behind role_bindings SELECT
-- (members, groups and API keys screens). Its final filter was four rules joined
-- with OR, which no index can serve, so every call read the whole table.
-- Same rules, one UNION ALL branch each. Everything above the final SELECT is
-- unchanged; owner, grants and comment are kept by CREATE OR REPLACE.

CREATE OR REPLACE FUNCTION public.role_bindings_readable_ids() RETURNS uuid[]
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  WITH actor AS (
    SELECT (SELECT "auth"."uid"()) AS user_id
  ),
  candidate_orgs AS (
    SELECT org_users.org_id
    FROM "public"."org_users"
    INNER JOIN actor ON actor.user_id IS NOT NULL
    WHERE org_users.user_id = actor.user_id
      AND org_users.org_id IS NOT NULL

    UNION

    SELECT role_bindings.org_id
    FROM "public"."role_bindings"
    INNER JOIN actor ON actor.user_id IS NOT NULL
    WHERE role_bindings.principal_type = "public"."rbac_principal_user"()
      AND role_bindings.principal_id = actor.user_id
      AND role_bindings.scope_type = "public"."rbac_scope_org"()
      AND role_bindings.org_id IS NOT NULL
      AND (role_bindings.expires_at IS NULL OR role_bindings.expires_at > now())

    UNION

    SELECT role_bindings.org_id
    FROM "public"."group_members"
    INNER JOIN actor ON actor.user_id IS NOT NULL
    INNER JOIN "public"."groups" ON groups.id = group_members.group_id
    INNER JOIN "public"."role_bindings"
      ON role_bindings.principal_type = "public"."rbac_principal_group"()
      AND role_bindings.principal_id = group_members.group_id
      AND role_bindings.scope_type = "public"."rbac_scope_org"()
      AND role_bindings.org_id = groups.org_id
    WHERE group_members.user_id = actor.user_id
      AND role_bindings.org_id IS NOT NULL
      AND (role_bindings.expires_at IS NULL OR role_bindings.expires_at > now())
  ),
  admin_orgs AS (
    SELECT DISTINCT candidate_orgs.org_id
    FROM candidate_orgs
    INNER JOIN actor ON actor.user_id IS NOT NULL
    WHERE "public"."rbac_check_permission_direct"(
      "public"."rbac_perm_org_update_user_roles"(),
      actor.user_id,
      candidate_orgs.org_id,
      NULL::character varying,
      NULL::bigint,
      NULL::text
    )
  ),
  candidate_apps AS (
    SELECT apps.id, apps.app_id, apps.owner_org
    FROM "public"."apps"
    WHERE apps.owner_org IN (SELECT admin_orgs.org_id FROM admin_orgs)

    UNION

    SELECT apps.id, apps.app_id, apps.owner_org
    FROM "public"."role_bindings"
    INNER JOIN actor ON actor.user_id IS NOT NULL
    INNER JOIN "public"."apps"
      ON apps.id = role_bindings.app_id
      AND apps.owner_org = role_bindings.org_id
    WHERE role_bindings.principal_type = "public"."rbac_principal_user"()
      AND role_bindings.principal_id = actor.user_id
      AND role_bindings.scope_type = "public"."rbac_scope_app"()
      AND role_bindings.app_id IS NOT NULL
      AND (role_bindings.expires_at IS NULL OR role_bindings.expires_at > now())

    UNION

    SELECT apps.id, apps.app_id, apps.owner_org
    FROM "public"."group_members"
    INNER JOIN actor ON actor.user_id IS NOT NULL
    INNER JOIN "public"."groups" ON groups.id = group_members.group_id
    INNER JOIN "public"."role_bindings"
      ON role_bindings.principal_type = "public"."rbac_principal_group"()
      AND role_bindings.principal_id = group_members.group_id
      AND role_bindings.scope_type = "public"."rbac_scope_app"()
      AND role_bindings.org_id = groups.org_id
    INNER JOIN "public"."apps"
      ON apps.id = role_bindings.app_id
      AND apps.owner_org = role_bindings.org_id
    WHERE group_members.user_id = actor.user_id
      AND role_bindings.app_id IS NOT NULL
      AND (role_bindings.expires_at IS NULL OR role_bindings.expires_at > now())
  ),
  manager_apps AS (
    SELECT DISTINCT candidate_apps.id, candidate_apps.app_id, candidate_apps.owner_org
    FROM candidate_apps
    INNER JOIN actor ON actor.user_id IS NOT NULL
    WHERE "public"."rbac_check_permission_direct"(
      "public"."rbac_perm_app_update_user_roles"(),
      actor.user_id,
      candidate_apps.owner_org,
      candidate_apps.app_id,
      NULL::bigint,
      NULL::text
    )
  ),
  member_apps AS (
    SELECT DISTINCT candidate_apps.id
    FROM candidate_apps
    INNER JOIN actor ON actor.user_id IS NOT NULL
    WHERE EXISTS (
      SELECT 1
      FROM "public"."role_bindings"
      WHERE role_bindings.principal_type = "public"."rbac_principal_user"()
        AND role_bindings.principal_id = actor.user_id
        AND role_bindings.scope_type = "public"."rbac_scope_app"()
        AND role_bindings.app_id = candidate_apps.id
        AND (role_bindings.expires_at IS NULL OR role_bindings.expires_at > now())
    )
      OR EXISTS (
        SELECT 1
        FROM "public"."group_members"
        INNER JOIN "public"."groups" ON groups.id = group_members.group_id
        INNER JOIN "public"."role_bindings"
          ON role_bindings.principal_type = "public"."rbac_principal_group"()
          AND role_bindings.principal_id = group_members.group_id
          AND role_bindings.scope_type = "public"."rbac_scope_app"()
          AND role_bindings.org_id = groups.org_id
        WHERE group_members.user_id = actor.user_id
          AND role_bindings.app_id = candidate_apps.id
          AND (role_bindings.expires_at IS NULL OR role_bindings.expires_at > now())
      )
  ),
  manager_channels AS (
    SELECT DISTINCT channels.rbac_id AS channel_id
    FROM "public"."channels"
    INNER JOIN manager_apps ON manager_apps.app_id = channels.app_id
    WHERE channels.rbac_id IS NOT NULL
  ),
  -- One branch per visibility rule, so each can use its own index. A binding can
  -- match several rules: the DISTINCT below removes the duplicates.
  visible_bindings AS (
    SELECT role_bindings.id
    FROM "public"."role_bindings"
    WHERE role_bindings.org_id IN (SELECT admin_orgs.org_id FROM admin_orgs)

    UNION ALL

    SELECT role_bindings.id
    FROM "public"."role_bindings"
    WHERE role_bindings.scope_type = "public"."rbac_scope_app"()
      AND role_bindings.app_id IN (SELECT manager_apps.id FROM manager_apps)

    UNION ALL

    SELECT role_bindings.id
    FROM "public"."role_bindings"
    WHERE role_bindings.scope_type = "public"."rbac_scope_app"()
      AND role_bindings.app_id IN (SELECT member_apps.id FROM member_apps)

    UNION ALL

    SELECT role_bindings.id
    FROM "public"."role_bindings"
    WHERE role_bindings.scope_type = "public"."rbac_scope_channel"()
      AND role_bindings.channel_id IN (SELECT manager_channels.channel_id FROM manager_channels)
  )
  SELECT COALESCE(array_agg(DISTINCT visible_bindings.id), '{}'::uuid[])
  FROM visible_bindings
$$;
