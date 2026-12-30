-- Lock order for API keys: the API-key principal first, then the key row, then orgs.
-- PUT /apikey uses that order, so the other paths that need more than one of these
-- locks take the principals up front as well.

CREATE OR REPLACE FUNCTION public.lock_rbac_apikey_principals(p_rbac_ids uuid[]) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_rbac_id uuid;
BEGIN
  -- UUID order, like lock_rbac_apikey_principal_on_binding, so two callers cannot
  -- wait on each other.
  FOR v_rbac_id IN
    SELECT DISTINCT ids.rbac_id
    FROM pg_catalog.unnest(p_rbac_ids) AS ids (rbac_id)
    WHERE ids.rbac_id IS NOT NULL
    ORDER BY ids.rbac_id
  LOOP
    PERFORM public.lock_rbac_apikey_principal(v_rbac_id);
  END LOOP;
END;
$$;

COMMENT ON FUNCTION public.lock_rbac_apikey_principals(uuid[]) IS
  'Takes lock_rbac_apikey_principal for several API keys in UUID order. Call it before locking key rows or orgs.';

REVOKE ALL ON FUNCTION public.lock_rbac_apikey_principals(uuid[]) FROM PUBLIC, anon, authenticated;
GRANT ALL ON FUNCTION public.lock_rbac_apikey_principals(uuid[]) TO service_role;

CREATE OR REPLACE FUNCTION public.regenerate_hashed_apikey(p_apikey_id bigint) RETURNS public.apikeys
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_user_id uuid;
  v_rbac_id uuid;
  v_target public.apikeys%ROWTYPE;
  v_org_id uuid;
  v_has_org_binding boolean := false;
  v_caller_apikey text;
BEGIN
  v_user_id := public.request_actor_user_id();
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'No authentication provided';
  END IF;

  -- Resolve the principal without a row lock, lock it, then lock and recheck the row.
  -- Expiry updates and binding changes take the principal first too.
  SELECT apikeys.rbac_id
  INTO v_rbac_id
  FROM public.apikeys
  WHERE apikeys.id = p_apikey_id
    AND apikeys.user_id = v_user_id;

  -- Serialize binding mutations and rotation for this API-key principal.
  PERFORM public.lock_rbac_apikey_principal(v_rbac_id);

  SELECT *
  INTO v_target
  FROM public.apikeys
  WHERE apikeys.id = p_apikey_id
    AND apikeys.user_id = v_user_id
    AND apikeys.rbac_id = v_rbac_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'apikey_not_found'
      USING ERRCODE = 'P0002';
  END IF;

  -- Prefer the request capgkey so a read-only key cannot inherit the owner's
  -- user-level manage_apikeys. JWT callers still resolve as the user principal
  -- inside rbac_check_permission_direct.
  v_caller_apikey := public.get_apikey_header();

  FOR v_org_id IN
    SELECT DISTINCT role_bindings.org_id
    FROM public.role_bindings
    WHERE role_bindings.principal_type = public.rbac_principal_apikey()
      AND role_bindings.principal_id = v_target.rbac_id
      AND role_bindings.org_id IS NOT NULL
      AND (
        role_bindings.expires_at IS NULL
        OR role_bindings.expires_at > pg_catalog.now()
      )
  LOOP
    v_has_org_binding := true;
    IF NOT public.rbac_check_permission_direct(
      public.rbac_perm_org_manage_apikeys(),
      v_user_id,
      v_org_id,
      NULL::character varying,
      NULL::bigint,
      v_caller_apikey
    ) THEN
      RAISE EXCEPTION 'PERMISSION_DENIED_MANAGE_APIKEYS'
        USING ERRCODE = '42501';
    END IF;
  END LOOP;

  -- Unbound keys have no org to authorize against. Deny instead of treating
  -- "no bindings" as an empty all-pass.
  IF NOT v_has_org_binding THEN
    RAISE EXCEPTION 'PERMISSION_DENIED_MANAGE_APIKEYS'
      USING ERRCODE = '42501';
  END IF;

  RETURN public.regenerate_hashed_apikey_for_user(p_apikey_id, v_user_id);
END;
$$;

CREATE OR REPLACE FUNCTION public.cleanup_expired_apikeys() RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_rbac_ids uuid[];
BEGIN
  v_rbac_ids := ARRAY(
    SELECT apikeys.rbac_id
    FROM public.apikeys
    WHERE apikeys.expires_at < pg_catalog.now() - INTERVAL '30 days'
  );

  PERFORM public.lock_rbac_apikey_principals(v_rbac_ids);

  -- Checked again: a key renewed while this waited is kept.
  DELETE FROM public.apikeys
  WHERE apikeys.rbac_id = ANY(v_rbac_ids)
    AND apikeys.expires_at < pg_catalog.now() - INTERVAL '30 days';
