-- Guards migration 20261215160000_secdef_client_execute_allowlist.sql: clients
-- (PUBLIC, anon, authenticated) may execute only the SECURITY DEFINER
-- functions listed here, and anon only those marked true.
--
-- A new client-callable SECURITY DEFINER function must be added below
-- (signature as accepted by to_regprocedure, schema-qualified). Anything else
-- needs REVOKE ALL ON FUNCTION ... FROM PUBLIC, anon, authenticated.
BEGIN;

SELECT plan(7);

CREATE TEMP TABLE secdef_client_allowlist (
  signature text PRIMARY KEY,
  anon_allowed boolean NOT NULL
);

INSERT INTO secdef_client_allowlist (signature, anon_allowed) VALUES
  ('public.accept_invitation_to_org(uuid)', false),
  ('public.acknowledge_compatibility_event(bigint, text)', false),
  ('public.app_versions_readable_app_ids()', true),
  ('public.apps_readable_app_ids()', true),
  ('public.audit_logs_allowed_orgs()', true),
  ('public.channel_forced_devices_denied_channel_ids()', true),
  ('public.channel_forced_devices_manageable_scopes()', true),
  ('public.channel_forced_devices_readable_channel_ids()', true),
  ('public.channel_permission_override_readable_channel_ids()', false),
  ('public.channel_read_denied_channel_ids()', true),
  ('public.channel_readable_channel_ids()', true),
  ('public.check_domain_sso(text)', true),
  ('public.check_org_members_2fa_enabled(uuid)', true),
  ('public.check_org_members_password_policy(uuid)', true),
  ('public.cli_check_permission(text, text, uuid, text, bigint)', true),
  ('public.count_non_compliant_bundles(uuid, text)', false),
  ('public.current_user_member_org_ids()', false),
  ('public.delete_group_with_bindings(uuid)', false),
  ('public.delete_non_compliant_bundles(uuid, text)', false),
  ('public.delete_org_member_role(uuid, uuid)', false),
  ('public.delete_user()', false),
  ('public.dismiss_getting_started(character varying)', false),
  ('public.exist_app(character varying)', true),
  ('public.exist_app_v2(character varying)', true),
  ('public.exist_app_versions(character varying, character varying)', true),
  ('public.exist_app_versions(character varying, character varying, text)', true),
  ('public.find_best_plan_v3(bigint, double precision, double precision, bigint)', true),
  ('public.get_accessible_apps_for_apikey_v2(text)', true),
  ('public.get_account_removal_date()', false),
  ('public.get_app_access_rbac(uuid)', false),
  ('public.get_app_cicd_encryption_policy(character varying)', false),
  ('public.get_app_list_org_ids()', true),
  ('public.get_app_metrics(uuid)', false),
  ('public.get_app_metrics(uuid, character varying, date, date)', true),
  ('public.get_app_metrics(uuid, date, date)', true),
  ('public.get_app_stats_refresh_state(character varying)', false),
  ('public.get_app_versions(character varying, character varying, text)', true),
  ('public.get_bundle_channel_removals(text, bigint, integer, boolean, text[])', false),
  ('public.get_channel_current_bundle_rbac(character varying, bigint)', true),
  ('public.get_channel_permission_override_state(character varying, bigint, text, uuid, text)', false),
  ('public.get_current_plan_max_org(uuid)', false),
  ('public.get_current_plan_name_org(uuid)', false),
  ('public.get_cycle_info_org(uuid)', false),
  ('public.get_global_metrics(uuid)', true),
  ('public.get_global_metrics(uuid, date, date)', true),
  ('public.get_invite_by_magic_lookup(text)', true),
  ('public.get_org_apikeys(uuid)', false),
  ('public.get_org_apps_with_last_upload(uuid, text, text, boolean, integer, integer)', true),
  ('public.get_org_members(uuid)', true),
  ('public.get_org_members_rbac(uuid)', false),
  ('public.get_org_perm_for_apikey(text, text)', false),
  ('public.get_org_perm_for_apikey_v2(text, text)', false),
  ('public.get_org_stats_refresh_state(uuid)', false),
  ('public.get_org_storage_usage(uuid)', false),
  ('public.get_org_terminal_time_unit(uuid, timestamp with time zone, timestamp with time zone)', false),
  ('public.get_org_user_access_rbac(uuid, uuid)', false),
  ('public.get_organization_cli_warnings(uuid, text)', true),
  ('public.get_orgs_v6()', true),
  ('public.get_orgs_v7()', true),
  ('public.get_plan_usage_percent_detailed(uuid)', false),
  ('public.get_plan_usage_percent_detailed(uuid, date, date)', false),
  ('public.get_public_builder_metrics()', true),
  ('public.get_sso_enforcement_by_domain(text)', true),
  ('public.get_total_app_storage_size_orgs(uuid, character varying)', true),
  ('public.get_total_metrics()', false),
  ('public.get_total_storage_size_org(uuid)', true),
  ('public.get_user_id(text)', true),
  ('public.get_user_id(text, text)', false),
  ('public.get_user_main_org_id(uuid)', false),
  ('public.get_user_main_org_id_by_app_id(text)', true),
  ('public.get_user_org_ids()', true),
  ('public.groups_is_insert_returning_row(uuid, uuid)', true),
  ('public.has_2fa_enabled()', true),
  ('public.has_usage_credits_org(uuid)', true),
  ('public.has_usage_credits_org(uuid, character varying)', true),
  ('public.invite_user_to_org_rbac(character varying, uuid, text)', false),
  ('public.is_account_disabled(uuid)', false),
  ('public.is_allowed_action_org(uuid)', true),
  ('public.is_allowed_action_org_action(uuid, public.action_type[])', true),
  ('public.is_allowed_action_org_action(uuid, public.action_type[], character varying)', true),
  ('public.is_allowed_capgkey(text, text[])', true),
  ('public.is_allowed_capgkey(text, text[], character varying)', true),
  ('public.is_app_owner(text, character varying)', true),
  ('public.is_app_owner(uuid, character varying)', true),
  ('public.is_canceled_org(uuid)', true),
  ('public.is_current_user_group_member(uuid)', false),
  ('public.is_good_plan_v5_org(uuid)', true),
  ('public.is_member_of_org(uuid, uuid)', false),
  ('public.is_not_deleted(character varying)', true),
  ('public.is_onboarded_org(uuid)', true),
  ('public.is_onboarding_needed_org(uuid)', true),
  ('public.is_org_yearly(uuid)', true),
  ('public.is_paying_and_good_plan_org(uuid)', true),
  ('public.is_paying_and_good_plan_org_action(uuid, public.action_type[])', false),
  ('public.is_paying_and_good_plan_org_action(uuid, public.action_type[], character varying)', false),
  ('public.is_paying_org(uuid)', true),
  ('public.is_platform_admin()', false),
  ('public.is_trial_org(uuid)', true),
  ('public.mark_onboarding_feature_started(character varying, text)', false),
  ('public.org_member_readable_org_ids()', true),
  ('public.orgs_admin_org_ids()', true),
  ('public.orgs_readable_org_ids()', true),
  ('public.rbac_check_permission(text, uuid, character varying, bigint)', false),
  ('public.rbac_check_permission_direct(text, uuid, uuid, character varying, bigint, text)', false),
  ('public.rbac_check_permission_direct_no_password_policy(text, uuid, uuid, character varying, bigint, text)', false),
  ('public.rbac_check_permission_no_password_policy(text, uuid, character varying, bigint)', false),
  ('public.rbac_check_permission_request(text, uuid, character varying, bigint)', true),
  ('public.read_native_active_devices_summary(character varying, timestamp without time zone, timestamp without time zone)', true),
  ('public.read_native_daily_platform_active(character varying, timestamp without time zone, timestamp without time zone)', true),
  ('public.read_native_version_usage(character varying, timestamp without time zone, timestamp without time zone)', true),
  ('public.readable_app_version_ids()', true),
  ('public.readable_group_ids()', true),
  ('public.readable_org_customer_ids()', true),
  ('public.record_app_cicd_setup(character varying, text, uuid, jsonb)', false),
  ('public.regenerate_hashed_apikey(bigint)', true),
  ('public.reject_access_due_to_2fa_for_app(character varying)', true),
  ('public.reject_access_due_to_2fa_for_org(uuid)', true),
  ('public.request_actor_email_adress()', true),
  ('public.request_actor_user_id()', true),
  ('public.request_app_chart_refresh(character varying)', false),
  ('public.request_has_app_read_access(uuid, character varying)', true),
  ('public.request_has_org_or_app_read_access(uuid, character varying)', true),
  ('public.request_has_org_read_access(uuid)', true),
  ('public.request_org_chart_refresh(uuid)', false),
  ('public.rescind_invitation(text, uuid)', false),
  ('public.restore_deleted_account()', false),
  ('public.role_bindings_readable_ids()', false),
  ('public.transfer_app(character varying, uuid)', false),
  ('public.update_org_invite_role_rbac(uuid, uuid, text)', false),
  ('public.update_org_member_role(uuid, uuid, text)', false),
  ('public.update_tmp_invite_role_rbac(uuid, text, text)', false),
  ('public.usage_credit_readable_org_ids()', true),
  ('public.user_has_app_update_user_roles(uuid, uuid)', false),
  ('public.user_has_role_in_app(uuid, uuid)', false),
  ('public.verify_getting_started(character varying)', false),
  ('public.verify_mfa()', true),
  ('rbac_internal.assert_assignable_org_invite_role_exists(text)', false),
  ('rbac_internal.assert_invite_role_update_permission(uuid, text)', false),
  ('rbac_internal.channel_override_principal_allowed_for_org(text, uuid, bigint, uuid)', false),
  ('rbac_internal.channel_override_principal_in_org(text, uuid, uuid)', false),
  ('rbac_internal.channel_owner_unchanged_for_org(bigint, uuid)', false),
  ('rbac_internal.check_permissions_batch(jsonb)', false),
  ('rbac_internal.deploy_history_allowed_app_ids()', false),
  ('rbac_internal.deploy_history_allowed_channel_ids()', false),
  ('rbac_internal.deploy_history_allowed_org_ids()', false),
  ('rbac_internal.deploy_history_channel_candidates()', false),
  ('rbac_internal.deploy_history_denied_channel_ids()', false),
  ('rbac_internal.is_app_version_in_readable_apps(bigint, character varying[])', true),
  ('rbac_internal.role_binding_principal_allowed_for_org(text, uuid, uuid, text)', false);

