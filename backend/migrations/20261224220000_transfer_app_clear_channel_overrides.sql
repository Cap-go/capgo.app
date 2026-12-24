-- Clear channel permission overrides and former-org app-scoped role_bindings
-- when an app moves to another org. Denies of destination-org principals stay.
CREATE OR REPLACE FUNCTION public.transfer_app(p_app_id character varying, p_new_org_id uuid) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
    v_old_org_id uuid;
    v_prelock_old_org_id uuid;
    v_app_uuid uuid;
    v_prelock_app_uuid uuid;
    v_user_id uuid;
    v_last_transfer jsonb;
    v_last_transfer_date timestamp;
    v_transferred_at timestamptz;
    v_transfer_error constant text := 'Unable to process transfer request.';
    v_app_id_key constant text := 'app_id';
    v_old_org_id_key constant text := 'old_org_id';
    v_new_org_id_key constant text := 'new_org_id';
    v_uid_key constant text := 'uid';
BEGIN
  SELECT owner_org, transfer_history[array_length(transfer_history, 1)], apps.id
  INTO v_old_org_id, v_last_transfer, v_app_uuid
  FROM public.apps
  WHERE app_id = p_app_id;

  IF v_old_org_id IS NULL THEN
    RAISE EXCEPTION '%', v_transfer_error;
  END IF;

  v_user_id := (SELECT auth.uid());

  IF v_user_id IS NULL THEN
    PERFORM public.pg_log(
      'deny: TRANSFER_NO_AUTH',
      jsonb_build_object(v_app_id_key, p_app_id, v_new_org_id_key, p_new_org_id)
    );
    RAISE EXCEPTION '%', v_transfer_error;
  END IF;

  IF NOT public.rbac_check_permission(
      public.rbac_perm_app_transfer(),
      v_old_org_id,
      p_app_id,
      NULL::bigint
  ) THEN
    PERFORM public.pg_log(
      'deny: TRANSFER_OLD_ORG_RIGHTS',
      jsonb_build_object(
        v_app_id_key, p_app_id,
        v_old_org_id_key, v_old_org_id,
        v_new_org_id_key, p_new_org_id,
        v_uid_key, v_user_id
      )
    );
    RAISE EXCEPTION '%', v_transfer_error;
  END IF;

  IF NOT public.rbac_check_permission(
      public.rbac_perm_app_transfer(),
      p_new_org_id,
      NULL::character varying,
      NULL::bigint
  ) THEN
    PERFORM public.pg_log(
      'deny: TRANSFER_NEW_ORG_RIGHTS',
      jsonb_build_object(
        v_app_id_key, p_app_id,
        v_old_org_id_key, v_old_org_id,
        v_new_org_id_key, p_new_org_id,
        v_uid_key, v_user_id
      )
    );
    RAISE EXCEPTION '%', v_transfer_error;
  END IF;

  -- Authorized same-org calls are a no-op, even during the cooldown.
  IF v_old_org_id = p_new_org_id THEN
    RETURN;
  END IF;

  IF v_last_transfer IS NOT NULL THEN
    v_last_transfer_date := (v_last_transfer->>'transferred_at')::timestamp;
    IF v_last_transfer_date + interval '32 days' > now() THEN
      RAISE EXCEPTION
          'Cannot transfer app. Must wait at least 32 days '
          'between transfers. Last transfer was on %',
          v_last_transfer_date;
    END IF;
  END IF;

  v_prelock_old_org_id := v_old_org_id;
  v_prelock_app_uuid := v_app_uuid;

  PERFORM public.lock_rbac_orgs(v_old_org_id, p_new_org_id);

  -- Lock the app before mutating owner and transfer_history: a concurrent
  -- transfer then waits, and this one checks the cooldown against the
  -- committed owner. The org locks above serialize with role_bindings
  -- writes that take the same locks before row locks.
  SELECT owner_org, transfer_history[array_length(transfer_history, 1)], apps.id
  INTO v_old_org_id, v_last_transfer, v_app_uuid
  FROM public.apps
  WHERE app_id = p_app_id
  FOR UPDATE;

  IF v_old_org_id IS NULL THEN
    RAISE EXCEPTION '%', v_transfer_error;
  END IF;

  -- app_id can be used again after an app is deleted, and the new app gets a new
  -- apps.id. If it was recreated while this transfer waited, it is another app.
  IF v_app_uuid IS DISTINCT FROM v_prelock_app_uuid THEN
    RAISE EXCEPTION '%', v_transfer_error;
  END IF;

  IF v_old_org_id = p_new_org_id THEN
    RETURN;
  END IF;

  IF v_old_org_id IS DISTINCT FROM v_prelock_old_org_id THEN
    RAISE EXCEPTION '%', v_transfer_error;
  END IF;

  IF NOT public.rbac_check_permission(
      public.rbac_perm_app_transfer(),
      v_old_org_id,
      p_app_id,
      NULL::bigint
  ) THEN
    PERFORM public.pg_log(
      'deny: TRANSFER_OLD_ORG_RIGHTS',
      jsonb_build_object(
        v_app_id_key, p_app_id,
        v_old_org_id_key, v_old_org_id,
        v_new_org_id_key, p_new_org_id,
        v_uid_key, v_user_id
      )
    );
    RAISE EXCEPTION '%', v_transfer_error;
  END IF;

  IF NOT public.rbac_check_permission(
      public.rbac_perm_app_transfer(),
      p_new_org_id,
      NULL::character varying,
      NULL::bigint
  ) THEN
    PERFORM public.pg_log(
      'deny: TRANSFER_NEW_ORG_RIGHTS',
      jsonb_build_object(
        v_app_id_key, p_app_id,
        v_old_org_id_key, v_old_org_id,
        v_new_org_id_key, p_new_org_id,
        v_uid_key, v_user_id
      )
    );
    RAISE EXCEPTION '%', v_transfer_error;
  END IF;

  IF v_last_transfer IS NOT NULL THEN
    v_last_transfer_date := (v_last_transfer->>'transferred_at')::timestamp;
    IF v_last_transfer_date + interval '32 days' > now() THEN
      RAISE EXCEPTION
          'Cannot transfer app. Must wait at least 32 days '
          'between transfers. Last transfer was on %',
          v_last_transfer_date;
    END IF;
  END IF;

  BEGIN
    PERFORM set_config('capgo.allow_owner_org_transfer', 'true', true);

    -- Storage is billed per owner up to transferred_at: taken after the lock
    -- above (now() is the transaction start, which could precede a refresh
    -- the transfer waited for).
    v_transferred_at := pg_catalog.clock_timestamp();

    UPDATE public.apps
    SET
        owner_org = p_new_org_id,
        updated_at = now(),
        transfer_history = COALESCE(transfer_history, '{}') || jsonb_build_object(
            'transferred_at', v_transferred_at,
            'transferred_from', v_old_org_id,
            'transferred_to', p_new_org_id,
            'initiated_by', v_user_id
        )::jsonb
    WHERE app_id = p_app_id;

    UPDATE public.app_versions
    SET owner_org = p_new_org_id
    WHERE app_id = p_app_id;

    UPDATE public.app_versions_meta
    SET owner_org = p_new_org_id
    WHERE app_id = p_app_id;

    UPDATE public.channel_devices
    SET owner_org = p_new_org_id
    WHERE app_id = p_app_id;

    -- Override and role_bindings writes from API clients take the owner org
    -- lock held here (see channel_override_principal_allowed_for_org and
    -- channel_owner_unchanged_for_org), then check the owner again. So a write
    -- either committed before this transfer got the lock and is covered by the
    -- deletes below, or it waits for this transfer and changes nothing.
    -- role_bindings cleanup drops every app-scoped row whose org_id is not the
    -- new owner, including bindings left by earlier owners.
    -- FOR UPDATE waits for in-flight foreign key checks on these channels. Two
    -- sessions that wait on each other's row locks deadlock. So can a session
    -- that holds a row lock while it waits for the org lock held here: an app
    -- delete locks the app row before its cascade needs the org lock, and a
    -- direct role_bindings UPDATE or DELETE locks the row before its trigger
    -- does. API key locks are another pair: on a direct role_bindings write for
    -- an API key, lock_rbac_apikey_principal_on_binding takes the key lock before
    -- the org lock trigger runs, while this function holds the org locks and takes
    -- key locks through that trigger in the delete below. In each case
    -- PostgreSQL aborts one side and that caller may retry.
    PERFORM channels.id
    FROM public.channels AS channels
    WHERE channels.app_id = p_app_id
    ORDER BY channels.id
    FOR UPDATE;

    -- Every allow goes away, and so does every override of a principal outside
    -- the new owner org. Denies of new-owner principals (users, groups and API
    -- keys) stay, since removing one would widen access. The backfills of
    -- already transferred apps keep the same denies.
    DELETE FROM public.channel_permission_overrides AS overrides
    USING public.channels AS channels
    WHERE overrides.channel_id = channels.id
      AND channels.app_id = p_app_id
      AND (
        overrides.is_allowed
        OR NOT rbac_internal.channel_override_principal_in_org(
          overrides.principal_type,
          overrides.principal_id,
          p_new_org_id
        )
      );

    DELETE FROM public.role_bindings AS bindings
    WHERE bindings.app_id = v_app_uuid
      AND bindings.org_id IS DISTINCT FROM p_new_org_id
      AND bindings.scope_type IN (
        public.rbac_scope_app(),
        public.rbac_scope_channel(),
        public.rbac_scope_bundle()
      );

    UPDATE public.channels
    SET owner_org = p_new_org_id
    WHERE app_id = p_app_id;

    UPDATE public.deploy_history
    SET owner_org = p_new_org_id
    WHERE app_id = p_app_id;

    PERFORM set_config('capgo.allow_owner_org_transfer', 'false', true);
  EXCEPTION
    WHEN OTHERS THEN
      PERFORM set_config('capgo.allow_owner_org_transfer', 'false', true);
      RAISE;
  END;

  -- The former owner's storage hours up to the transfer are recorded by a
  -- refresh under the new owner (it finalizes former owners). stats_jobs may
  -- never schedule an idle app of an org without billing, and jobs queued for
  -- the former owner are skipped once it no longer owns the app: queue one
  -- now (delivered at commit). A refresh is idempotent, so a duplicate is
  -- harmless.
  PERFORM pgmq.send(
    'cron_stat_app',
    pg_catalog.jsonb_build_object(
      'function_name', 'cron_stat_app',
      'function_type', 'cloudflare',
      'payload', pg_catalog.jsonb_build_object(
        'appId', p_app_id,
        'orgId', p_new_org_id,
        'todayOnly', false
      )
    )
  );

