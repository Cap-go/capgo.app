-- Role bindings written directly through PostgREST (authenticated or capgkey
-- requests) only had a priority rank check in prevent_role_binding_priority_escalation.
-- An org_admin could therefore bind any principal to a role ranked at or below
-- its own even when that role carries permissions org_admin does not hold
-- (org_billing_admin carries org.update_billing).
--
-- This adds the same permission containment rule the API enforces
-- (utils/queries/rbac/check_caller_missing_role_permission.sql): the request
-- principal must hold every permission of the target role, including roles it
-- inherits through role_hierarchy, at the binding scope. All permission
-- prefixes are covered (org, app, channel, bundle, platform). The only
-- exemption is the baseline org_member permission set, so apikey_manager keeps
-- minting org_member keys. That set is pinned by
-- supabase/tests/123_test_role_binding_permission_containment.sql.
--
-- Internal roles (postgres, service_role, the backend connection), org
-- creation bootstrap, accepted invitations and channel_preview bindings keep
-- the exemptions they already had: the new check sits after them, next to the
-- existing rank check.

DROP FUNCTION IF EXISTS public.assert_request_principal_holds_role_permissions(uuid, uuid, uuid, uuid);

CREATE OR REPLACE FUNCTION public.assert_request_principal_holds_role_permissions(
  p_role_id uuid,
  p_org_id uuid,
  p_app_id uuid,
  p_channel_rbac_id uuid,
  p_bundle_id bigint DEFAULT NULL
) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $fn$
DECLARE
  v_public_app_id character varying;
  v_legacy_channel_id bigint;
  v_missing_permission text;
BEGIN
  -- A scope that does not belong to the org (or a channel outside its app) is
  -- not resolved here: the row level security policies and the scope
  -- ownership checks reject those rows with their own error.
  IF p_bundle_id IS NOT NULL THEN
    IF p_app_id IS NULL OR p_org_id IS NULL THEN
      RETURN;
    END IF;

    SELECT apps.app_id
    INTO v_public_app_id
    FROM public.apps
    INNER JOIN public.app_versions
      ON app_versions.app_id = apps.app_id
    WHERE apps.id = p_app_id
      AND apps.owner_org = p_org_id
      AND app_versions.id = p_bundle_id
    LIMIT 1;

    IF v_public_app_id IS NULL THEN
      RETURN;
    END IF;
  ELSIF p_app_id IS NOT NULL THEN
    SELECT apps.app_id
    INTO v_public_app_id
    FROM public.apps
    WHERE apps.id = p_app_id
      AND apps.owner_org = p_org_id
    LIMIT 1;

    IF v_public_app_id IS NULL THEN
      RETURN;
    END IF;
  END IF;

  IF p_channel_rbac_id IS NOT NULL THEN
    SELECT channels.id
    INTO v_legacy_channel_id
    FROM public.channels
    WHERE channels.rbac_id = p_channel_rbac_id
      AND channels.owner_org = p_org_id
      AND (v_public_app_id IS NULL OR channels.app_id = v_public_app_id)
    LIMIT 1;

    IF v_legacy_channel_id IS NULL THEN
      RETURN;
    END IF;
  END IF;

  -- Same traversal as rbac_has_permission: a child role is inherited only when
  -- its scope matches the scope of the role being granted.
  WITH RECURSIVE target_roles AS (
    SELECT roles.id AS role_id, roles.scope_type
    FROM public.roles
    WHERE roles.id = p_role_id

    UNION

    SELECT role_hierarchy.child_role_id, target_roles.scope_type
    FROM target_roles
    INNER JOIN public.role_hierarchy
      ON role_hierarchy.parent_role_id = target_roles.role_id
    INNER JOIN public.roles AS child_role
      ON child_role.id = role_hierarchy.child_role_id
      AND child_role.scope_type = target_roles.scope_type
  )
  SELECT permissions.key
  INTO v_missing_permission
  FROM target_roles
  INNER JOIN public.role_permissions
    ON role_permissions.role_id = target_roles.role_id
  INNER JOIN public.permissions
    ON permissions.id = role_permissions.permission_id
  WHERE NOT EXISTS (
      SELECT 1
      FROM public.role_permissions AS baseline_permission
      INNER JOIN public.roles AS baseline_role
        ON baseline_role.id = baseline_permission.role_id
      WHERE baseline_role.name = public.rbac_role_org_member()
        AND baseline_permission.permission_id = permissions.id
    )
    AND NOT public.rbac_check_permission_request(
      permissions.key,
      p_org_id,
      v_public_app_id,
      v_legacy_channel_id
    )
  LIMIT 1;

  IF v_missing_permission IS NOT NULL THEN
    PERFORM public.pg_log(
      'deny: ROLE_BINDING_PERMISSION_NOT_HELD',
      pg_catalog.jsonb_build_object('org_id', p_org_id, 'role_id', p_role_id, 'permission', v_missing_permission)
    );
    RAISE EXCEPTION 'Cannot assign a role whose permissions exceed your own'
      USING ERRCODE = '42501';
  END IF;
END;
$fn$;

ALTER FUNCTION public.assert_request_principal_holds_role_permissions(uuid, uuid, uuid, uuid, bigint) OWNER TO postgres;

-- Internal helper: only the trigger below calls it.
REVOKE ALL ON FUNCTION public.assert_request_principal_holds_role_permissions(uuid, uuid, uuid, uuid, bigint) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.assert_request_principal_holds_role_permissions(uuid, uuid, uuid, uuid, bigint) FROM anon;
REVOKE ALL ON FUNCTION public.assert_request_principal_holds_role_permissions(uuid, uuid, uuid, uuid, bigint) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.assert_request_principal_holds_role_permissions(uuid, uuid, uuid, uuid, bigint) TO service_role;

CREATE OR REPLACE FUNCTION public.prevent_role_binding_priority_escalation() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_old_role_priority integer;
  v_new_role_priority integer;
  v_actor_id uuid;
