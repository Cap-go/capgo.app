-- PlanetScale Insights schema recommendations: drop non-unique indexes whose
-- columns are a leading prefix of another index on the same table (kept index
-- in each comment). Fewer indexes to maintain on every write, same lookups.
-- auth_cf duplicates are left alone: GoTrue's own migrations own that schema.
SET LOCAL lock_timeout = '5s';

DROP INDEX IF EXISTS public.idx_app_id_app_versions; -- idx_app_versions_app_deleted_created_at (app_id, ...)
DROP INDEX IF EXISTS public.idx_app_versions_created_at; -- idx_app_versions_created_at_app_id (created_at, app_id)
DROP INDEX IF EXISTS public.idx_app_versions_id; -- app_versions_pkey (id)
DROP INDEX IF EXISTS public.idx_app_versions_meta_id; -- app_versions_meta_pkey (id)
DROP INDEX IF EXISTS public.idx_apps_created_at; -- apps_created_at_onboarding_setup_source_idx (created_at, ...)
DROP INDEX IF EXISTS public.idx_audit_logs_org_id; -- idx_audit_logs_org_created (org_id, created_at DESC)
DROP INDEX IF EXISTS public.idx_build_requests_app; -- idx_build_requests_app_created_at (app_id, created_at)
DROP INDEX IF EXISTS public.channel_permission_overrides_principal_idx; -- channel_permission_overrides_unique (principal_type, principal_id, ...)
DROP INDEX IF EXISTS public.finx_channels_app_id; -- idx_channels_app_id_name (app_id, name)
DROP INDEX IF EXISTS public.idx_daily_build_time_app_date; -- daily_build_time_pkey (app_id, date)
DROP INDEX IF EXISTS public.idx_daily_mau_app_id_date; -- daily_mau_app_id_date_key (app_id, date)
DROP INDEX IF EXISTS public.daily_revenue_metrics_date_id_idx; -- daily_revenue_metrics_pkey (date_id, customer_id)
DROP INDEX IF EXISTS public.idx_daily_version_app_id; -- daily_version_pkey (app_id, date, version_name)
DROP INDEX IF EXISTS public.idx_daily_version_app_id_date; -- daily_version_pkey (app_id, date, version_name)
DROP INDEX IF EXISTS public.deploy_history_channel_id_idx; -- deploy_history_channel_app_idx (channel_id, app_id)
DROP INDEX IF EXISTS public.idx_notification_app_settings_owner_org; -- idx_notification_app_settings_owner_org_app_id (owner_org, app_id)
DROP INDEX IF EXISTS public.idx_notification_campaigns_owner_org; -- idx_notification_campaigns_owner_org_app_id (owner_org, app_id)
DROP INDEX IF EXISTS public.idx_notification_provider_configs_owner_org; -- idx_notification_provider_configs_owner_org_app_id (owner_org, app_id)
DROP INDEX IF EXISTS public.idx_usage_credit_transactions_org_id; -- idx_usage_credit_transactions_org_time (org_id, occurred_at DESC)
DROP INDEX IF EXISTS public.idx_usage_overage_events_org_id; -- idx_usage_overage_events_org_time (org_id, created_at DESC)
