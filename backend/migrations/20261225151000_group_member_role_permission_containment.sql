-- Group membership inherits every permission of the group's role bindings. Adding
-- a member therefore requires the same permission containment rule as assigning
-- those roles directly (assert_request_principal_holds_role_permissions).

-- A broader binding also grants its channel permissions on each channel
-- beneath it. Look up only the caller's explicit denials, not every channel.
-- Both membership paths have already checked the caller's org access.
CREATE OR REPLACE FUNCTION public.group_role_has_channel_denial(
  p_role_id uuid,
  p_org_id uuid,
  p_app_id uuid,
  p_user_id uuid,
  p_apikey text
) RETURNS boolean
    LANGUAGE sql
    SET search_path TO ''
    AS $fn$
  WITH RECURSIVE target_roles AS (
    SELECT id, scope_type FROM public.roles WHERE id = p_role_id
    UNION
    SELECT child.id, child.scope_type
    FROM target_roles AS parent
    JOIN public.role_hierarchy AS hierarchy ON hierarchy.parent_role_id = parent.id
    JOIN public.roles AS child ON child.id = hierarchy.child_role_id AND child.scope_type = parent.scope_type
  )
  SELECT EXISTS (
    SELECT 1
    FROM public.channel_permission_overrides AS o
    JOIN public.channels AS ch ON ch.id = o.channel_id AND ch.owner_org = p_org_id
    JOIN public.apps AS app ON app.app_id = ch.app_id AND app.owner_org = p_org_id
    JOIN public.permissions AS perm ON perm.key = o.permission_key
    JOIN public.role_permissions AS rp ON rp.permission_id = perm.id
    JOIN target_roles ON target_roles.id = rp.role_id
    WHERE NOT o.is_allowed
      -- Match the org_member exemption in the binding-scope check.
      AND NOT EXISTS (
        SELECT 1
        FROM public.role_permissions AS baseline
        JOIN public.roles AS r ON r.id = baseline.role_id
        WHERE r.name = public.rbac_role_org_member() AND baseline.permission_id = perm.id
      )
      AND (p_app_id IS NULL OR app.id = p_app_id)
      AND o.principal_type = CASE WHEN p_apikey IS NULL THEN public.rbac_principal_user() ELSE public.rbac_principal_apikey() END
      AND o.principal_id = CASE WHEN p_apikey IS NULL THEN p_user_id ELSE (
        SELECT k.rbac_id FROM public.find_apikey_by_value(p_apikey) AS k LIMIT 1
      ) END
  );
$fn$;