END;
$$;

-- Takes the org lock that transfer_app holds, then checks that the org still
-- owns the channel app and that the principal belongs to it. VOLATILE is
-- required: the check after the lock then reads a fresh snapshot and sees a
-- transfer that committed while this write waited. A policy subquery would keep
-- the snapshot taken when the write started. SECURITY DEFINER because clients
-- cannot execute lock_rbac_orgs.
CREATE OR REPLACE FUNCTION rbac_internal.channel_override_principal_allowed_for_org(
  p_principal_type text,
  p_principal_id uuid,
  p_channel_id bigint,
  p_org_id uuid
) RETURNS boolean
    LANGUAGE plpgsql VOLATILE SECURITY DEFINER
    SET search_path TO ''
    AS $$
BEGIN
  PERFORM public.lock_rbac_orgs(p_org_id);

  RETURN EXISTS (
    SELECT 1
    FROM public.channels
    INNER JOIN public.apps ON apps.app_id = channels.app_id
    WHERE channels.id = p_channel_id
      AND apps.owner_org = p_org_id
  ) AND rbac_internal.channel_override_principal_in_org(
    p_principal_type,
    p_principal_id,
    p_org_id
  );
END;
$$;

-- Same steps as rbac_internal.role_binding_write_principal_allowed: callers
-- without permission are rejected before the org lock is taken. The permission
-- is checked again under the lock, because the caller may have lost it while the
-- write waited.
CREATE OR REPLACE FUNCTION rbac_internal.channel_override_write_allowed(
  p_principal_type text,
  p_principal_id uuid,
  p_channel_id bigint
) RETURNS boolean
    LANGUAGE plpgsql VOLATILE
    SET search_path TO ''
    AS $$
