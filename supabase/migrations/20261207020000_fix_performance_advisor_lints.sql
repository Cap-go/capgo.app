-- Supabase Performance and Security Advisor lints (2026-12-06):
-- 1. duplicate_index: auth_cf.schema_migrations has a primary key and an identical unique index
--    (schema_migrations_version_idx, created by GoTrue's migrator only when it creates the table).
--    Drop the extra index.
-- 2. rls_enabled_no_policy: the GoTrue tables in auth_cf have RLS on and no policy. That is already
--    deny-all for anon and authenticated (they have no grants either); GoTrue owns the tables and
--    postgres/service_role bypass RLS. Add an explicit restrictive deny-all policy so the intent is
--    visible and the lint clears. Nothing that reads auth_cf today changes behaviour.
-- 3. unindexed_foreign_keys: add a covering index for each listed foreign key, so deletes of the
--    referenced row (orgs, apps, users, roles...) do not scan the referencing table.
-- 4. no_primary_key: daily_version gets its existing (app_id, date, version_name) unique key promoted
--    to a primary key (reads keep working while the index builds); version_usage (empty in
--    production, used by self-host and tests) gets an identity id.
-- The auth_cf steps only touch real tables: outside production auth_cf holds views of auth.
-- "unused_index" lints are left alone on purpose: production statistics restarted on 2026-12-05,
-- so "never used" there means "not used in the last day".

-- 1. Duplicate index
DO $$
BEGIN
  IF to_regclass('auth_cf.schema_migrations_version_idx') IS NOT NULL
    AND EXISTS (
      SELECT 1 FROM pg_constraint
      WHERE conrelid = to_regclass('auth_cf.schema_migrations')
        AND contype = 'p'
    ) THEN
    DROP INDEX auth_cf.schema_migrations_version_idx;
  END IF;
END
$$;

-- 2. Explicit deny-all policy on auth_cf tables with RLS on and no policy
DO $$
DECLARE
  tbl regclass;
BEGIN
  FOR tbl IN
    SELECT c.oid::regclass
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'auth_cf'
      AND c.relkind IN ('r', 'p')
      AND c.relrowsecurity
      AND NOT EXISTS (SELECT 1 FROM pg_policy p WHERE p.polrelid = c.oid)
  LOOP
    EXECUTE format(
      'CREATE POLICY deny_all_api_roles ON %s AS RESTRICTIVE FOR ALL TO anon, authenticated USING (false) WITH CHECK (false)',
      tbl
    );
  END LOOP;
END
$$;

-- 3. Covering indexes for foreign keys
CREATE INDEX IF NOT EXISTS idx_ai_release_usage_daily_org_id ON public.ai_release_usage_daily (org_id);
CREATE INDEX IF NOT EXISTS idx_apikey_global_permissions_granted_by ON public.apikey_global_permissions (granted_by);
CREATE INDEX IF NOT EXISTS idx_cancel_save_offers_credit_grant_id ON public.cancel_save_offers (credit_grant_id);
CREATE INDEX IF NOT EXISTS idx_cancel_save_offers_org_id ON public.cancel_save_offers (org_id);
CREATE INDEX IF NOT EXISTS idx_channel_devices_owner_org ON public.channel_devices (owner_org);
CREATE INDEX IF NOT EXISTS idx_compatibility_events_org_id ON public.compatibility_events (org_id);
CREATE INDEX IF NOT EXISTS idx_notification_app_settings_owner_org_app_id ON public.notification_app_settings (owner_org, app_id);
CREATE INDEX IF NOT EXISTS idx_notification_campaigns_owner_org_app_id ON public.notification_campaigns (owner_org, app_id);
CREATE INDEX IF NOT EXISTS idx_notification_provider_configs_owner_org_app_id ON public.notification_provider_configs (owner_org, app_id);
CREATE INDEX IF NOT EXISTS idx_onboarding_demo_data_owner_org ON public.onboarding_demo_data (owner_org);
CREATE INDEX IF NOT EXISTS idx_permissions_bundle_id ON public.permissions (bundle_id);
CREATE INDEX IF NOT EXISTS idx_role_bindings_app_id ON public.role_bindings (app_id);
CREATE INDEX IF NOT EXISTS idx_role_bindings_bundle_id ON public.role_bindings (bundle_id);
CREATE INDEX IF NOT EXISTS idx_role_bindings_channel_id ON public.role_bindings (channel_id);
CREATE INDEX IF NOT EXISTS idx_role_bindings_org_id ON public.role_bindings (org_id);
CREATE INDEX IF NOT EXISTS idx_role_bindings_role_id ON public.role_bindings (role_id);
CREATE INDEX IF NOT EXISTS idx_role_hierarchy_child_role_id ON public.role_hierarchy (child_role_id);
CREATE INDEX IF NOT EXISTS idx_role_permissions_permission_id ON public.role_permissions (permission_id);
CREATE INDEX IF NOT EXISTS idx_simulator_sessions_requested_by ON public.simulator_sessions (requested_by);
CREATE INDEX IF NOT EXISTS idx_sso_provider_org_links_linked_by ON public.sso_provider_org_links (linked_by);
CREATE INDEX IF NOT EXISTS idx_user_password_compliance_org_id ON public.user_password_compliance (org_id);
CREATE INDEX IF NOT EXISTS idx_webhooks_created_by ON public.webhooks (created_by);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_class WHERE oid = to_regclass('auth_cf.mfa_challenges') AND relkind = 'r') THEN
    CREATE INDEX IF NOT EXISTS mfa_challenges_factor_id_idx ON auth_cf.mfa_challenges (factor_id);
  END IF;
  IF EXISTS (SELECT 1 FROM pg_class WHERE oid = to_regclass('auth_cf.oauth_authorizations') AND relkind = 'r') THEN
    CREATE INDEX IF NOT EXISTS oauth_authorizations_client_id_idx ON auth_cf.oauth_authorizations (client_id);
    CREATE INDEX IF NOT EXISTS oauth_authorizations_user_id_idx ON auth_cf.oauth_authorizations (user_id);
  END IF;
  IF EXISTS (SELECT 1 FROM pg_class WHERE oid = to_regclass('auth_cf.saml_relay_states') AND relkind = 'r') THEN
    CREATE INDEX IF NOT EXISTS saml_relay_states_flow_state_id_idx ON auth_cf.saml_relay_states (flow_state_id);
  END IF;
END
$$;

-- 4. Primary keys
-- Build the unique index first (SHARE lock: reads continue, writes wait), then promote it.
CREATE UNIQUE INDEX IF NOT EXISTS daily_version_pkey ON public.daily_version (app_id, date, version_name);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.daily_version'::regclass AND contype = 'p'
  ) THEN
    ALTER TABLE public.daily_version
      ADD CONSTRAINT daily_version_pkey PRIMARY KEY USING INDEX daily_version_pkey;
  END IF;
END
$$;

ALTER TABLE public.daily_version DROP CONSTRAINT IF EXISTS daily_version_app_date_version_name_key;

ALTER TABLE public.version_usage
  ADD COLUMN IF NOT EXISTS id bigint GENERATED BY DEFAULT AS IDENTITY;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.version_usage'::regclass AND contype = 'p'
  ) THEN
    ALTER TABLE public.version_usage ADD CONSTRAINT version_usage_pkey PRIMARY KEY (id);
  END IF;
END
$$;
