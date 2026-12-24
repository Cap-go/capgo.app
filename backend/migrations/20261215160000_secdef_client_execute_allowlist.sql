-- Clients (PUBLIC, anon, authenticated) may only EXECUTE the SECURITY DEFINER
-- functions listed below. Every other SECURITY DEFINER function is internal:
-- it runs from cron, triggers, the backend's own connection or other SECURITY
-- DEFINER functions, none of which need a client EXECUTE grant.
--
-- The list is exactly what production already allows (checked on
-- 2026-12-15 after migration 20261215111500). In production this migration only
-- removes:
--   * PUBLIC EXECUTE (Postgres' built-in grant on new functions) from every
--     SECURITY DEFINER function. Allowed functions keep their explicit anon /
--     authenticated grants, so their clients are unaffected;
--   * client EXECUTE on three trigger functions: aggregate_build_log_to_daily,
--     generate_org_on_user_create and rls_auto_enable. Triggers and event
--     triggers do not check EXECUTE when they fire.
--
-- Local and CI databases differ more: the Supabase image's default privileges
-- grant EXECUTE on every new function in `public` to anon and authenticated,
-- which production's do not. So locally about 150 internal helpers
-- (delta_files_compact, lock_channel_bundle_lifecycle, the reset_* test seeds
-- and others) were callable by clients even though production never allowed
-- it. This migration aligns those databases with production, and changes the
-- default privileges the same way so new functions stop picking up client
-- grants locally.
--
-- service_role grants are left as they are: it already has EXECUTE wherever
-- the backend needs it, and get_bundle_channel_removals deliberately excludes
-- it.
--
-- Adding a client-callable SECURITY DEFINER function: REVOKE ALL ... FROM
-- PUBLIC, then GRANT EXECUTE to the roles that call it, and add it to the
-- allowlist in supabase/tests/121_test_secdef_client_execute_allowlist.sql.
-- That test fails on any SECURITY DEFINER function a client can execute
-- that is not listed there.

ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  REVOKE EXECUTE ON FUNCTIONS FROM anon, authenticated;

DO $$
DECLARE
  fn record;
  missing text;
BEGIN
  CREATE TEMP TABLE secdef_client_allowlist (
    signature text PRIMARY KEY,
    client_roles text NOT NULL CHECK (client_roles IN ('authenticated', 'anon_and_authenticated')),
    fn_oid oid
  ) ON COMMIT DROP;

  INSERT INTO secdef_client_allowlist (signature, client_roles) VALUES
    ('public.accept_invitation_to_org(uuid)', 'authenticated'),
    ('public.acknowledge_compatibility_event(bigint, text)', 'authenticated'),
    ('public.app_versions_readable_app_ids()', 'anon_and_authenticated'),
    ('public.apps_readable_app_ids()', 'anon_and_authenticated'),
    ('public.audit_logs_allowed_orgs()', 'anon_and_authenticated'),
    ('public.channel_forced_devices_denied_channel_ids()', 'anon_and_authenticated'),
    ('public.channel_forced_devices_readable_channel_ids()', 'anon_and_authenticated'),
    ('public.channel_permission_override_readable_channel_ids()', 'authenticated'),
    ('public.channel_read_denied_channel_ids()', 'anon_and_authenticated'),
    ('public.channel_readable_channel_ids()', 'anon_and_authenticated'),
    ('public.check_domain_sso(text)', 'anon_and_authenticated'),
    ('public.check_org_members_2fa_enabled(uuid)', 'anon_and_authenticated'),
    ('public.check_org_members_password_policy(uuid)', 'anon_and_authenticated'),
    ('public.cli_check_permission(text, text, uuid, text, bigint)', 'anon_and_authenticated'),
    ('public.count_non_compliant_bundles(uuid, text)', 'authenticated'),
    ('public.current_user_member_org_ids()', 'authenticated'),
    ('public.delete_group_with_bindings(uuid)', 'authenticated'),
    ('public.delete_non_compliant_bundles(uuid, text)', 'authenticated'),
    ('public.delete_org_member_role(uuid, uuid)', 'authenticated'),
    ('public.delete_user()', 'authenticated'),
    ('public.dismiss_getting_started(character varying)', 'authenticated'),
    ('public.exist_app(character varying)', 'anon_and_authenticated'),
    ('public.exist_app_v2(character varying)', 'anon_and_authenticated'),
    ('public.exist_app_versions(character varying, character varying)', 'anon_and_authenticated'),
    ('public.exist_app_versions(character varying, character varying, text)', 'anon_and_authenticated'),
    ('public.find_best_plan_v3(bigint, double precision, double precision, bigint)', 'anon_and_authenticated'),
    ('public.get_accessible_apps_for_apikey_v2(text)', 'anon_and_authenticated'),
    ('public.get_account_removal_date()', 'authenticated'),
    ('public.get_app_access_rbac(uuid)', 'authenticated'),
    ('public.get_app_cicd_encryption_policy(character varying)', 'authenticated'),
    ('public.get_app_metrics(uuid)', 'authenticated'),
    ('public.get_app_metrics(uuid, character varying, date, date)', 'anon_and_authenticated'),
    ('public.get_app_metrics(uuid, date, date)', 'anon_and_authenticated'),
    ('public.get_app_stats_refresh_state(character varying)', 'authenticated'),
    ('public.get_app_versions(character varying, character varying, text)', 'anon_and_authenticated'),
    ('public.get_bundle_channel_removals(text, bigint, integer, boolean, text[])', 'authenticated'),
    ('public.get_channel_current_bundle_rbac(character varying, bigint)', 'anon_and_authenticated'),
    ('public.get_current_plan_max_org(uuid)', 'authenticated'),
    ('public.get_current_plan_name_org(uuid)', 'authenticated'),
    ('public.get_cycle_info_org(uuid)', 'authenticated'),
    ('public.get_global_metrics(uuid)', 'anon_and_authenticated'),
    ('public.get_global_metrics(uuid, date, date)', 'anon_and_authenticated'),
    ('public.get_invite_by_magic_lookup(text)', 'anon_and_authenticated'),
    ('public.get_org_apikeys(uuid)', 'authenticated'),
    ('public.get_org_apps_with_last_upload(uuid, text, text, boolean, integer, integer)', 'anon_and_authenticated'),
    ('public.get_org_members(uuid)', 'anon_and_authenticated'),
    ('public.get_org_members_rbac(uuid)', 'authenticated'),
    ('public.get_org_perm_for_apikey(text, text)', 'authenticated'),
    ('public.get_org_perm_for_apikey_v2(text, text)', 'authenticated'),
    ('public.get_org_stats_refresh_state(uuid)', 'authenticated'),
    ('public.get_org_storage_usage(uuid)', 'authenticated'),
    ('public.get_org_terminal_time_unit(uuid, timestamp with time zone, timestamp with time zone)', 'authenticated'),
    ('public.get_org_user_access_rbac(uuid, uuid)', 'authenticated'),
    ('public.get_organization_cli_warnings(uuid, text)', 'anon_and_authenticated'),
    ('public.get_orgs_v6()', 'anon_and_authenticated'),
    ('public.get_orgs_v7()', 'anon_and_authenticated'),
    ('public.get_plan_usage_percent_detailed(uuid)', 'authenticated'),
    ('public.get_plan_usage_percent_detailed(uuid, date, date)', 'authenticated'),
    ('public.get_public_builder_metrics()', 'anon_and_authenticated'),
    ('public.get_sso_enforcement_by_domain(text)', 'anon_and_authenticated'),
    ('public.get_total_app_storage_size_orgs(uuid, character varying)', 'anon_and_authenticated'),
    ('public.get_total_metrics()', 'authenticated'),
    ('public.get_total_storage_size_org(uuid)', 'anon_and_authenticated'),
    ('public.get_user_id(text)', 'anon_and_authenticated'),
    ('public.get_user_id(text, text)', 'authenticated'),
    ('public.get_user_main_org_id(uuid)', 'authenticated'),
    ('public.get_user_main_org_id_by_app_id(text)', 'anon_and_authenticated'),
    ('public.get_user_org_ids()', 'anon_and_authenticated'),
    ('public.groups_is_insert_returning_row(uuid, uuid)', 'anon_and_authenticated'),
    ('public.has_2fa_enabled()', 'anon_and_authenticated'),
    ('public.has_usage_credits_org(uuid)', 'anon_and_authenticated'),
    ('public.has_usage_credits_org(uuid, character varying)', 'anon_and_authenticated'),
    ('public.invite_user_to_org_rbac(character varying, uuid, text)', 'authenticated'),
    ('public.is_account_disabled(uuid)', 'authenticated'),
    ('public.is_allowed_action_org(uuid)', 'anon_and_authenticated'),
    ('public.is_allowed_action_org_action(uuid, public.action_type[])', 'anon_and_authenticated'),
    ('public.is_allowed_action_org_action(uuid, public.action_type[], character varying)', 'anon_and_authenticated'),
    ('public.is_allowed_capgkey(text, text[])', 'anon_and_authenticated'),
    ('public.is_allowed_capgkey(text, text[], character varying)', 'anon_and_authenticated'),
    ('public.is_app_owner(text, character varying)', 'anon_and_authenticated'),
    ('public.is_app_owner(uuid, character varying)', 'anon_and_authenticated'),
    ('public.is_canceled_org(uuid)', 'anon_and_authenticated'),
    ('public.is_current_user_group_member(uuid)', 'authenticated'),
    ('public.is_good_plan_v5_org(uuid)', 'anon_and_authenticated'),
    ('public.is_member_of_org(uuid, uuid)', 'authenticated'),
    ('public.is_not_deleted(character varying)', 'anon_and_authenticated'),
    ('public.is_onboarded_org(uuid)', 'anon_and_authenticated'),
    ('public.is_onboarding_needed_org(uuid)', 'anon_and_authenticated'),
    ('public.is_org_yearly(uuid)', 'anon_and_authenticated'),
    ('public.is_paying_and_good_plan_org(uuid)', 'anon_and_authenticated'),
    ('public.is_paying_and_good_plan_org_action(uuid, public.action_type[])', 'authenticated'),
    ('public.is_paying_and_good_plan_org_action(uuid, public.action_type[], character varying)', 'authenticated'),
    ('public.is_paying_org(uuid)', 'anon_and_authenticated'),
    ('public.is_platform_admin()', 'authenticated'),
    ('public.is_trial_org(uuid)', 'anon_and_authenticated'),
    ('public.mark_onboarding_feature_started(character varying, text)', 'authenticated'),
    ('public.org_member_readable_org_ids()', 'anon_and_authenticated'),
    ('public.orgs_admin_org_ids()', 'anon_and_authenticated'),
    ('public.orgs_readable_org_ids()', 'anon_and_authenticated'),
    ('public.rbac_check_permission(text, uuid, character varying, bigint)', 'authenticated'),
    ('public.rbac_check_permission_direct(text, uuid, uuid, character varying, bigint, text)', 'authenticated'),
    ('public.rbac_check_permission_direct_no_password_policy(text, uuid, uuid, character varying, bigint, text)', 'authenticated'),
    ('public.rbac_check_permission_no_password_policy(text, uuid, character varying, bigint)', 'authenticated'),
    ('public.rbac_check_permission_request(text, uuid, character varying, bigint)', 'anon_and_authenticated'),
    ('public.read_native_active_devices_summary(character varying, timestamp without time zone, timestamp without time zone)', 'anon_and_authenticated'),
    ('public.read_native_daily_platform_active(character varying, timestamp without time zone, timestamp without time zone)', 'anon_and_authenticated'),
    ('public.read_native_version_usage(character varying, timestamp without time zone, timestamp without time zone)', 'anon_and_authenticated'),
    ('public.readable_app_version_ids()', 'anon_and_authenticated'),
    ('public.readable_group_ids()', 'anon_and_authenticated'),
    ('public.readable_org_customer_ids()', 'anon_and_authenticated'),
    ('public.record_app_cicd_setup(character varying, text, uuid, jsonb)', 'authenticated'),
    ('public.regenerate_hashed_apikey(bigint)', 'anon_and_authenticated'),
    ('public.reject_access_due_to_2fa_for_app(character varying)', 'anon_and_authenticated'),
    ('public.reject_access_due_to_2fa_for_org(uuid)', 'anon_and_authenticated'),
    ('public.request_actor_email_adress()', 'anon_and_authenticated'),
    ('public.request_actor_user_id()', 'anon_and_authenticated'),
    ('public.request_app_chart_refresh(character varying)', 'authenticated'),
    ('public.request_has_app_read_access(uuid, character varying)', 'anon_and_authenticated'),
    ('public.request_has_org_or_app_read_access(uuid, character varying)', 'anon_and_authenticated'),
    ('public.request_has_org_read_access(uuid)', 'anon_and_authenticated'),
    ('public.request_org_chart_refresh(uuid)', 'authenticated'),
    ('public.rescind_invitation(text, uuid)', 'authenticated'),
    ('public.restore_deleted_account()', 'authenticated'),
    ('public.role_bindings_readable_ids()', 'authenticated'),
    ('public.transfer_app(character varying, uuid)', 'authenticated'),
    ('public.update_org_invite_role_rbac(uuid, uuid, text)', 'authenticated'),
    ('public.update_org_member_role(uuid, uuid, text)', 'authenticated'),
    ('public.update_tmp_invite_role_rbac(uuid, text, text)', 'authenticated'),
    ('public.usage_credit_readable_org_ids()', 'anon_and_authenticated'),
    ('public.user_has_app_update_user_roles(uuid, uuid)', 'authenticated'),
    ('public.user_has_role_in_app(uuid, uuid)', 'authenticated'),
    ('public.verify_getting_started(character varying)', 'authenticated'),
    ('public.verify_mfa()', 'anon_and_authenticated'),
    ('rbac_internal.assert_assignable_org_invite_role_exists(text)', 'authenticated'),
    ('rbac_internal.assert_invite_role_update_permission(uuid, text)', 'authenticated'),
    ('rbac_internal.channel_override_principal_in_org(text, uuid, uuid)', 'authenticated'),
    ('rbac_internal.deploy_history_allowed_app_ids()', 'authenticated'),
    ('rbac_internal.deploy_history_allowed_channel_ids()', 'authenticated'),
    ('rbac_internal.deploy_history_allowed_org_ids()', 'authenticated'),
    ('rbac_internal.deploy_history_channel_candidates()', 'authenticated'),
    ('rbac_internal.deploy_history_denied_channel_ids()', 'authenticated'),
    ('rbac_internal.role_binding_principal_allowed_for_org(text, uuid, uuid, text)', 'authenticated');

  UPDATE secdef_client_allowlist
  SET fn_oid = pg_catalog.to_regprocedure(signature);

  SELECT string_agg(signature, ', ') INTO missing
  FROM secdef_client_allowlist
  WHERE fn_oid IS NULL;

  IF missing IS NOT NULL THEN
    RAISE EXCEPTION 'secdef client allowlist: functions not found: %', missing;
  END IF;

  FOR fn IN
    SELECT p.oid::regprocedure AS signature, allow.client_roles
    FROM pg_catalog.pg_proc AS p
    INNER JOIN pg_catalog.pg_namespace AS n ON n.oid = p.pronamespace
    LEFT JOIN secdef_client_allowlist AS allow ON allow.fn_oid = p.oid
    WHERE p.prosecdef
      AND n.nspname NOT IN (
        'pg_catalog', 'information_schema', 'auth', 'storage', 'extensions',
        'graphql', 'graphql_public', 'realtime', 'supabase_functions', 'vault',
        'pgsodium', 'net', 'cron', 'pgbouncer', 'pgmq', 'tests'
      )
      AND NOT EXISTS (
        SELECT 1 FROM pg_catalog.pg_depend AS d
        WHERE d.classid = 'pg_catalog.pg_proc'::regclass
          AND d.objid = p.oid
          AND d.deptype = 'e'
      )
      AND (
        allow.fn_oid IS NOT NULL
        OR pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE')
        OR pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE')
      )
  LOOP
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC, anon, authenticated', fn.signature);

    IF fn.client_roles = 'anon_and_authenticated' THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO anon, authenticated', fn.signature);
    ELSIF fn.client_roles = 'authenticated' THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', fn.signature);
    END IF;
  END LOOP;
END;
$$;