DECLARE
  v_owner_org uuid;
  v_app_id character varying;
BEGIN
  SELECT apps.owner_org, apps.app_id
  INTO v_owner_org, v_app_id
  FROM public.channels
  INNER JOIN public.apps ON apps.app_id = channels.app_id
  WHERE channels.id = p_channel_id;

  IF v_owner_org IS NULL OR NOT public.rbac_check_permission(
    public.rbac_perm_app_update_user_roles(),
    v_owner_org,
    v_app_id,
    NULL::bigint
  ) THEN
    RETURN false;
  END IF;

  IF NOT rbac_internal.channel_override_principal_allowed_for_org(
    p_principal_type,
    p_principal_id,
    p_channel_id,
    v_owner_org
  ) THEN
    RETURN false;
  END IF;

  RETURN EXISTS (
    SELECT 1
    FROM public.channels
    INNER JOIN public.apps ON apps.app_id = channels.app_id
    WHERE channels.id = p_channel_id
      AND public.rbac_check_permission(
        public.rbac_perm_app_update_user_roles(),
        apps.owner_org,
        apps.app_id,
        NULL::bigint
      )
  );
END;
$$;

-- Lock and owner check without the principal check, for deletes. VOLATILE and
-- SECURITY DEFINER for the same reasons as channel_override_principal_allowed_for_org.
CREATE OR REPLACE FUNCTION rbac_internal.channel_owner_unchanged_for_org(
  p_channel_id bigint,
  p_org_id uuid
) RETURNS boolean
    LANGUAGE plpgsql VOLATILE SECURITY DEFINER
    SET search_path TO ''
    AS $$
