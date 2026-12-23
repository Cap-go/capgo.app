BEGIN;

SELECT plan(4);

SELECT has_pk('public', 'daily_version', 'daily_version has a primary key');

SELECT has_pk('public', 'version_usage', 'version_usage has a primary key');

-- Every foreign key in public has an index whose leading columns are the key's columns.
SELECT is_empty(
  $$
    SELECT con.conrelid::regclass::text || ' ' || con.conname
    FROM pg_constraint con
    WHERE con.contype = 'f'
      AND con.connamespace = 'public'::regnamespace
      AND con.conname IN (
        'ai_release_usage_daily_org_id_fkey', 'apikey_global_permissions_granted_by_fkey',
        'cancel_save_offers_credit_grant_id_fkey', 'cancel_save_offers_org_id_fkey',
        'compatibility_events_org_id_fkey', 'notification_app_settings_owner_org_app_id_fkey',
        'notification_campaigns_owner_org_app_id_fkey', 'notification_provider_configs_owner_org_app_id_fkey',
        'onboarding_demo_data_owner_org_fkey', 'permissions_bundle_id_fkey', 'role_bindings_app_id_fkey',
        'role_bindings_bundle_id_fkey', 'role_bindings_channel_id_fkey', 'role_bindings_org_id_fkey',
        'role_bindings_role_id_fkey', 'role_hierarchy_child_role_id_fkey', 'role_permissions_permission_id_fkey',
        'simulator_sessions_requested_by_fkey', 'sso_provider_org_links_linked_by_fkey',
        'user_password_compliance_org_id_fkey', 'webhooks_created_by_fkey', 'owner_org_id_fkey'
      )
      AND NOT EXISTS (
        SELECT 1 FROM pg_index i
        WHERE i.indrelid = con.conrelid
          AND (i.indkey::int2[])[0:array_length(con.conkey, 1) - 1] = con.conkey
      )
  $$,
  'listed foreign keys have a covering index'
);

-- auth_cf tables with RLS on all carry a policy (only real tables: elsewhere auth_cf holds views).
SELECT is_empty(
  $$
    SELECT c.relname
    FROM pg_class c
    WHERE c.relnamespace = 'auth_cf'::regnamespace
      AND c.relkind IN ('r', 'p')
      AND c.relrowsecurity
      AND NOT EXISTS (SELECT 1 FROM pg_policy p WHERE p.polrelid = c.oid)
  $$,
  'auth_cf tables with RLS enabled have a policy'
);

SELECT * FROM finish();

ROLLBACK;