CREATE TEMP VIEW secdef_in_scope AS
SELECT
  p.oid,
  p.oid::regprocedure::text AS signature,
  pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') AS anon_exec,
  pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') AS auth_exec,
  EXISTS (
    SELECT 1
    FROM pg_catalog.aclexplode(COALESCE(p.proacl, pg_catalog.acldefault('f', p.proowner))) AS acl
    WHERE acl.grantee = 0 AND acl.privilege_type = 'EXECUTE'
  ) AS public_exec,
  allow.anon_allowed
FROM pg_catalog.pg_proc AS p
INNER JOIN pg_catalog.pg_namespace AS n ON n.oid = p.pronamespace
LEFT JOIN secdef_client_allowlist AS allow
  ON pg_catalog.to_regprocedure(allow.signature) = p.oid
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
  );

SELECT is_empty(
  $$SELECT signature FROM secdef_client_allowlist
    WHERE pg_catalog.to_regprocedure(signature) IS NULL$$,
  'every allowlisted signature resolves to an existing function'
);

SELECT is_empty(
  $$SELECT signature FROM secdef_in_scope WHERE public_exec$$,
  'no SECURITY DEFINER function grants EXECUTE to PUBLIC'
);

SELECT is_empty(
  $$SELECT signature FROM secdef_in_scope
    WHERE (anon_exec OR auth_exec) AND anon_allowed IS NULL$$,
  'clients can execute only allowlisted SECURITY DEFINER functions'
);