REVOKE ALL ON FUNCTION public.group_role_has_channel_denial(uuid, uuid, uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.group_role_has_channel_denial(uuid, uuid, uuid, uuid, text) TO service_role;

CREATE OR REPLACE FUNCTION public.assert_request_principal_holds_group_role_permissions(
  p_group_id uuid,
  p_org_id uuid
) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $fn$
DECLARE
  v_binding record;
  v_user_id uuid := auth.uid();
  v_apikey text := CASE WHEN v_user_id IS NULL THEN NULLIF(btrim(public.get_apikey_header()), '') END;
BEGIN
  FOR v_binding IN
    SELECT
      role_bindings.role_id,
      role_bindings.scope_type,
      role_bindings.org_id,
      role_bindings.app_id,
      role_bindings.channel_id,
      role_bindings.bundle_id
    FROM public.role_bindings
    WHERE role_bindings.principal_type = public.rbac_principal_group()
      AND role_bindings.principal_id = p_group_id
      AND role_bindings.org_id = p_org_id
      AND (role_bindings.expires_at IS NULL OR role_bindings.expires_at > now())
  LOOP
    -- Role-binding writes defer invalid scopes to RLS. Membership writes
    -- have no such policy on the group's existing bindings.
    IF (v_binding.scope_type = public.rbac_scope_app() AND NOT EXISTS (
      SELECT 1 FROM public.apps WHERE id = v_binding.app_id AND owner_org = p_org_id
    )) OR (v_binding.scope_type = public.rbac_scope_bundle() AND NOT EXISTS (
      SELECT 1
      FROM public.apps
      JOIN public.app_versions ON app_versions.app_id = apps.app_id
      WHERE apps.id = v_binding.app_id
        AND apps.owner_org = p_org_id
        AND app_versions.id = v_binding.bundle_id
        AND app_versions.owner_org = p_org_id
    )) OR (v_binding.scope_type = public.rbac_scope_channel() AND NOT EXISTS (
      SELECT 1
      FROM public.apps
      JOIN public.channels ON channels.app_id = apps.app_id
      WHERE apps.id = v_binding.app_id
        AND apps.owner_org = p_org_id
        AND channels.rbac_id = v_binding.channel_id
        AND channels.owner_org = p_org_id
    )) THEN
      RAISE EXCEPTION 'This group has a role binding whose scope no longer exists in this organization. Remove the role on the group page before adding members.'
        USING ERRCODE = '42501';
    END IF;

    IF v_binding.scope_type IN (public.rbac_scope_org(), public.rbac_scope_app())
      AND public.group_role_has_channel_denial(v_binding.role_id, p_org_id, v_binding.app_id, v_user_id, v_apikey)
    THEN
      RAISE EXCEPTION 'Cannot assign a role whose permissions exceed your own'
        USING ERRCODE = '42501';
    END IF;

    PERFORM public.assert_request_principal_holds_role_permissions(
      v_binding.role_id,
      v_binding.org_id,
      v_binding.app_id,
      v_binding.channel_id,
      v_binding.bundle_id
    );
  END LOOP;
END;
$fn$;

ALTER FUNCTION public.assert_request_principal_holds_group_role_permissions(uuid, uuid) OWNER TO postgres;

REVOKE ALL ON FUNCTION public.assert_request_principal_holds_group_role_permissions(uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.assert_request_principal_holds_group_role_permissions(uuid, uuid) FROM anon;
REVOKE ALL ON FUNCTION public.assert_request_principal_holds_group_role_permissions(uuid, uuid) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.assert_request_principal_holds_group_role_permissions(uuid, uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.prevent_group_member_priority_escalation() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_old_org_id uuid;
  v_new_org_id uuid;
BEGIN
  IF TG_OP = 'INSERT' THEN
    SELECT groups.org_id
    INTO v_new_org_id
    FROM public.groups
    WHERE groups.id = NEW.group_id;
    PERFORM public.lock_rbac_orgs(v_new_org_id);
  ELSIF TG_OP = 'DELETE' THEN
    SELECT groups.org_id
    INTO v_old_org_id
    FROM public.groups
    WHERE groups.id = OLD.group_id;
    PERFORM public.lock_rbac_orgs(v_old_org_id);
  ELSE
    SELECT groups.org_id
    INTO v_old_org_id
    FROM public.groups
    WHERE groups.id = OLD.group_id;

    SELECT groups.org_id
    INTO v_new_org_id
    FROM public.groups
    WHERE groups.id = NEW.group_id;

    PERFORM public.lock_rbac_orgs(v_old_org_id, v_new_org_id);
  END IF;

  IF (TG_OP = 'DELETE' AND public.is_org_delete_cascade(v_old_org_id))
    OR (TG_OP = 'INSERT' AND public.is_org_delete_cascade(v_new_org_id))
    OR (TG_OP = 'UPDATE' AND (public.is_org_delete_cascade(v_old_org_id) OR public.is_org_delete_cascade(v_new_org_id)))
  THEN
    IF TG_OP = 'DELETE' THEN
      RETURN OLD;
    END IF;
    RETURN NEW;
  END IF;

  IF (
    TG_OP = 'DELETE'
    OR (
      TG_OP = 'UPDATE'
      AND (
        NEW.group_id IS DISTINCT FROM OLD.group_id
        OR NEW.user_id IS DISTINCT FROM OLD.user_id
      )
    )
  )
  AND NOT (
    TG_OP = 'DELETE'
    AND public.is_nested_self_org_departure_cleanup(v_old_org_id, OLD.user_id)
  ) THEN
    PERFORM public.assert_effective_super_admin_group_member_removal(OLD.group_id, OLD.user_id);
  END IF;

  IF public.is_internal_request_role(public.current_request_role()) THEN
    IF TG_OP = 'DELETE' THEN
      RETURN OLD;
    END IF;
    RETURN NEW;
  END IF;

  IF TG_OP = 'DELETE'
    AND public.is_nested_self_org_departure_cleanup(v_old_org_id, OLD.user_id)
  THEN
    RETURN OLD;
  END IF;

  IF TG_OP = 'INSERT' THEN
    PERFORM public.assert_group_member_is_org_member(NEW.group_id, NEW.user_id);
    PERFORM public.assert_request_principal_rank(
      v_new_org_id,
      public.group_max_role_priority(NEW.group_id),
      'group_member_insert'
    );
    -- BEFORE INSERT runs before ON CONFLICT DO NOTHING. Keep the existing
    -- key locked so a duplicate cannot become a new grant before insertion.
    IF NOT EXISTS (
      SELECT 1 FROM public.group_members
      WHERE group_id = NEW.group_id AND user_id = NEW.user_id
      FOR KEY SHARE
    ) THEN
      PERFORM public.assert_request_principal_holds_group_role_permissions(NEW.group_id, v_new_org_id);
    END IF;
    RETURN NEW;
  END IF;

  IF TG_OP = 'DELETE' THEN
    PERFORM public.assert_request_principal_rank(
      v_old_org_id,
      public.group_max_role_priority(OLD.group_id),
      'group_member_delete'
    );
    RETURN OLD;
  END IF;

  IF NEW.group_id IS NOT DISTINCT FROM OLD.group_id
    AND NEW.user_id IS NOT DISTINCT FROM OLD.user_id
  THEN
    RETURN NEW;
  END IF;

  PERFORM public.assert_request_principal_rank(
    v_old_org_id,
    public.group_max_role_priority(OLD.group_id),
    'group_member_update_old'
  );

  PERFORM public.assert_group_member_is_org_member(NEW.group_id, NEW.user_id);

  IF NEW.group_id IS DISTINCT FROM OLD.group_id THEN
    PERFORM public.assert_request_principal_rank(
      v_new_org_id,
      public.group_max_role_priority(NEW.group_id),
      'group_member_update_new'
    );
  END IF;

  IF NEW.group_id IS DISTINCT FROM OLD.group_id
    OR NEW.user_id IS DISTINCT FROM OLD.user_id
  THEN
    PERFORM public.assert_request_principal_holds_group_role_permissions(NEW.group_id, v_new_org_id);
  END IF;

  RETURN NEW;
END;
$$;
