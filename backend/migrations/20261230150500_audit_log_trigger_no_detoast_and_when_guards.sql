-- Avoid detoasting multi-MB app_versions.manifest arrays in audit_log_trigger()
-- and guard UPDATE audit triggers with WHEN clauses so ignored background
-- updates skip PL/pgSQL trigger invocation altogether.
--
-- Performance root cause:
-- 1. audit_log_trigger() called pg_catalog.to_jsonb(OLD/NEW) on app_versions
--    BEFORE stripping 'manifest' and 'native_packages', forcing PostgreSQL to
--    detoast and serialize 3,000+ manifest_entry composite elements into JSONB
--    on every INSERT, UPDATE, and DELETE only to discard those keys.
-- 2. All five audit_*_trigger definitions fired unconditionally on every
--    UPDATE, invoking PL/pgSQL and converting full rows to JSONB even for
--    high-frequency ignored bookkeeping writes (updated_at, manifest,
--    manifest_count, storage_provider, r2_path, channel_device_count,
--    manifest_bundle_count, onboarding on apps, stats_updated_at,
--    stats_refresh_requested_at).
-- 3. Updating non-app_versions rows previously iterated jsonb_object_keys() in
--    a PL/pgSQL FOR loop with per-key array_append() and unnest() subqueries.

CREATE OR REPLACE FUNCTION public.audit_log_trigger() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_old_record jsonb;
  v_new_record jsonb;
  v_old_app_version public.app_versions;
  v_new_app_version public.app_versions;
  v_changed_fields text[];
  v_manifest_changed boolean := false;
  v_native_packages_changed boolean := false;
  v_org_id uuid;
  v_record_id text;
  v_user_id uuid;
  v_api_key_text text;
  v_api_key public.apikeys%ROWTYPE;
  v_actor_type text := 'system';
  v_actor_user_id uuid;
  v_actor_user_email text;
  v_actor_apikey_id bigint;
  v_actor_apikey_name text;
  v_stats_refresh_fields constant text[] := ARRAY[
    'stats_refresh_requested_at',
    'stats_updated_at',
    'updated_at'
  ];
  v_background_counter_fields constant text[] := ARRAY[
    'channel_device_count',
    'manifest_bundle_count',
    'updated_at'
  ];
  v_onboarding_progress_fields constant text[] := ARRAY[
    'onboarding',
    'updated_at'
  ];
  v_fat_app_version_fields constant text[] := ARRAY['manifest', 'native_packages'];