BEGIN
  PERFORM public.lock_rbac_orgs(p_org_id);

  RETURN EXISTS (
    SELECT 1
    FROM public.channels
    INNER JOIN public.apps ON apps.app_id = channels.app_id
    WHERE channels.id = p_channel_id
      AND apps.owner_org = p_org_id
  );
END;
$$;

-- Same steps as channel_override_write_allowed, without the principal: admins
-- can still delete an override whose principal is outside the owner org.
CREATE OR REPLACE FUNCTION rbac_internal.channel_override_delete_allowed(
  p_channel_id bigint
) RETURNS boolean
    LANGUAGE plpgsql VOLATILE
    SET search_path TO ''
    AS $$
DECLARE
  v_owner_org uuid;
  v_app_id character varying;
BEGIN
  SELECT apps.owner_org, apps.app_id
  INTO v_owner_org, v_app_id
  FROM public.channels
  INNER JOIN public.apps ON apps.app_id = channels.app_id
  WHERE channels.id = p_channel_id;

  IF v_owner_org IS NULL OR NOT public.rbac_check_permission(
    public.rbac_perm_app_update_user_roles(),
    v_owner_org,
    v_app_id,
    NULL::bigint
  ) THEN
    RETURN false;
  END IF;

  IF NOT rbac_internal.channel_owner_unchanged_for_org(p_channel_id, v_owner_org) THEN
    RETURN false;
  END IF;

  RETURN public.rbac_check_permission(
    public.rbac_perm_app_update_user_roles(),
    v_owner_org,
    v_app_id,
    NULL::bigint
  );
END;
$$;