END;
$$;

CREATE OR REPLACE FUNCTION public.check_if_org_can_exist() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_org_remains boolean;
BEGIN
  IF public.is_org_delete_cascade(OLD.org_id) THEN
    RETURN OLD;
  END IF;

  IF OLD.app_id IS NOT NULL OR OLD.channel_id IS NOT NULL THEN
    RETURN OLD;
  END IF;

  -- API-key principals first, then the org: the order PUT /apikey uses. The user's keys
  -- lose their bindings below; every key bound to the org does when the org is deleted.
  v_org_remains := public.has_effective_active_org_super_admin(OLD.org_id, OLD.user_id);
  PERFORM public.lock_rbac_apikey_principals(ARRAY(
    SELECT bindings.principal_id
    FROM public.role_bindings AS bindings
    LEFT JOIN public.apikeys ON apikeys.rbac_id = bindings.principal_id
    WHERE bindings.principal_type = public.rbac_principal_apikey()
      AND bindings.org_id = OLD.org_id
      AND (NOT v_org_remains OR apikeys.user_id = OLD.user_id)
  ));

  PERFORM public.lock_rbac_orgs(OLD.org_id);

  IF NOT public.has_effective_active_org_super_admin(OLD.org_id, OLD.user_id) THEN
    DELETE FROM public.orgs
    WHERE orgs.id = OLD.org_id;
    RETURN OLD;
  END IF;

  -- Self-departure deletes nested bindings under a trusted trigger path. Require
  -- a durable successor before that nested cleanup can bypass row-level guards.
  IF public.is_effective_active_org_super_admin_user(OLD.org_id, OLD.user_id) AND NOT public.has_effective_non_expiring_org_super_admin_after_removal(
    OLD.org_id,
    NULL,
    NULL,
    NULL,
    NULL,
    OLD.user_id
  ) THEN
    RAISE EXCEPTION 'CANNOT_REMOVE_LAST_EFFECTIVE_SUPER_ADMIN'
      USING HINT = 'At least one non-expiring effective organization super admin must remain.';
  END IF;

  DELETE FROM public.group_members
  USING public.groups
  WHERE group_members.group_id = groups.id
    AND groups.org_id = OLD.org_id
    AND group_members.user_id = OLD.user_id;

  DELETE FROM public.channel_permission_overrides AS overrides
  USING public.channels AS channels
  WHERE overrides.channel_id = channels.id
    AND channels.owner_org = OLD.org_id
    AND (
      (
        overrides.principal_type = public.rbac_principal_user()
        AND overrides.principal_id = OLD.user_id
      )
      OR (
        overrides.principal_type = public.rbac_principal_apikey()
        AND EXISTS (
          SELECT 1
          FROM public.apikeys
          WHERE apikeys.rbac_id = overrides.principal_id
            AND apikeys.user_id = OLD.user_id
        )
      )
    );

  DELETE FROM public.role_bindings
  WHERE role_bindings.principal_type = public.rbac_principal_user()
    AND role_bindings.principal_id = OLD.user_id
    AND role_bindings.org_id = OLD.org_id;

  DELETE FROM public.role_bindings AS bindings
  USING public.apikeys
  WHERE bindings.principal_type = public.rbac_principal_apikey()
    AND bindings.principal_id = apikeys.rbac_id
    AND apikeys.user_id = OLD.user_id
    AND bindings.org_id = OLD.org_id;

  DELETE FROM public.org_users
  WHERE org_users.user_id = OLD.user_id
    AND org_users.org_id = OLD.org_id
    AND (org_users.app_id IS NOT NULL OR org_users.channel_id IS NOT NULL);

  RETURN OLD;
END;
$$;

-- Same function as 20261224220000_transfer_app_clear_channel_overrides.sql, plus the
-- API-key principal locks before the org locks.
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

  -- API-key principals first, then orgs: the order PUT /apikey uses. These are the
  -- keys whose app-scoped bindings are deleted below.
  PERFORM public.lock_rbac_apikey_principals(ARRAY(
    SELECT bindings.principal_id
    FROM public.role_bindings AS bindings
    WHERE bindings.principal_type = public.rbac_principal_apikey()
      AND bindings.app_id = v_app_uuid
      AND bindings.org_id IS DISTINCT FROM p_new_org_id
      AND bindings.scope_type IN (
        public.rbac_scope_app(),
        public.rbac_scope_channel(),
        public.rbac_scope_bundle()
      )
  ));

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
    -- does. API key locks are taken before the org locks above, like every
    -- role_bindings write for an API key. Only a key bound to this app between
    -- those two steps is locked late, by the trigger in the delete below. In
    -- each case PostgreSQL aborts one side and that caller may retry.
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
