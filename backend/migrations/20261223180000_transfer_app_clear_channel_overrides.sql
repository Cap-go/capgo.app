-- Clear channel permission overrides and former-org app-scoped role_bindings
-- when an app moves to another org.
CREATE OR REPLACE FUNCTION public.transfer_app(p_app_id character varying, p_new_org_id uuid) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
    v_old_org_id uuid;
    v_prelock_old_org_id uuid;
    v_app_uuid uuid;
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
    -- lock held here (see channel_override_principal_allowed_for_org), then check the
    -- owner again. So a write either committed before this transfer got the lock
    -- and is deleted below, or it waits for this transfer and is rejected.
    -- role_bindings cleanup drops every app-scoped row whose org_id is not the
    -- new owner, including bindings left by earlier owners.
    -- FOR UPDATE waits for in-flight foreign key checks on these channels. Two
    -- sessions that wait on each other's row locks deadlock; PostgreSQL aborts
    -- one of them and the caller may retry.
    PERFORM channels.id
    FROM public.channels AS channels
    WHERE channels.app_id = p_app_id
    ORDER BY channels.id
    FOR UPDATE;

    DELETE FROM public.channel_permission_overrides AS overrides
    USING public.channels AS channels
    WHERE overrides.channel_id = channels.id
      AND channels.app_id = p_app_id;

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
-- without permission are rejected before the org lock is taken.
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

  RETURN rbac_internal.channel_override_principal_allowed_for_org(
    p_principal_type,
    p_principal_id,
    p_channel_id,
    v_owner_org
  );
END;
$$;

ALTER FUNCTION rbac_internal.channel_override_principal_allowed_for_org(text, uuid, bigint, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION rbac_internal.channel_override_principal_allowed_for_org(text, uuid, bigint, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION rbac_internal.channel_override_principal_allowed_for_org(text, uuid, bigint, uuid) TO authenticated, service_role;

ALTER FUNCTION rbac_internal.channel_override_write_allowed(text, uuid, bigint) OWNER TO postgres;
REVOKE ALL ON FUNCTION rbac_internal.channel_override_write_allowed(text, uuid, bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION rbac_internal.channel_override_write_allowed(text, uuid, bigint) TO authenticated, service_role;

COMMENT ON FUNCTION rbac_internal.channel_override_principal_allowed_for_org(text, uuid, bigint, uuid) IS 'RLS helper: under lock_rbac_orgs, the org still owns the channel app and the principal belongs to the org. Serializes channel_permission_overrides writes with transfer_app.';
COMMENT ON FUNCTION rbac_internal.channel_override_write_allowed(text, uuid, bigint) IS 'RLS helper for channel_permission_overrides INSERT/UPDATE WITH CHECK: caller permission, then the owner org and principal checks under the org lock. SECURITY INVOKER so apps/channels RLS still applies to the caller.';

ALTER POLICY channel_permission_overrides_admin_insert ON public.channel_permission_overrides
  WITH CHECK (rbac_internal.channel_override_write_allowed(principal_type, principal_id, channel_id));

ALTER POLICY channel_permission_overrides_admin_update ON public.channel_permission_overrides
  WITH CHECK (rbac_internal.channel_override_write_allowed(principal_type, principal_id, channel_id));