BEGIN
  -- Evaluate skip conditions before resolving actor identity so background
  -- updates never invoke find_apikey_by_value or query public.users.
  IF TG_OP = 'DELETE' THEN
    IF TG_TABLE_NAME = 'app_versions' THEN
      -- Clear fat TOASTed fields on a typed copy before to_jsonb() so
      -- PostgreSQL never detoasts manifest/native_packages only to strip them.
      v_old_app_version := OLD;
      v_old_app_version.manifest := NULL;
      v_old_app_version.native_packages := NULL;
      v_old_record := pg_catalog.to_jsonb(v_old_app_version) - v_fat_app_version_fields;
    ELSE
      v_old_record := pg_catalog.to_jsonb(OLD);
    END IF;
    v_new_record := NULL;
  ELSIF TG_OP = 'INSERT' THEN
    v_old_record := NULL;
    IF TG_TABLE_NAME = 'app_versions' THEN
      v_new_app_version := NEW;
      v_new_app_version.manifest := NULL;
      v_new_app_version.native_packages := NULL;
      v_new_record := pg_catalog.to_jsonb(v_new_app_version) - v_fat_app_version_fields;
    ELSE
      v_new_record := pg_catalog.to_jsonb(NEW);
    END IF;
  ELSIF TG_TABLE_NAME = 'app_versions' THEN
    v_old_app_version := OLD;
    v_old_app_version.manifest := NULL;
    v_old_app_version.native_packages := NULL;
    v_new_app_version := NEW;
    v_new_app_version.manifest := NULL;
    v_new_app_version.native_packages := NULL;

    v_old_record := pg_catalog.to_jsonb(v_old_app_version) - v_fat_app_version_fields;
    v_new_record := pg_catalog.to_jsonb(v_new_app_version) - v_fat_app_version_fields;

    v_native_packages_changed :=
      (OLD.native_packages IS NULL) <> (NEW.native_packages IS NULL)
      OR (
        OLD.native_packages IS NOT NULL
        AND OLD.native_packages IS DISTINCT FROM NEW.native_packages
        AND pg_catalog.to_jsonb(OLD.native_packages)
          IS DISTINCT FROM pg_catalog.to_jsonb(NEW.native_packages)
      );

    IF NOT v_native_packages_changed
      AND (
        v_old_record
          - 'updated_at'
          - 'manifest_count'
          - 'storage_provider'
          - 'r2_path'
      ) IS NOT DISTINCT FROM (
        v_new_record
          - 'updated_at'
          - 'manifest_count'
          - 'storage_provider'
          - 'r2_path'
      ) THEN
      RETURN NEW;
    END IF;

    -- BEFORE UPDATE trigger check_encrypted_bundle_on_insert() rejects any
    -- non-NULL manifest mutation, so a valid UPDATE can only transition
    -- manifest between non-NULL and NULL. Checking NULLness avoids detoasting
    -- multi-MB TOASTed manifest arrays while preserving 'manifest' in
    -- changed_fields when an audited update also clears manifest.
    v_manifest_changed := (OLD.manifest IS NULL) <> (NEW.manifest IS NULL);

    SELECT pg_catalog.array_agg(
      diff.key ORDER BY pg_catalog.octet_length(diff.key), diff.key COLLATE "C"
    )
    INTO v_changed_fields
    FROM (
      SELECT n.key
      FROM pg_catalog.jsonb_each(v_new_record) AS n(key, value)
      WHERE v_old_record -> n.key IS DISTINCT FROM n.value
      UNION ALL
      SELECT 'manifest'::text AS key
      WHERE v_manifest_changed
      UNION ALL
      SELECT 'native_packages'::text AS key
      WHERE v_native_packages_changed
    ) AS diff;
  ELSE
    v_old_record := pg_catalog.to_jsonb(OLD);
    v_new_record := pg_catalog.to_jsonb(NEW);

    SELECT pg_catalog.array_agg(
      n.key ORDER BY pg_catalog.octet_length(n.key), n.key COLLATE "C"
    )
    INTO v_changed_fields
    FROM pg_catalog.jsonb_each(v_new_record) AS n(key, value)
    WHERE v_old_record -> n.key IS DISTINCT FROM n.value;

    IF v_changed_fields IS NOT NULL
      AND v_changed_fields <@ ARRAY['updated_at']::text[] THEN
      RETURN NEW;
    END IF;

    IF TG_TABLE_NAME = ANY(ARRAY['apps', 'orgs'])
      AND v_changed_fields && ARRAY['stats_refresh_requested_at', 'stats_updated_at']
      AND v_changed_fields <@ v_stats_refresh_fields THEN
      RETURN NEW;
    END IF;

    IF TG_TABLE_NAME = 'apps'
      AND v_changed_fields && ARRAY['channel_device_count', 'manifest_bundle_count']
      AND v_changed_fields <@ v_background_counter_fields THEN
      RETURN NEW;
    END IF;

    IF TG_TABLE_NAME = 'apps'
      AND v_changed_fields && ARRAY['onboarding']
      AND v_changed_fields <@ v_onboarding_progress_fields THEN
      RETURN NEW;
    END IF;
  END IF;

  SELECT auth.uid() INTO v_actor_user_id;

  IF v_actor_user_id IS NOT NULL THEN
    v_actor_type := 'user';
  ELSE
    SELECT public.get_apikey_header() INTO v_api_key_text;

    IF v_api_key_text IS NOT NULL THEN
      SELECT *
      INTO v_api_key
      FROM public.find_apikey_by_value(v_api_key_text)
      LIMIT 1;

      -- Reuse v_api_key.rbac_id directly instead of calling is_allowed_capgkey
      -- three times (each of which re-ran find_apikey_by_value), traversing
      -- role_hierarchy so inherited permissions retain API-key attribution.
      IF v_api_key.id IS NOT NULL
        AND NOT public.is_apikey_expired(v_api_key.expires_at)
        AND EXISTS (
          WITH RECURSIVE role_closure AS (
            SELECT rb.role_id, rb.scope_type
            FROM public.role_bindings AS rb
            INNER JOIN public.roles AS r
              ON r.id = rb.role_id
              AND r.scope_type = rb.scope_type
            WHERE rb.principal_type = public.rbac_principal_apikey()
              AND rb.principal_id = v_api_key.rbac_id
              AND (rb.expires_at IS NULL OR rb.expires_at > pg_catalog.now())
            UNION
            SELECT rh.child_role_id, rc.scope_type
            FROM role_closure AS rc
            INNER JOIN public.role_hierarchy AS rh
              ON rh.parent_role_id = rc.role_id
            INNER JOIN public.roles AS child_role
              ON child_role.id = rh.child_role_id
              AND child_role.scope_type = rc.scope_type
          )
          SELECT 1
          FROM role_closure AS rc
          INNER JOIN public.role_permissions AS rp
            ON rp.role_id = rc.role_id
          INNER JOIN public.permissions AS p
            ON p.id = rp.permission_id
          WHERE p.key IN (
            public.rbac_perm_app_upload_bundle(),
            public.rbac_perm_channel_promote_bundle(),
            public.rbac_perm_app_update_settings(),
            public.rbac_perm_app_create_channel(),
            public.rbac_perm_bundle_update(),
            public.rbac_perm_channel_update_settings(),
            public.rbac_perm_org_delete(),
            public.rbac_perm_org_update_user_roles(),
            public.rbac_perm_app_delete(),
            public.rbac_perm_app_update_user_roles(),
            public.rbac_perm_app_transfer()
          )
        ) THEN
        v_actor_type := 'apikey';
        v_actor_user_id := v_api_key.user_id;
        v_actor_apikey_id := v_api_key.id;
        v_actor_apikey_name := v_api_key.name;
      END IF;
    END IF;
  END IF;

  IF v_actor_user_id IS NOT NULL THEN
    SELECT users.email
    INTO v_actor_user_email
    FROM public.users AS users
    WHERE users.id = v_actor_user_id;
  END IF;

  v_user_id := v_actor_user_id;

  IF TG_OP = 'DELETE' THEN
    CASE TG_TABLE_NAME
      WHEN 'orgs' THEN
        v_org_id := OLD.id;
        v_record_id := OLD.id::text;
      WHEN 'apps' THEN
        v_org_id := OLD.owner_org;
        v_record_id := OLD.app_id::text;
      WHEN 'channels' THEN
        v_org_id := OLD.owner_org;
        v_record_id := OLD.id::text;
      WHEN 'app_versions' THEN
        v_org_id := OLD.owner_org;
        v_record_id := OLD.id::text;
      WHEN 'org_users' THEN
        v_org_id := OLD.org_id;
        v_record_id := OLD.id::text;
      ELSE
        v_org_id := NULL;
        v_record_id := NULL;
    END CASE;
  ELSE
    CASE TG_TABLE_NAME
      WHEN 'orgs' THEN
        v_org_id := NEW.id;
        v_record_id := NEW.id::text;
      WHEN 'apps' THEN
        v_org_id := NEW.owner_org;
        v_record_id := NEW.app_id::text;
      WHEN 'channels' THEN
        v_org_id := NEW.owner_org;
        v_record_id := NEW.id::text;
      WHEN 'app_versions' THEN
        v_org_id := NEW.owner_org;
        v_record_id := NEW.id::text;
      WHEN 'org_users' THEN
        v_org_id := NEW.org_id;
        v_record_id := NEW.id::text;
      ELSE
        v_org_id := NULL;
        v_record_id := NULL;
    END CASE;
  END IF;

  IF v_org_id IS NOT NULL THEN
    INSERT INTO public.audit_logs (
      table_name,
      record_id,
      operation,
      user_id,
      org_id,
      old_record,
      new_record,
      changed_fields,
      actor_type,
      actor_user_id,
      actor_user_email,
      actor_apikey_id,
      actor_apikey_name
    ) VALUES (
      TG_TABLE_NAME,
      v_record_id,
      TG_OP,
      v_user_id,
      v_org_id,
      v_old_record,
      v_new_record,
      v_changed_fields,
      v_actor_type,
      v_actor_user_id,
      v_actor_user_email,
      v_actor_apikey_id,
      v_actor_apikey_name
    );
  END IF;

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;

  RETURN NEW;