ALTER FUNCTION rbac_internal.channel_override_principal_allowed_for_org(text, uuid, bigint, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION rbac_internal.channel_override_principal_allowed_for_org(text, uuid, bigint, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION rbac_internal.channel_override_principal_allowed_for_org(text, uuid, bigint, uuid) TO authenticated, service_role;

ALTER FUNCTION rbac_internal.channel_override_write_allowed(text, uuid, bigint) OWNER TO postgres;
REVOKE ALL ON FUNCTION rbac_internal.channel_override_write_allowed(text, uuid, bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION rbac_internal.channel_override_write_allowed(text, uuid, bigint) TO authenticated, service_role;

ALTER FUNCTION rbac_internal.channel_owner_unchanged_for_org(bigint, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION rbac_internal.channel_owner_unchanged_for_org(bigint, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION rbac_internal.channel_owner_unchanged_for_org(bigint, uuid) TO authenticated, service_role;

ALTER FUNCTION rbac_internal.channel_override_delete_allowed(bigint) OWNER TO postgres;
REVOKE ALL ON FUNCTION rbac_internal.channel_override_delete_allowed(bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION rbac_internal.channel_override_delete_allowed(bigint) TO authenticated, service_role;

COMMENT ON FUNCTION rbac_internal.channel_override_principal_allowed_for_org(text, uuid, bigint, uuid) IS 'RLS helper: under lock_rbac_orgs, the org still owns the channel app and the principal belongs to the org. Serializes channel_permission_overrides writes with transfer_app.';
COMMENT ON FUNCTION rbac_internal.channel_override_write_allowed(text, uuid, bigint) IS 'RLS helper for channel_permission_overrides INSERT WITH CHECK and UPDATE USING/WITH CHECK: caller permission, then the owner org, principal and caller permission checks under the org lock. SECURITY INVOKER so apps/channels RLS still applies to the caller.';
COMMENT ON FUNCTION rbac_internal.channel_owner_unchanged_for_org(bigint, uuid) IS 'RLS helper: under lock_rbac_orgs, the org still owns the channel app. Serializes channel_permission_overrides deletes with transfer_app.';
COMMENT ON FUNCTION rbac_internal.channel_override_delete_allowed(bigint) IS 'RLS helper for channel_permission_overrides DELETE USING: caller permission, then the owner org and caller permission checks under the org lock. No principal check, so overrides of principals outside the org can be deleted. SECURITY INVOKER so apps/channels RLS still applies to the caller.';

ALTER POLICY channel_permission_overrides_admin_insert ON public.channel_permission_overrides
  WITH CHECK (rbac_internal.channel_override_write_allowed(principal_type, principal_id, channel_id));

-- USING covers the stored row: WITH CHECK only sees the new one, so it would let
-- a write that waited for a transfer move an override off the transferred app.
-- USING runs before the row is locked, so the org lock comes first here, as in
-- transfer_app.
ALTER POLICY channel_permission_overrides_admin_update ON public.channel_permission_overrides
  USING (rbac_internal.channel_override_write_allowed(principal_type, principal_id, channel_id))
  WITH CHECK (rbac_internal.channel_override_write_allowed(principal_type, principal_id, channel_id));

ALTER POLICY channel_permission_overrides_admin_delete ON public.channel_permission_overrides
  USING (rbac_internal.channel_override_delete_allowed(channel_id));

-- Same function as in 20261221100000_role_binding_permission_containment.sql,
-- plus the first block, which lets transfer_app remove leftover bindings.
CREATE OR REPLACE FUNCTION public.prevent_role_binding_priority_escalation() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_old_role_priority integer;
  v_new_role_priority integer;
  v_actor_id uuid;
BEGIN
  -- transfer_app cleanup: the app already moved and the transfer is authorized,
  -- so bindings of orgs that do not own the app go away whatever the caller's
  -- rank in those orgs. This runs before the org lock: transfer_app holds the
  -- source and destination locks, and another one would break the lock order.
  IF TG_OP = 'DELETE'
    AND pg_catalog.current_setting('capgo.allow_owner_org_transfer', true) = 'true'
    AND OLD.scope_type IN (
      public.rbac_scope_app(),
      public.rbac_scope_channel(),
      public.rbac_scope_bundle()
    )
    AND EXISTS (
      SELECT 1
      FROM public.apps
      WHERE apps.id = OLD.app_id
        AND apps.owner_org IS DISTINCT FROM OLD.org_id
    )
  THEN
    RETURN OLD;
  END IF;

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