SELECT is_empty(
  $$SELECT signature FROM secdef_in_scope
    WHERE anon_exec AND anon_allowed IS FALSE$$,
  'anon can execute only the SECURITY DEFINER functions allowlisted for anon'
);

SELECT is_empty(
  $$SELECT signature FROM secdef_in_scope
    WHERE anon_allowed IS NOT NULL AND NOT auth_exec$$,
  'authenticated keeps EXECUTE on every allowlisted function'
);

SELECT is_empty(
  $$SELECT signature FROM secdef_in_scope
    WHERE anon_allowed AND NOT anon_exec$$,
  'anon keeps EXECUTE on every function allowlisted for anon'
);

SELECT is_empty(
  $$SELECT acl.grantee::regrole::text
    FROM pg_catalog.pg_default_acl AS d
    CROSS JOIN LATERAL pg_catalog.aclexplode(d.defaclacl) AS acl
    WHERE d.defaclrole = 'postgres'::regrole
      AND d.defaclnamespace = 'public'::regnamespace
      AND d.defaclobjtype = 'f'
      AND acl.grantee IN ('anon'::regrole, 'authenticated'::regrole)$$,
  'new functions created by postgres in public do not default to anon/authenticated EXECUTE'
);

SELECT finish();

ROLLBACK;