BEGIN
  IF TG_OP = 'DELETE' THEN
    PERFORM public.lock_rbac_orgs(OLD.org_id);
  ELSIF TG_OP = 'INSERT' THEN
    PERFORM public.lock_rbac_orgs(NEW.org_id);
  ELSE
    PERFORM public.lock_rbac_orgs(OLD.org_id, NEW.org_id);
  END IF;

  IF (TG_OP = 'DELETE' AND public.is_org_delete_cascade(OLD.org_id))
    OR (TG_OP = 'INSERT' AND public.is_org_delete_cascade(NEW.org_id))
    OR (TG_OP = 'UPDATE' AND (public.is_org_delete_cascade(OLD.org_id) OR public.is_org_delete_cascade(NEW.org_id)))
  THEN
    IF TG_OP = 'DELETE' THEN
      RETURN OLD;
    END IF;
    RETURN NEW;
  END IF;

  IF TG_OP = 'DELETE' THEN
    IF NOT (
      (
        OLD.principal_type = public.rbac_principal_user()
        AND public.is_nested_self_org_departure_cleanup(OLD.org_id, OLD.principal_id)
      )
      OR (
        OLD.principal_type = public.rbac_principal_apikey()
        AND EXISTS (
          SELECT 1
          FROM public.apikeys
          WHERE apikeys.rbac_id = OLD.principal_id
            AND public.is_nested_self_org_departure_cleanup(OLD.org_id, apikeys.user_id)
        )
      )
    ) THEN
      PERFORM public.assert_effective_super_admin_binding_removal(OLD.id, 'CANNOT_DELETE_LAST_SUPER_ADMIN_BINDING');
    END IF;
  ELSIF TG_OP = 'UPDATE'
    AND NOT (
      NEW.org_id IS NOT DISTINCT FROM OLD.org_id
      AND NEW.principal_type IS NOT DISTINCT FROM OLD.principal_type
      AND NEW.principal_id IS NOT DISTINCT FROM OLD.principal_id
      AND public.is_active_org_super_admin_binding(
        NEW.role_id,
        NEW.scope_type,
        NEW.principal_type,
        NEW.org_id,
        NEW.expires_at
      )
    )
  THEN
    PERFORM public.assert_effective_super_admin_binding_removal(OLD.id, 'CANNOT_DEMOTE_LAST_SUPER_ADMIN_BINDING');
  END IF;

  -- A future expiry removes this binding. Keep another non-expiring effective
  -- administrator so a chain of scheduled expirations cannot orphan the org.
  IF TG_OP = 'UPDATE'
    AND NEW.expires_at IS NOT NULL
    AND NEW.expires_at IS DISTINCT FROM OLD.expires_at
    AND public.is_active_org_super_admin_binding(
      OLD.role_id,
      OLD.scope_type,
      OLD.principal_type,
      OLD.org_id,
      OLD.expires_at
    )
    AND public.is_active_org_super_admin_binding(
      NEW.role_id,
      NEW.scope_type,
      NEW.principal_type,
      NEW.org_id,
      NEW.expires_at
    )
    AND NOT public.has_effective_non_expiring_org_super_admin_after_removal(
      NEW.org_id,
      OLD.id
    )
  THEN
    RAISE EXCEPTION 'CANNOT_DEMOTE_LAST_SUPER_ADMIN_BINDING'
      USING HINT = 'At least one effective active organization super admin must remain after this binding expires.';
  END IF;

  IF public.is_internal_request_role(public.current_request_role()) THEN
    IF TG_OP = 'DELETE' THEN
      RETURN OLD;
    END IF;
    RETURN NEW;
  END IF;

  v_actor_id := auth.uid();

  -- Invitees may clear their own pending invite bindings and insert the accepted
  -- binding for the same invited role while the org_users invite is still pending.
  IF TG_OP = 'DELETE'
    AND v_actor_id IS NOT NULL
    AND OLD.principal_type = public.rbac_principal_user()
    AND OLD.principal_id = v_actor_id
    AND OLD.scope_type = public.rbac_scope_org()
    AND (
      OLD.reason IN ('Pending invitation', 'Invited via invite_user_to_org_rbac')
      OR EXISTS (
        SELECT 1
        FROM public.org_users
        WHERE org_users.user_id = v_actor_id
          AND org_users.org_id = OLD.org_id
          AND org_users.is_invite IS TRUE
      )
    )
  THEN
    RETURN OLD;
  END IF;

  IF TG_OP = 'INSERT'
    AND v_actor_id IS NOT NULL
    AND NEW.principal_type = public.rbac_principal_user()
    AND NEW.principal_id = v_actor_id
    AND NEW.scope_type = public.rbac_scope_org()
    AND NEW.reason = 'Accepted invitation'
    AND NEW.app_id IS NULL
    AND NEW.bundle_id IS NULL
    AND NEW.channel_id IS NULL
    AND EXISTS (
      SELECT 1
      FROM public.org_users
      JOIN public.roles
        ON roles.name = org_users.rbac_role_name
        AND roles.scope_type = public.rbac_scope_org()
      WHERE org_users.user_id = v_actor_id
        AND org_users.org_id = NEW.org_id
        AND org_users.is_invite IS TRUE
        AND roles.id = NEW.role_id
    )
  THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'DELETE'
    AND (
      (
        OLD.principal_type = public.rbac_principal_user()
        AND public.is_nested_self_org_departure_cleanup(OLD.org_id, OLD.principal_id)
      )
      OR (
        OLD.principal_type = public.rbac_principal_apikey()
        AND EXISTS (
          SELECT 1
          FROM public.apikeys
          WHERE apikeys.rbac_id = OLD.principal_id
            AND public.is_nested_self_org_departure_cleanup(OLD.org_id, apikeys.user_id)
        )
      )
    )
  THEN
    RETURN OLD;
  END IF;

  IF TG_OP <> 'DELETE'
    AND pg_trigger_depth() > 1
    AND current_setting('capgo.org_creation_bootstrap_org_id', true) = NEW.org_id::text
    AND NEW.principal_type = public.rbac_principal_user()
    AND NEW.scope_type = public.rbac_scope_org()
    AND NEW.principal_id = NEW.granted_by
    AND NEW.app_id IS NULL
    AND NEW.bundle_id IS NULL
    AND NEW.channel_id IS NULL
    AND EXISTS (
      SELECT 1
      FROM public.orgs
      WHERE orgs.id = NEW.org_id
        AND orgs.created_by = NEW.principal_id
    )
    AND EXISTS (
      SELECT 1
      FROM public.roles
      WHERE roles.id = NEW.role_id
        AND roles.scope_type = public.rbac_scope_org()
        AND roles.name = public.rbac_role_org_super_admin()
    )
  THEN
    RETURN NEW;
  END IF;

  -- The channel insert trigger is the sole creator of this non-assignable role.
  -- validate_channel_preview_role_binding fires after this guard and checks the
  -- exact active parent, key, organization, app, and channel scope.
  IF TG_OP = 'INSERT'
    AND pg_trigger_depth() > 1
    AND NEW.principal_type = public.rbac_principal_apikey()
    AND NEW.scope_type = public.rbac_scope_channel()
    AND NEW.is_direct IS FALSE
    AND NEW.parent_binding_id IS NOT NULL
    AND EXISTS (
      SELECT 1
      FROM public.roles
      WHERE roles.id = NEW.role_id
        AND roles.scope_type = public.rbac_scope_channel()
        AND roles.name = 'channel_preview'
        AND roles.is_assignable IS FALSE
    )
  THEN
    RETURN NEW;
  END IF;

  IF TG_OP <> 'INSERT' THEN
    SELECT roles.priority_rank
    INTO v_old_role_priority
    FROM public.roles
    WHERE roles.id = OLD.role_id
      AND roles.scope_type = OLD.scope_type
    LIMIT 1;

    PERFORM public.assert_request_principal_rank(
      OLD.org_id,
      v_old_role_priority,
      'role_binding_old'
    );
  END IF;

  IF TG_OP <> 'DELETE' THEN
    SELECT roles.priority_rank
    INTO v_new_role_priority
    FROM public.roles
    WHERE roles.id = NEW.role_id
      AND roles.scope_type = NEW.scope_type
      AND roles.is_assignable IS TRUE
    LIMIT 1;

    IF v_new_role_priority IS NULL THEN
      PERFORM public.pg_log(
        'deny: ROLE_BINDING_ROLE_UNKNOWN',
        pg_catalog.jsonb_build_object('org_id', NEW.org_id, 'role_id', NEW.role_id)
      );
      RAISE EXCEPTION 'Admins cannot assign this role!';
    END IF;

    PERFORM public.assert_request_principal_rank(
      NEW.org_id,
      v_new_role_priority,
      'role_binding_new'
    );

    -- Invitation acceptance trusts granted_by as the inviter, so a pending
    -- invitation binding can only be attributed to the requesting user: the
    -- authenticated user when there is one, otherwise the owner of the request
    -- API key. It is never attributed to someone else.
    -- A change of recipient, organization, scope or role is a new sponsorship, so
    -- it must be recorded against the requesting user too; only an unrelated
    -- change keeps the previous sponsor.
    IF NEW.principal_type = public.rbac_principal_user()
      AND NEW.scope_type = public.rbac_scope_org()
      AND NEW.reason IN ('Pending invitation', 'Invited via invite_user_to_org_rbac')
      AND NEW.granted_by IS NOT NULL
      AND (
        TG_OP = 'INSERT'
        OR NEW.granted_by IS DISTINCT FROM OLD.granted_by
        OR NEW.reason IS DISTINCT FROM OLD.reason
        OR NEW.principal_type IS DISTINCT FROM OLD.principal_type
        OR NEW.principal_id IS DISTINCT FROM OLD.principal_id
        OR NEW.org_id IS DISTINCT FROM OLD.org_id
        OR NEW.scope_type IS DISTINCT FROM OLD.scope_type
        OR NEW.role_id IS DISTINCT FROM OLD.role_id
      )
      AND NEW.granted_by IS DISTINCT FROM COALESCE(
        v_actor_id,
        (
          SELECT request_key.user_id
          FROM public.find_apikey_by_value(public.get_apikey_header()) AS request_key
          WHERE public.get_apikey_header() IS NOT NULL
          LIMIT 1
        )
      )
    THEN
      PERFORM public.pg_log(
        'deny: ROLE_BINDING_INVITATION_GRANTOR_MISMATCH',
        pg_catalog.jsonb_build_object('org_id', NEW.org_id, 'granted_by', NEW.granted_by)
      );
      RAISE EXCEPTION 'Cannot attribute an invitation to another user'
        USING ERRCODE = '42501';
    END IF;

    -- Rank alone is not enough: the caller must also hold every permission the
    -- role grants at this scope (same rule as the API). Updates that keep the
    -- role and the target unchanged are not rechecked, except when expires_at
    -- moves later or is cleared, which extends or reactivates the binding, and
    -- when a pending invitation changes grantor, and when a binding becomes a
    -- pending invitation, since acceptance then grants its role on the sponsor's
    -- behalf. Unrelated edits to an invitation that was already pending are not
    -- rechecked.
    -- Shortening the lifetime stays allowed without a recheck.
    IF TG_OP = 'INSERT' THEN
      PERFORM public.assert_request_principal_holds_role_permissions(
        NEW.role_id, NEW.org_id, NEW.app_id, NEW.channel_id, NEW.bundle_id
      );
    ELSIF NEW.role_id IS DISTINCT FROM OLD.role_id
      OR NEW.scope_type IS DISTINCT FROM OLD.scope_type
      OR NEW.org_id IS DISTINCT FROM OLD.org_id
      OR NEW.app_id IS DISTINCT FROM OLD.app_id
      OR NEW.channel_id IS DISTINCT FROM OLD.channel_id
      OR NEW.bundle_id IS DISTINCT FROM OLD.bundle_id
      OR NEW.principal_type IS DISTINCT FROM OLD.principal_type
      OR NEW.principal_id IS DISTINCT FROM OLD.principal_id
      OR (
        NEW.reason IN ('Pending invitation', 'Invited via invite_user_to_org_rbac')
        AND NEW.granted_by IS DISTINCT FROM OLD.granted_by
      )
      OR (
        NEW.reason IN ('Pending invitation', 'Invited via invite_user_to_org_rbac')
        AND NOT COALESCE(OLD.reason IN ('Pending invitation', 'Invited via invite_user_to_org_rbac'), false)
      )
      OR (
        NEW.expires_at IS DISTINCT FROM OLD.expires_at
        AND (
          NEW.expires_at IS NULL
          OR (OLD.expires_at IS NOT NULL AND NEW.expires_at > OLD.expires_at)
        )
      )
    THEN
      PERFORM public.assert_request_principal_holds_role_permissions(
        NEW.role_id, NEW.org_id, NEW.app_id, NEW.channel_id, NEW.bundle_id
      );
    END IF;
  END IF;

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;