END;
$$;

ALTER FUNCTION public.audit_log_trigger() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.audit_log_trigger() FROM public;
GRANT EXECUTE ON FUNCTION public.audit_log_trigger() TO service_role;

-- Split INSERT/DELETE (unconditional) from UPDATE (guarded by WHEN so
-- ignored-column bookkeeping updates never enter PL/pgSQL or detoast rows).
-- Note: when adding a new audited column to any of these five tables, also add
-- it to the corresponding audit_*_update_trigger WHEN clause (enforced by
-- backend/tests/138_test_audit_log_trigger_no_detoast.sql).
-- Save and restore lock_timeout transaction-locally so callers with a custom
-- session lock_timeout keep their setting both inside and after COMMIT.
DO $$
DECLARE
  v_prev_lock_timeout text;
BEGIN
  v_prev_lock_timeout := pg_catalog.current_setting('lock_timeout', true);
  PERFORM pg_catalog.set_config('lock_timeout', '5s', true);

  CREATE OR REPLACE TRIGGER audit_app_versions_trigger
  AFTER INSERT OR DELETE ON public.app_versions
  FOR EACH ROW
  EXECUTE FUNCTION public.audit_log_trigger();

  CREATE OR REPLACE TRIGGER audit_app_versions_update_trigger
  AFTER UPDATE ON public.app_versions
  FOR EACH ROW
  WHEN (
      old.id IS DISTINCT FROM new.id
      OR old.created_at IS DISTINCT FROM new.created_at
      OR old.app_id IS DISTINCT FROM new.app_id
      OR old.name IS DISTINCT FROM new.name
      OR old.deleted IS DISTINCT FROM new.deleted
      OR old.external_url IS DISTINCT FROM new.external_url
      OR old.checksum IS DISTINCT FROM new.checksum
      OR old.session_key IS DISTINCT FROM new.session_key
      OR old.min_update_version IS DISTINCT FROM new.min_update_version
      OR old.native_packages IS DISTINCT FROM new.native_packages
      OR old.owner_org IS DISTINCT FROM new.owner_org
      OR old.user_id IS DISTINCT FROM new.user_id
      OR old.link IS DISTINCT FROM new.link
      OR old.comment IS DISTINCT FROM new.comment
      OR old.key_id IS DISTINCT FROM new.key_id
      OR old.cli_version IS DISTINCT FROM new.cli_version
      OR old.deleted_at IS DISTINCT FROM new.deleted_at
      OR old.created_by_apikey_rbac_id
      IS DISTINCT FROM new.created_by_apikey_rbac_id
  )
  EXECUTE FUNCTION public.audit_log_trigger();

  CREATE OR REPLACE TRIGGER audit_apps_trigger
  AFTER INSERT OR DELETE ON public.apps
  FOR EACH ROW
  EXECUTE FUNCTION public.audit_log_trigger();

  CREATE OR REPLACE TRIGGER audit_apps_update_trigger
  AFTER UPDATE ON public.apps
  FOR EACH ROW
  WHEN (
      old.created_at IS DISTINCT FROM new.created_at
      OR old.app_id IS DISTINCT FROM new.app_id
      OR old.icon_url IS DISTINCT FROM new.icon_url
      OR old.user_id IS DISTINCT FROM new.user_id
      OR old.name IS DISTINCT FROM new.name
      OR old.last_version IS DISTINCT FROM new.last_version
      OR old.id IS DISTINCT FROM new.id
      OR old.retention IS DISTINCT FROM new.retention
      OR old.owner_org IS DISTINCT FROM new.owner_org
      OR old.default_upload_channel IS DISTINCT FROM new.default_upload_channel
      OR old.transfer_history IS DISTINCT FROM new.transfer_history
      OR old.expose_metadata IS DISTINCT FROM new.expose_metadata
      OR old.allow_preview IS DISTINCT FROM new.allow_preview
      OR old.allow_device_custom_id IS DISTINCT FROM new.allow_device_custom_id
      OR old.need_onboarding IS DISTINCT FROM new.need_onboarding
      OR old.existing_app IS DISTINCT FROM new.existing_app
      OR old.ios_store_url IS DISTINCT FROM new.ios_store_url
      OR old.android_store_url IS DISTINCT FROM new.android_store_url
      OR old.build_timeout_seconds IS DISTINCT FROM new.build_timeout_seconds
      OR old.build_timeout_updated_at
      IS DISTINCT FROM new.build_timeout_updated_at
      OR old.block_provider_infra_requests
      IS DISTINCT FROM new.block_provider_infra_requests
      OR old.rollout_channel_count IS DISTINCT FROM new.rollout_channel_count
      OR old.rollout_paused_version_names
      IS DISTINCT FROM new.rollout_paused_version_names
      OR old.created_from_onboarding IS DISTINCT FROM new.created_from_onboarding
      OR old.onboarding_completed_at IS DISTINCT FROM new.onboarding_completed_at
      OR old.device_data_collection IS DISTINCT FROM new.device_data_collection
      OR old.bundle_incompatible_alert
      IS DISTINCT FROM new.bundle_incompatible_alert
      OR old.serving_regions IS DISTINCT FROM new.serving_regions
      OR old.serving_region_mode IS DISTINCT FROM new.serving_region_mode
      OR (
          (
              old.channel_device_count IS DISTINCT FROM new.channel_device_count
              OR old.manifest_bundle_count
              IS DISTINCT FROM new.manifest_bundle_count
          )
          AND old.onboarding IS DISTINCT FROM new.onboarding
      )
      OR (
          old.channel_device_count
          IS NOT DISTINCT FROM new.channel_device_count
          AND old.manifest_bundle_count
          IS NOT DISTINCT FROM new.manifest_bundle_count
          AND old.onboarding IS NOT DISTINCT FROM new.onboarding
          AND old.updated_at IS NOT DISTINCT FROM new.updated_at
      )
  )
  EXECUTE FUNCTION public.audit_log_trigger();

  CREATE OR REPLACE TRIGGER audit_channels_trigger
  AFTER INSERT OR DELETE ON public.channels
  FOR EACH ROW
  EXECUTE FUNCTION public.audit_log_trigger();

  CREATE OR REPLACE TRIGGER audit_channels_update_trigger
  AFTER UPDATE ON public.channels
  FOR EACH ROW
  WHEN (
      old.id IS DISTINCT FROM new.id
      OR old.created_at IS DISTINCT FROM new.created_at
      OR old.name IS DISTINCT FROM new.name
      OR old.app_id IS DISTINCT FROM new.app_id
      OR old.version IS DISTINCT FROM new.version
      OR old.public IS DISTINCT FROM new.public
      OR old.disable_auto_update_under_native
      IS DISTINCT FROM new.disable_auto_update_under_native
      OR old.ios IS DISTINCT FROM new.ios
      OR old.android IS DISTINCT FROM new.android
      OR old.allow_device_self_set IS DISTINCT FROM new.allow_device_self_set
      OR old.allow_emulator IS DISTINCT FROM new.allow_emulator
      OR old.allow_dev IS DISTINCT FROM new.allow_dev
      OR old.disable_auto_update IS DISTINCT FROM new.disable_auto_update
      OR old.owner_org IS DISTINCT FROM new.owner_org
      OR old.created_by IS DISTINCT FROM new.created_by
      OR old.allow_device IS DISTINCT FROM new.allow_device
      OR old.allow_prod IS DISTINCT FROM new.allow_prod
      OR old.electron IS DISTINCT FROM new.electron
      OR old.rbac_id IS DISTINCT FROM new.rbac_id
      OR old.rollout_version IS DISTINCT FROM new.rollout_version
      OR old.rollout_percentage_bps IS DISTINCT FROM new.rollout_percentage_bps
      OR old.rollout_enabled IS DISTINCT FROM new.rollout_enabled
      OR old.rollout_id IS DISTINCT FROM new.rollout_id
      OR old.rollout_paused_at IS DISTINCT FROM new.rollout_paused_at
      OR old.rollout_pause_reason IS DISTINCT FROM new.rollout_pause_reason
      OR old.rollout_cache_ttl_seconds
      IS DISTINCT FROM new.rollout_cache_ttl_seconds
      OR old.auto_pause_enabled IS DISTINCT FROM new.auto_pause_enabled
      OR old.auto_pause_window_minutes
      IS DISTINCT FROM new.auto_pause_window_minutes
      OR old.auto_pause_failure_rate_bps
      IS DISTINCT FROM new.auto_pause_failure_rate_bps
      OR old.auto_pause_confidence IS DISTINCT FROM new.auto_pause_confidence
      OR old.auto_pause_min_attempts IS DISTINCT FROM new.auto_pause_min_attempts
      OR old.auto_pause_min_failures IS DISTINCT FROM new.auto_pause_min_failures
      OR old.auto_pause_action IS DISTINCT FROM new.auto_pause_action
      OR old.auto_pause_cooldown_minutes
      IS DISTINCT FROM new.auto_pause_cooldown_minutes
      OR old.auto_pause_last_triggered_at
      IS DISTINCT FROM new.auto_pause_last_triggered_at
      OR old.auto_pause_last_checked_at
      IS DISTINCT FROM new.auto_pause_last_checked_at
      OR old.update_package IS DISTINCT FROM new.update_package
      OR old.paused_at IS DISTINCT FROM new.paused_at
      OR old.bundle_alert_enabled IS DISTINCT FROM new.bundle_alert_enabled
      OR old.updated_at IS NOT DISTINCT FROM new.updated_at
  )
  EXECUTE FUNCTION public.audit_log_trigger();

  CREATE OR REPLACE TRIGGER audit_org_users_trigger
  AFTER INSERT OR DELETE ON public.org_users
  FOR EACH ROW
  EXECUTE FUNCTION public.audit_log_trigger();

  CREATE OR REPLACE TRIGGER audit_org_users_update_trigger
  AFTER UPDATE ON public.org_users
  FOR EACH ROW
  WHEN (
      old.id IS DISTINCT FROM new.id
      OR old.created_at IS DISTINCT FROM new.created_at
      OR old.user_id IS DISTINCT FROM new.user_id
      OR old.org_id IS DISTINCT FROM new.org_id
      OR old.app_id IS DISTINCT FROM new.app_id
      OR old.channel_id IS DISTINCT FROM new.channel_id
      OR old.rbac_role_name IS DISTINCT FROM new.rbac_role_name
      OR old.is_invite IS DISTINCT FROM new.is_invite
      OR old.updated_at IS NOT DISTINCT FROM new.updated_at
  )
  EXECUTE FUNCTION public.audit_log_trigger();

  CREATE OR REPLACE TRIGGER audit_orgs_trigger
  AFTER INSERT OR DELETE ON public.orgs
  FOR EACH ROW
  EXECUTE FUNCTION public.audit_log_trigger();

  CREATE OR REPLACE TRIGGER audit_orgs_update_trigger
  AFTER UPDATE ON public.orgs
  FOR EACH ROW
  WHEN (
      old.id IS DISTINCT FROM new.id
      OR old.created_by IS DISTINCT FROM new.created_by
      OR old.created_at IS DISTINCT FROM new.created_at
      OR old.logo IS DISTINCT FROM new.logo
      OR old.name IS DISTINCT FROM new.name
      OR old.management_email IS DISTINCT FROM new.management_email
      OR old.customer_id IS DISTINCT FROM new.customer_id
      OR old.last_stats_updated_at IS DISTINCT FROM new.last_stats_updated_at
      OR old.enforcing_2fa IS DISTINCT FROM new.enforcing_2fa
      OR old.email_preferences IS DISTINCT FROM new.email_preferences
      OR old.password_policy_config IS DISTINCT FROM new.password_policy_config
      OR old.enforce_hashed_api_keys IS DISTINCT FROM new.enforce_hashed_api_keys
      OR old.require_apikey_expiration
      IS DISTINCT FROM new.require_apikey_expiration
      OR old.max_apikey_expiration_days
      IS DISTINCT FROM new.max_apikey_expiration_days
      OR old.enforce_encrypted_bundles
      IS DISTINCT FROM new.enforce_encrypted_bundles
      OR old.required_encryption_key IS DISTINCT FROM new.required_encryption_key
      OR old.has_usage_credits IS DISTINCT FROM new.has_usage_credits
      OR old.website IS DISTINCT FROM new.website
      OR old.onboarding IS DISTINCT FROM new.onboarding
      OR old.auto_top_up_enabled IS DISTINCT FROM new.auto_top_up_enabled
      OR old.auto_top_up_threshold IS DISTINCT FROM new.auto_top_up_threshold
      OR old.auto_top_up_last_attempt_at
      IS DISTINCT FROM new.auto_top_up_last_attempt_at
      OR old.support_channel_type IS DISTINCT FROM new.support_channel_type
      OR old.support_channel_url IS DISTINCT FROM new.support_channel_url
      OR old.support_channel_set_at IS DISTINCT FROM new.support_channel_set_at
      OR old.auto_top_up_monthly_limit
      IS DISTINCT FROM new.auto_top_up_monthly_limit
      OR old.signup_plugin IS DISTINCT FROM new.signup_plugin
      OR old.default_channels_enabled
      IS DISTINCT FROM new.default_channels_enabled
      OR (
          old.updated_at IS NOT DISTINCT FROM new.updated_at
          AND old.stats_updated_at IS NOT DISTINCT FROM new.stats_updated_at
          AND old.stats_refresh_requested_at
          IS NOT DISTINCT FROM new.stats_refresh_requested_at
      )
  )
  EXECUTE FUNCTION public.audit_log_trigger();

  PERFORM pg_catalog.set_config(
    'lock_timeout',
    COALESCE(v_prev_lock_timeout, '0'),
    true
  );
END;
$$;
