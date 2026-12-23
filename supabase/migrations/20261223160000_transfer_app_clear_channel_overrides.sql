-- Clear channel permission overrides and former-org app-scoped role_bindings
-- when an app moves to another org.
CREATE OR REPLACE FUNCTION public.transfer_app(p_app_id character varying, p_new_org_id uuid) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
    v_old_org_id uuid;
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
  -- Lock the app before reading its owner and last transfer: a concurrent
  -- transfer then waits, and this one checks permissions and the cooldown
  -- against the committed owner (else A->B and A->C could both pass and
  -- record A->C, attributing B's storage hours to A). A running storage
  -- refresh of the owner holds a share lock on the app until it commits, so
  -- the transfer time, taken after this lock, follows every hour it wrote.
  SELECT owner_org, transfer_history[array_length(transfer_history, 1)], apps.id
  INTO v_old_org_id, v_last_transfer, v_app_uuid
  FROM public.apps
  WHERE app_id = p_app_id
  FOR UPDATE;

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

  BEGIN
    -- Allow the guarded owner_org cascade only inside the approved transfer path.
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

    -- Override and binding writers are authorized against the owner org at
    -- write time only. An override insert that already passed policy checks can
    -- still commit after owner_org changes once the channel lock is released;
    -- it is removed on a later transfer that clears overrides for this app.
    -- role_bindings cleanup in this transfer matches v_old_org_id only; if the
    -- app moves back to that org, a later transfer away deletes bindings for
    -- that org again. Channel row locks run after the app FOR UPDATE above and in
    -- ascending channel id order, so this path does not wait on FK-check locks from
    -- concurrent writers; those writers wait until channel cleanup finishes.
    PERFORM channels.id
    FROM public.channels AS channels
    WHERE channels.app_id = p_app_id
    ORDER BY channels.id
    FOR UPDATE;

    DELETE FROM public.channel_permission_overrides AS overrides
    USING public.channels AS channels
    WHERE overrides.channel_id = channels.id
      AND channels.app_id = p_app_id;

    -- role_bindings CHECK requires app_id for app, channel, and bundle scopes.
    DELETE FROM public.role_bindings AS bindings
    WHERE bindings.org_id = v_old_org_id
      AND bindings.app_id = v_app_uuid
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