-- Invitations are not covered by the trigger above when they are written by the
-- backend or accepted by the invitee, so the same containment rule is applied at
-- the two remaining decision points:
--   * acceptance (assert_principal_can_grant_org_role): the inviter must still
--     hold every permission of the invited role, not only its rank;
--   * update_tmp_invite_role_rbac: the request principal must hold every
--     permission of the new role, like the pending org_users invite update that
--     goes through the role_bindings trigger.
-- Internal request roles keep skipping the request-principal check in
-- update_tmp_invite_role_rbac; acceptance has no internal bypass for the rank
-- check today, so none is added for the permission check either.

CREATE OR REPLACE FUNCTION public.user_holds_org_role_permissions(
  p_org_id uuid,
  p_user_id uuid,
  p_role_id uuid
) RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $fn$
DECLARE
  v_missing_permission text;
BEGIN
  IF p_org_id IS NULL OR p_user_id IS NULL OR p_role_id IS NULL THEN
    RETURN false;
  END IF;

  -- Same traversal as rbac_has_permission: a child role is inherited only when
  -- its scope matches the scope of the role being granted.
  WITH RECURSIVE target_roles AS (
    SELECT roles.id AS role_id, roles.scope_type
    FROM public.roles
    WHERE roles.id = p_role_id

    UNION

    SELECT role_hierarchy.child_role_id, target_roles.scope_type
    FROM target_roles
    INNER JOIN public.role_hierarchy
      ON role_hierarchy.parent_role_id = target_roles.role_id
    INNER JOIN public.roles AS child_role
      ON child_role.id = role_hierarchy.child_role_id
      AND child_role.scope_type = target_roles.scope_type
  )
  SELECT permissions.key
  INTO v_missing_permission
  FROM target_roles
  INNER JOIN public.role_permissions
    ON role_permissions.role_id = target_roles.role_id
  INNER JOIN public.permissions
    ON permissions.id = role_permissions.permission_id
  WHERE NOT EXISTS (
      SELECT 1
      FROM public.role_permissions AS baseline_permission
      INNER JOIN public.roles AS baseline_role
        ON baseline_role.id = baseline_permission.role_id
      WHERE baseline_role.name = public.rbac_role_org_member()
        AND baseline_permission.permission_id = permissions.id
    )
    AND NOT public.rbac_has_permission(
      public.rbac_principal_user(),
      p_user_id,
      permissions.key,
      p_org_id,
      NULL::character varying,
      NULL::bigint
    )
  LIMIT 1;

  RETURN v_missing_permission IS NULL;
END;
$fn$;

ALTER FUNCTION public.user_holds_org_role_permissions(uuid, uuid, uuid) OWNER TO postgres;

-- Internal helper: only assert_principal_can_grant_org_role calls it.
REVOKE ALL ON FUNCTION public.user_holds_org_role_permissions(uuid, uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.user_holds_org_role_permissions(uuid, uuid, uuid) FROM anon;
REVOKE ALL ON FUNCTION public.user_holds_org_role_permissions(uuid, uuid, uuid) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.user_holds_org_role_permissions(uuid, uuid, uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.assert_principal_can_grant_org_role(p_org_id uuid, p_principal_id uuid, p_role_name text, p_mutation text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_target_role_id uuid;
  v_target_priority integer;
  v_caller_priority integer;
BEGIN
  IF p_org_id IS NULL OR p_principal_id IS NULL OR p_role_name IS NULL THEN
    PERFORM public.pg_log(
      'deny: RBAC_INVITE_GRANT_UNKNOWN_TARGET',
      pg_catalog.jsonb_build_object(
        'org_id', p_org_id,
        'principal_id', p_principal_id,
        'mutation', p_mutation
      )
    );
    RAISE EXCEPTION 'Admins cannot elevate privileges!';
  END IF;

  SELECT roles.id, roles.priority_rank
  INTO v_target_role_id, v_target_priority
  FROM public.roles
  WHERE roles.name = p_role_name
    AND roles.scope_type = public.rbac_scope_org()
    AND roles.is_assignable IS TRUE
  LIMIT 1;

  IF v_target_priority IS NULL THEN
    PERFORM public.pg_log(
      'deny: RBAC_INVITE_GRANT_UNKNOWN_ROLE',
      pg_catalog.jsonb_build_object(
        'org_id', p_org_id,
        'principal_id', p_principal_id,
        'role_name', p_role_name,
        'mutation', p_mutation
      )
    );
    RAISE EXCEPTION 'Admins cannot elevate privileges!';
  END IF;

  v_caller_priority := public.principal_max_role_priority(
    p_org_id,
    public.rbac_principal_user(),
    p_principal_id
  );

  IF v_caller_priority IS NULL OR v_caller_priority < v_target_priority THEN
    PERFORM public.pg_log(
      'deny: RBAC_INVITE_GRANT_PRIORITY_ESCALATION',
      pg_catalog.jsonb_build_object(
        'org_id', p_org_id,
        'principal_id', p_principal_id,
        'mutation', p_mutation,
        'caller_max_priority', v_caller_priority,
        'target_role_priority', v_target_priority
      )
    );
    RAISE EXCEPTION 'Admins cannot elevate privileges!';
  END IF;

  -- Rank alone is not enough: the granting principal must still hold every
  -- permission of the role, checked now (at acceptance), not when it was invited.
  IF NOT public.user_holds_org_role_permissions(p_org_id, p_principal_id, v_target_role_id) THEN
    PERFORM public.pg_log(
      'deny: RBAC_INVITE_GRANT_PERMISSION_NOT_HELD',
      pg_catalog.jsonb_build_object(
        'org_id', p_org_id,
        'principal_id', p_principal_id,
        'mutation', p_mutation,
        'target_role_id', v_target_role_id
      )
    );
    RAISE EXCEPTION 'Admins cannot elevate privileges!';
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.update_tmp_invite_role_rbac(p_org_id uuid, p_email text, p_new_role_name text) RETURNS text
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  role_id uuid;
  role_priority integer;
  v_changes_invite boolean;
BEGIN
  PERFORM public.lock_rbac_orgs(p_org_id);

  SELECT r.id, r.priority_rank
  INTO role_id, role_priority
  FROM public.roles r
  WHERE r.name = p_new_role_name
    AND r.scope_type = public.rbac_scope_org()
    AND r.is_assignable = true
  LIMIT 1;

  IF role_id IS NULL THEN
    RAISE EXCEPTION 'ROLE_NOT_FOUND';
  END IF;

  IF p_new_role_name = public.rbac_role_org_super_admin() THEN
    IF NOT public.rbac_check_permission_request(
      public.rbac_perm_org_update_user_roles(),
      p_org_id,
      NULL::character varying,
      NULL::bigint
    ) THEN
      RAISE EXCEPTION 'NO_PERMISSION_TO_UPDATE_ROLES';
    END IF;
  ELSE
    IF NOT public.rbac_check_permission_request(
      public.rbac_perm_org_invite_user(),
      p_org_id,
      NULL::character varying,
      NULL::bigint
    ) THEN
      RAISE EXCEPTION 'NO_PERMISSION_TO_UPDATE_ROLES';
    END IF;
  END IF;

  PERFORM public.assert_request_principal_rank(
    p_org_id,
    role_priority,
    'tmp_invite_role_update'
  );

  -- Saving the role the invite already has changes nothing, so it keeps its
  -- sponsor and is not rechecked. A real role change, or a save that repairs a
  -- missing sponsor, must be covered by the saving user's permissions. The
  -- invite rows are locked first so the decision matches the rows written.
  PERFORM 1
  FROM public.tmp_users
  WHERE tmp_users.org_id = p_org_id
    AND tmp_users.email = p_email
    AND tmp_users.cancelled_at IS NULL
  FOR UPDATE;

  SELECT EXISTS (
    SELECT 1
    FROM public.tmp_users
    WHERE tmp_users.org_id = p_org_id
      AND tmp_users.email = p_email
      AND tmp_users.cancelled_at IS NULL
      AND (
        tmp_users.rbac_role_name IS DISTINCT FROM p_new_role_name
        OR tmp_users.invited_by_user_id IS NULL
      )
  )
  INTO v_changes_invite;

  IF v_changes_invite AND NOT public.is_internal_request_role(public.current_request_role()) THEN
    PERFORM public.assert_request_principal_holds_role_permissions(
      role_id, p_org_id, NULL::uuid, NULL::uuid, NULL::bigint
    );
  END IF;

  UPDATE public.tmp_users
  SET rbac_role_name = p_new_role_name,
      invited_by_user_id = CASE
        WHEN rbac_role_name IS DISTINCT FROM p_new_role_name OR invited_by_user_id IS NULL
          THEN COALESCE(public.request_actor_user_id(), invited_by_user_id)
        ELSE invited_by_user_id
      END,
      updated_at = now()
  WHERE org_id = p_org_id
    AND email = p_email
    AND cancelled_at IS NULL;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'NO_INVITATION';
  END IF;

  RETURN 'OK';
END;
$$;


-- A save that keeps the invited role must not move the invitation to the saving
-- user: acceptance checks granted_by as the inviter. The grantor changes only
-- when the role changes, which the role_bindings trigger rechecks against the
-- saving user.
CREATE OR REPLACE FUNCTION public.update_org_invite_role_rbac(p_org_id uuid, p_user_id uuid, p_new_role_name text) RETURNS text
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_role_id uuid;
  v_role_priority integer;
BEGIN
  PERFORM public.lock_rbac_orgs(p_org_id);

  SELECT r.id, r.priority_rank
  INTO v_role_id, v_role_priority
  FROM public.roles r
  WHERE r.name = p_new_role_name
    AND r.scope_type = public.rbac_scope_org()
    AND r.is_assignable = true
  LIMIT 1;

  IF v_role_id IS NULL THEN
    RAISE EXCEPTION 'ROLE_NOT_FOUND';
  END IF;

  IF p_new_role_name = public.rbac_role_org_super_admin() THEN
    IF NOT public.rbac_check_permission_request(
      public.rbac_perm_org_update_user_roles(),
      p_org_id,
      NULL::character varying,
      NULL::bigint
    ) THEN
      RAISE EXCEPTION 'NO_PERMISSION_TO_UPDATE_ROLES';
    END IF;
  ELSE
    IF NOT public.rbac_check_permission_request(
      public.rbac_perm_org_invite_user(),
      p_org_id,
      NULL::character varying,
      NULL::bigint
    ) THEN
      RAISE EXCEPTION 'NO_PERMISSION_TO_UPDATE_ROLES';
    END IF;
  END IF;

  PERFORM public.assert_request_principal_rank(
    p_org_id,
    v_role_priority,
    'org_invite_role_update'
  );

  UPDATE public.org_users
  SET rbac_role_name = p_new_role_name,
      updated_at = now()
  WHERE org_id = p_org_id
    AND user_id = p_user_id
    AND is_invite IS TRUE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'NO_INVITATION';
  END IF;

  UPDATE public.role_bindings rb
  SET granted_by = CASE
        WHEN rb.role_id IS DISTINCT FROM v_role_id
          THEN COALESCE(public.request_actor_user_id(), rb.granted_by)
        ELSE rb.granted_by
      END,
      role_id = v_role_id
  WHERE rb.principal_type = public.rbac_principal_user()
    AND rb.principal_id = p_user_id
    AND rb.org_id = p_org_id
    AND rb.scope_type = public.rbac_scope_org()
    AND rb.reason IN ('Pending invitation', 'Invited via invite_user_to_org_rbac');

  -- Without a pending binding the org_users change would leave the two records
  -- out of sync, so it is rolled back instead of reported as saved.
  IF NOT FOUND THEN
    RAISE EXCEPTION 'NO_INVITATION';
  END IF;

  RETURN 'OK';
END;
$$;


-- invite_user_to_org_rbac records the same sponsor that the role_bindings
-- trigger accepts for a pending invitation, and refuses a sponsor that does not
-- hold every permission of the invited role, as acceptance would.
CREATE OR REPLACE FUNCTION public.invite_user_to_org_rbac(email character varying, org_id uuid, role_name text) RETURNS character varying
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  org record;
  invited_user record;
  current_record record;
  current_tmp_user record;
  role_id uuid;
  role_priority integer;
  caller_max_priority integer := 0;
  api_key_text text;
  api_key_row public.apikeys%ROWTYPE;
  v_granted_by uuid;
  v_principal_type text;
  v_principal_id uuid;
BEGIN
  -- FOR KEY SHARE keeps the organization row from being deleted before the
  -- organization lock below is taken, so this lookup cannot deadlock with an
  -- organization delete.
  SELECT * INTO org FROM public.orgs WHERE public.orgs.id = invite_user_to_org_rbac.org_id
  FOR KEY SHARE;
  IF org IS NULL THEN
    RETURN 'NO_ORG';
  END IF;

  -- Same organization lock as role-binding writes, so the sponsor check below
  -- and the inserts see one consistent set of bindings.
  PERFORM public.lock_rbac_orgs(invite_user_to_org_rbac.org_id);

  SELECT r.id, r.priority_rank INTO role_id, role_priority
  FROM public.roles r
  WHERE r.name = invite_user_to_org_rbac.role_name
    AND r.scope_type = public.rbac_scope_org()
    AND r.is_assignable = true
  LIMIT 1;

  IF role_id IS NULL THEN
    RETURN 'ROLE_NOT_FOUND';
  END IF;

  SELECT public.get_apikey_header() INTO api_key_text;
  IF api_key_text IS NOT NULL AND auth.uid() IS NULL THEN
    SELECT * INTO api_key_row FROM public.find_apikey_by_value(api_key_text) LIMIT 1;
  END IF;

  IF auth.uid() IS NOT NULL THEN
    v_granted_by := auth.uid();
    v_principal_type := public.rbac_principal_user();
    v_principal_id := auth.uid();
  ELSIF api_key_text IS NOT NULL THEN
  -- Same sponsor as the role_bindings trigger: the owner of the request API key.
    v_granted_by := api_key_row.user_id;
    v_principal_type := public.rbac_principal_apikey();
    v_principal_id := api_key_row.rbac_id;
  ELSE
    v_granted_by := auth.uid();
    v_principal_type := public.rbac_principal_user();
    v_principal_id := auth.uid();
  END IF;

  IF invite_user_to_org_rbac.role_name = public.rbac_role_org_super_admin() THEN
    IF NOT public.rbac_check_permission_direct(public.rbac_perm_org_update_user_roles(), auth.uid(), invite_user_to_org_rbac.org_id, NULL, NULL, api_key_text) THEN
      RETURN 'NO_RIGHTS';
    END IF;
  ELSE
    IF NOT public.rbac_check_permission_direct(public.rbac_perm_org_invite_user(), auth.uid(), invite_user_to_org_rbac.org_id, NULL, NULL, api_key_text) THEN
      RETURN 'NO_RIGHTS';
    END IF;
  END IF;

  IF v_principal_id IS NULL THEN
    RETURN 'NO_RIGHTS';
  END IF;

  SELECT COALESCE(MAX(r.priority_rank), 0) INTO caller_max_priority
  FROM public.role_bindings rb
  JOIN public.roles r
    ON r.id = rb.role_id
    AND r.scope_type = rb.scope_type
  WHERE rb.principal_type = v_principal_type
    AND rb.principal_id = v_principal_id
    AND rb.org_id = invite_user_to_org_rbac.org_id
    AND (rb.expires_at IS NULL OR rb.expires_at > now());

  IF caller_max_priority < role_priority THEN
    RETURN 'NO_RIGHTS';
  END IF;

  -- An API key must also hold every permission of the invited role itself, not
  -- only the invite permission and the rank (same traversal and org_member
  -- baseline exemption as assert_request_principal_holds_role_permissions).
  -- Checked under the organization lock, before anything is written.
  IF auth.uid() IS NULL AND api_key_text IS NOT NULL AND EXISTS (
    WITH RECURSIVE target_roles AS (
      SELECT target_role.id AS target_role_id, target_role.scope_type AS target_scope
      FROM public.roles AS target_role
      WHERE target_role.id = role_id

      UNION

      SELECT role_hierarchy.child_role_id, target_roles.target_scope
      FROM target_roles
      INNER JOIN public.role_hierarchy
        ON role_hierarchy.parent_role_id = target_roles.target_role_id
      INNER JOIN public.roles AS child_role
        ON child_role.id = role_hierarchy.child_role_id
        AND child_role.scope_type = target_roles.target_scope
    )
    SELECT 1
    FROM target_roles
    INNER JOIN public.role_permissions
      ON role_permissions.role_id = target_roles.target_role_id
    INNER JOIN public.permissions
      ON permissions.id = role_permissions.permission_id
    WHERE NOT EXISTS (
        SELECT 1
        FROM public.role_permissions AS baseline_permission
        INNER JOIN public.roles AS baseline_role
          ON baseline_role.id = baseline_permission.role_id
        WHERE baseline_role.name = public.rbac_role_org_member()
          AND baseline_permission.permission_id = permissions.id
      )
      AND NOT public.rbac_check_permission_direct(
        permissions.key, auth.uid(), invite_user_to_org_rbac.org_id, NULL, NULL, api_key_text
      )
  ) THEN
    PERFORM public.pg_log(
      'deny: RBAC_INVITE_APIKEY_PERMISSION_NOT_HELD',
      pg_catalog.jsonb_build_object(
        'org_id', invite_user_to_org_rbac.org_id,
        'role_id', role_id
      )
    );
    RAISE EXCEPTION 'Cannot assign a role whose permissions exceed your own'
      USING ERRCODE = '42501';
  END IF;

  SELECT public.users.id INTO invited_user
  FROM public.users
  JOIN auth_cf.users AS au
    ON au.id = public.users.id
  WHERE au.email = invite_user_to_org_rbac.email
    AND au.email_confirmed_at IS NOT NULL
  LIMIT 1;

  IF invited_user IS NOT NULL THEN
    SELECT public.org_users.id INTO current_record
    FROM public.org_users
    WHERE public.org_users.user_id = invited_user.id
      AND public.org_users.org_id = invite_user_to_org_rbac.org_id;

    IF current_record IS NOT NULL THEN
      RETURN 'ALREADY_INVITED';
    ELSIF EXISTS (
      SELECT 1
      FROM public.role_bindings rb
      WHERE rb.principal_type = public.rbac_principal_user()
        AND rb.principal_id = invited_user.id
        AND rb.org_id = invite_user_to_org_rbac.org_id
        AND rb.scope_type = public.rbac_scope_org()
    ) THEN
      -- An org binding already exists (for example a binding-only pending
      -- invitation): adding an org_users invite would not match it.
      RETURN 'ALREADY_INVITED';
    ELSE
      -- Acceptance checks that the recorded sponsor holds every permission of the
      -- invited role, so the invitation is refused up front when it does not.
      IF v_principal_type <> public.rbac_principal_apikey()
        AND NOT public.user_holds_org_role_permissions(invite_user_to_org_rbac.org_id, v_granted_by, role_id) THEN
        PERFORM public.pg_log(
          'deny: RBAC_INVITE_SPONSOR_PERMISSION_NOT_HELD',
          pg_catalog.jsonb_build_object(
            'org_id', invite_user_to_org_rbac.org_id,
            'granted_by', v_granted_by,
            'role_id', role_id
          )
        );
        RAISE EXCEPTION 'Cannot assign a role whose permissions exceed your own'
          USING ERRCODE = '42501';
      END IF;

      INSERT INTO public.org_users (user_id, org_id, rbac_role_name, is_invite)
      VALUES (invited_user.id, invite_user_to_org_rbac.org_id, invite_user_to_org_rbac.role_name, true);

      INSERT INTO public.role_bindings (
        principal_type, principal_id, role_id, scope_type, org_id,
        granted_by, granted_at, expires_at, reason, is_direct
      ) VALUES (
        public.rbac_principal_user(), invited_user.id, role_id, public.rbac_scope_org(), invite_user_to_org_rbac.org_id,
        COALESCE(v_granted_by, invited_user.id), now(), now() - INTERVAL '1 second', 'Pending invitation', true
      ) ON CONFLICT DO NOTHING;

      -- Never report success for an invitation whose binding was not written.
      IF NOT FOUND THEN
        RAISE EXCEPTION 'ALREADY_INVITED';
      END IF;

      RETURN 'OK';
    END IF;
  ELSE
    SELECT * INTO current_tmp_user
    FROM public.tmp_users
    WHERE public.tmp_users.email = invite_user_to_org_rbac.email
      AND public.tmp_users.org_id = invite_user_to_org_rbac.org_id;

    IF current_tmp_user IS NOT NULL THEN
      IF current_tmp_user.cancelled_at IS NOT NULL THEN
        IF current_tmp_user.cancelled_at > (CURRENT_TIMESTAMP - INTERVAL '3 hours') THEN
          RETURN 'TOO_RECENT_INVITATION_CANCELATION';
        ELSE
          RETURN 'NO_EMAIL';
        END IF;
      ELSE
        RETURN 'ALREADY_INVITED';
      END IF;
    ELSE
      RETURN 'NO_EMAIL';
    END IF;
  END IF;
END;
$$;


-- Acceptance of an invitation by an existing account: the role comes from the
-- org_users invite row, the sponsor from the pending binding. They are written
-- together by the checked operations, so a mismatch is refused instead of being
-- granted under a sponsor who authorized a different role.
CREATE OR REPLACE FUNCTION public.accept_invitation_to_org(org_id uuid) RETURNS character varying
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    SET row_security TO 'off'
    AS $$
DECLARE
  invite public.org_users%ROWTYPE;
  invite_user_id uuid;
  invite_org_id uuid;
  role_name text;
  role_id uuid;
  v_inviter_id uuid;
  v_finalize_rows integer;
  v_binding_role text;
BEGIN
  PERFORM public.lock_rbac_orgs(accept_invitation_to_org.org_id);

  IF auth.uid() IS NOT NULL THEN
    PERFORM 1
    FROM public.users
    WHERE public.users.id = auth.uid()
    FOR UPDATE;
  END IF;

  SELECT public.org_users.*
  INTO invite
  FROM public.org_users
  WHERE public.org_users.org_id = accept_invitation_to_org.org_id
    AND public.org_users.user_id = auth.uid()
    AND public.org_users.is_invite IS TRUE
  ORDER BY public.org_users.created_at DESC NULLS LAST,
    public.org_users.id DESC
  LIMIT 1;

  IF invite.id IS NOT NULL THEN
    IF invite.rbac_role_name IS NULL THEN
      RETURN 'ROLE_NOT_FOUND';
    END IF;
    invite_user_id := invite.user_id;
    invite_org_id := invite.org_id;
    role_name := invite.rbac_role_name;

    SELECT rb.granted_by, r.name
    INTO v_inviter_id, v_binding_role
    FROM public.role_bindings rb
    JOIN public.roles r
      ON r.id = rb.role_id
      AND r.scope_type = rb.scope_type
    WHERE rb.principal_type = public.rbac_principal_user()
      AND rb.principal_id = invite_user_id
      AND rb.org_id = invite_org_id
      AND rb.scope_type = public.rbac_scope_org()
      AND rb.reason IN ('Pending invitation', 'Invited via invite_user_to_org_rbac')
    ORDER BY rb.granted_at DESC NULLS LAST
    LIMIT 1;
  ELSE
    SELECT rb.principal_id, rb.org_id, r.name, rb.granted_by
    INTO invite_user_id, invite_org_id, role_name, v_inviter_id
    FROM public.role_bindings rb
    JOIN public.roles r
      ON r.id = rb.role_id
      AND r.scope_type = rb.scope_type
    WHERE rb.principal_type = public.rbac_principal_user()
      AND rb.principal_id = auth.uid()
      AND rb.org_id = accept_invitation_to_org.org_id
      AND rb.scope_type = public.rbac_scope_org()
      AND rb.reason IN ('Pending invitation', 'Invited via invite_user_to_org_rbac')
    ORDER BY rb.granted_at DESC NULLS LAST
    LIMIT 1;

    IF invite_user_id IS NULL THEN
      RETURN 'NO_INVITE';
    END IF;
  END IF;

  IF role_name IS NULL THEN
    RETURN 'ROLE_NOT_FOUND';
  END IF;

  SELECT public.roles.id
  INTO role_id
  FROM public.roles
  WHERE public.roles.name = role_name
    AND public.roles.scope_type = public.rbac_scope_org()
    AND public.roles.is_assignable = true
  LIMIT 1;

  IF role_id IS NULL THEN
    RETURN 'ROLE_NOT_FOUND';
  END IF;

  IF v_inviter_id IS NULL THEN
    RETURN 'INVITER_NOT_FOUND';
  END IF;

  -- The sponsor recorded on the pending binding authorized the role of that
  -- binding. A different org_users role was not authorized by the sponsor.
  IF invite.id IS NOT NULL AND v_binding_role IS DISTINCT FROM role_name THEN
    PERFORM public.pg_log(
      'deny: RBAC_INVITE_ROLE_MISMATCH',
      pg_catalog.jsonb_build_object(
        'org_id', invite_org_id,
        'user_id', invite_user_id,
        'invite_role', role_name,
        'binding_role', v_binding_role
      )
    );
    RAISE EXCEPTION 'Admins cannot elevate privileges!';
  END IF;

  PERFORM public.assert_principal_can_grant_org_role(
    invite_org_id,
    v_inviter_id,
    role_name,
    'accept_invitation_to_org'
  );

  -- Keep is_invite true until after the accepted binding is inserted so the
  -- privilege guards can verify this is a real invite acceptance.
  IF invite.id IS NULL THEN
    INSERT INTO public.org_users (user_id, org_id, rbac_role_name, is_invite)
    VALUES (invite_user_id, invite_org_id, role_name, true);
  END IF;

  DELETE FROM public.role_bindings
  WHERE public.role_bindings.principal_type = public.rbac_principal_user()
    AND public.role_bindings.principal_id = invite_user_id
    AND public.role_bindings.scope_type = public.rbac_scope_org()
    AND public.role_bindings.org_id = invite_org_id;

  INSERT INTO public.role_bindings (
    principal_type,
    principal_id,
    role_id,
    scope_type,
    org_id,
    app_id,
    channel_id,
    granted_by,
    granted_at,
    reason,
    is_direct
  ) VALUES (
    public.rbac_principal_user(),
    invite_user_id,
    role_id,
    public.rbac_scope_org(),
    invite_org_id,
    NULL,
    NULL,
    v_inviter_id,
    now(),
    'Accepted invitation',
    true
  ) ON CONFLICT DO NOTHING;

  UPDATE public.org_users
  SET is_invite = false,
      rbac_role_name = role_name,
      updated_at = CURRENT_TIMESTAMP
  WHERE public.org_users.user_id = invite_user_id
    AND public.org_users.org_id = invite_org_id
    AND public.org_users.is_invite IS TRUE;

  GET DIAGNOSTICS v_finalize_rows = ROW_COUNT;
  IF v_finalize_rows = 0 THEN
    RAISE EXCEPTION 'MEMBERSHIP_NOT_FINALIZED';
  END IF;

  UPDATE public.users
  SET created_via_invite = false
  WHERE public.users.id = invite_user_id;

  RETURN 'OK';
END;
$$;

-- Serialize acceptance with invite rollbacks that lock the same public.users row.
CREATE OR REPLACE FUNCTION public.accept_tmp_user_invitation(p_invite_magic_string text, p_user_id uuid) RETURNS text
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    SET row_security TO 'off'
    AS $$
DECLARE
    v_org_id uuid;
    v_invite public.tmp_users%ROWTYPE;
    v_role_id uuid;
    v_rbac_role_name text;
    v_inviter_id uuid;
BEGIN
    SELECT tmp_users.org_id
    INTO v_org_id
    FROM public.tmp_users
    WHERE tmp_users.invite_magic_string = p_invite_magic_string
        AND tmp_users.cancelled_at IS NULL
    LIMIT 1;

    IF v_org_id IS NULL THEN
        RETURN 'NO_INVITE';
    END IF;

    PERFORM public.lock_rbac_orgs(v_org_id);

  IF NOT EXISTS (
    SELECT 1
    FROM public.users
    WHERE public.users.id = p_user_id
  ) THEN
    RETURN 'NO_USER';
  END IF;

  PERFORM 1
  FROM public.users
  WHERE public.users.id = p_user_id
  FOR UPDATE;

    SELECT tmp_users.*
    INTO v_invite
    FROM public.tmp_users
    WHERE tmp_users.invite_magic_string = p_invite_magic_string
        AND tmp_users.cancelled_at IS NULL
    LIMIT 1
    FOR UPDATE;

    IF v_invite.id IS NULL THEN
        RETURN 'NO_INVITE';
    END IF;

    v_rbac_role_name := pg_catalog.btrim(v_invite.rbac_role_name);
    IF v_rbac_role_name IS NULL OR v_rbac_role_name = '' THEN
        RETURN 'ROLE_NOT_FOUND';
    END IF;

    v_inviter_id := v_invite.invited_by_user_id;
    IF v_inviter_id IS NULL THEN
        RETURN 'INVITER_NOT_FOUND';
    END IF;

    PERFORM public.assert_principal_can_grant_org_role(
        v_invite.org_id,
        v_inviter_id,
        v_rbac_role_name,
        'accept_tmp_user_invitation'
    );

    SELECT roles.id
    INTO v_role_id
    FROM public.roles
    WHERE roles.name = v_rbac_role_name
        AND roles.scope_type = public.rbac_scope_org()
        AND roles.is_assignable = true
    LIMIT 1;

    IF v_role_id IS NULL THEN
        RETURN 'ROLE_NOT_FOUND';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM public.org_users
        WHERE org_users.user_id = p_user_id
            AND org_users.org_id = v_invite.org_id
            AND org_users.app_id IS NULL
            AND org_users.channel_id IS NULL
            AND org_users.is_invite IS FALSE
    ) THEN
        RETURN 'ALREADY_MEMBER';
    END IF;

    DELETE FROM public.role_bindings
    WHERE role_bindings.principal_type = public.rbac_principal_user()
        AND role_bindings.principal_id = p_user_id
        AND role_bindings.scope_type = public.rbac_scope_org()
        AND role_bindings.org_id = v_invite.org_id;

    INSERT INTO public.role_bindings (
        principal_type,
        principal_id,
        role_id,
        scope_type,
        org_id,
        granted_by,
        granted_at,
        reason,
        is_direct
    ) VALUES (
        public.rbac_principal_user(),
        p_user_id,
        v_role_id,
        public.rbac_scope_org(),
        v_invite.org_id,
        v_inviter_id,
        pg_catalog.now(),
        'Accepted invitation',
        true
    );

    IF NOT EXISTS (
        SELECT 1
        FROM public.org_users
        WHERE org_users.user_id = p_user_id
            AND org_users.org_id = v_invite.org_id
            AND org_users.app_id IS NULL
            AND org_users.channel_id IS NULL
    ) THEN
        INSERT INTO public.org_users (user_id, org_id, rbac_role_name, is_invite)
        VALUES (p_user_id, v_invite.org_id, v_rbac_role_name, false);
    ELSE
        UPDATE public.org_users
        SET is_invite = false,
            rbac_role_name = v_rbac_role_name,
            updated_at = pg_catalog.now()
        WHERE org_users.user_id = p_user_id
            AND org_users.org_id = v_invite.org_id
            AND org_users.app_id IS NULL
            AND org_users.channel_id IS NULL
            AND org_users.is_invite IS TRUE;
    END IF;

    IF NOT EXISTS (
        SELECT 1
        FROM public.org_users
        WHERE org_users.user_id = p_user_id
            AND org_users.org_id = v_invite.org_id
            AND org_users.app_id IS NULL
            AND org_users.channel_id IS NULL
            AND org_users.is_invite IS FALSE
    ) THEN
        RAISE EXCEPTION 'MEMBERSHIP_NOT_FINALIZED';
    END IF;

    UPDATE public.users
    SET created_via_invite = false
    WHERE public.users.id = p_user_id;

    DELETE FROM public.tmp_users
    WHERE tmp_users.id = v_invite.id;

    RETURN 'OK';
END;
$$;

REVOKE ALL ON FUNCTION public.accept_tmp_user_invitation(text, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.accept_tmp_user_invitation(text, uuid) FROM anon;
REVOKE ALL ON FUNCTION public.accept_tmp_user_invitation(text, uuid) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.accept_tmp_user_invitation(text, uuid) TO service_role;

