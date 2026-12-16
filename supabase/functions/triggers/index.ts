// Ensure `supabase functions deploy --use-api` always includes the bundled
// pure-JS Reylo runtime referenced by `supabase/functions/deno.json`.
// Any future Supabase Edge Function importing `reylo/module` needs this import too.
// Reylo types are checked via tsc/node_modules, not `deno check`.
import '../_backend/utils/reylo_module.generated.js'
import { app as canceled_org_retention_alerts } from '../_backend/triggers/canceled_org_retention_alerts.ts'
import { app as credit_usage_alerts } from '../_backend/triggers/credit_usage_alerts.ts'
import { app as credit_usage_posthog } from '../_backend/triggers/credit_usage_posthog.ts'
import { app as cron_bandwidth_zone } from '../_backend/triggers/cron_bandwidth_zone.ts'
import { app as cron_clean_orphan_images } from '../_backend/triggers/cron_clean_orphan_images.ts'
import { app as cron_delta_storage_gc } from '../_backend/triggers/cron_delta_storage_gc.ts'
import { app as cron_clear_versions } from '../_backend/triggers/cron_clear_versions.ts'
import { app as cron_email } from '../_backend/triggers/cron_email.ts'
import { app as cron_onboarding_refresh_apps } from '../_backend/triggers/cron_onboarding_refresh_apps.ts'
import { app as cron_reconcile_build_status } from '../_backend/triggers/cron_reconcile_build_status.ts'
import { app as cron_review_hold_release } from '../_backend/triggers/cron_review_hold_release.ts'
import { app as cron_rollout_auto_pause } from '../_backend/triggers/cron_rollout_auto_pause.ts'
import { app as cron_stat_app } from '../_backend/triggers/cron_stat_app.ts'
import { app as cron_stat_org } from '../_backend/triggers/cron_stat_org.ts'
import { app as cron_sync_sub } from '../_backend/triggers/cron_sync_sub.ts'
import { app as http_dispatch } from '../_backend/triggers/http_dispatch.ts'
import { app as on_app_create } from '../_backend/triggers/on_app_create.ts'
import { app as on_app_delete } from '../_backend/triggers/on_app_delete.ts'
import { app as on_app_update } from '../_backend/triggers/on_app_update.ts'
import { app as on_channel_update } from '../_backend/triggers/on_channel_update.ts'
import { app as on_deploy_history_create } from '../_backend/triggers/on_deploy_history_create.ts'
import { app as on_manifest_create } from '../_backend/triggers/on_manifest_create.ts'
import { app as on_org_update } from '../_backend/triggers/on_org_update.ts'
import { app as on_organization_create } from '../_backend/triggers/on_organization_create.ts'
import { app as on_organization_delete } from '../_backend/triggers/on_organization_delete.ts'
import { app as on_user_create } from '../_backend/triggers/on_user_create.ts'
import { app as on_user_delete } from '../_backend/triggers/on_user_delete.ts'
import { app as on_user_org_access } from '../_backend/triggers/on_user_org_access.ts'
import { app as on_user_update } from '../_backend/triggers/on_user_update.ts'
import { app as on_version_create } from '../_backend/triggers/on_version_create.ts'
import { app as on_version_delete } from '../_backend/triggers/on_version_delete.ts'
import { app as on_version_update } from '../_backend/triggers/on_version_update.ts'
import { app as pluginNotifications } from '../_backend/triggers/plugin_notifications.ts'
import { app as send_email } from '../_backend/triggers/send_email.ts'
import { app as stripe_event } from '../_backend/triggers/stripe_event.ts'
import { app as stripe_event_us } from '../_backend/triggers/stripe_event_us.ts'
import { app as sync_trial_plan_schedule } from '../_backend/triggers/sync_trial_plan_schedule.ts'
import { app as plugin_state_sync } from '../_backend/triggers/plugin_state_sync.ts'
import { app as updates_cache_purge } from '../_backend/triggers/updates_cache_purge.ts'
import { app as webhook_delivery } from '../_backend/triggers/webhook_delivery.ts'
import { app as webhook_dispatcher } from '../_backend/triggers/webhook_dispatcher.ts'
import { createAllCatch, createHono } from '../_backend/utils/hono.ts'
import { version } from '../_backend/utils/version.ts'

const functionName = 'triggers'
const appGlobal = createHono(functionName, version)

// Readiness probe for local stacks and CI (the queue consumer that used to answer it is gone).
appGlobal.get('/health', c => c.text('OK', 200))
appGlobal.route('/cron_email', cron_email)
appGlobal.route('/on_channel_update', on_channel_update)
appGlobal.route('/on_user_create', on_user_create)
appGlobal.route('/on_user_update', on_user_update)
appGlobal.route('/on_user_delete', on_user_delete)
appGlobal.route('/on_user_org_access', on_user_org_access)
appGlobal.route('/on_app_create', on_app_create)
appGlobal.route('/on_app_delete', on_app_delete)
appGlobal.route('/on_app_update', on_app_update)
appGlobal.route('/on_version_create', on_version_create)
appGlobal.route('/on_version_update', on_version_update)
appGlobal.route('/on_version_delete', on_version_delete)
appGlobal.route('/on_manifest_create', on_manifest_create)
appGlobal.route('/stripe_event', stripe_event)
appGlobal.route('/stripe_event_us', stripe_event_us)
appGlobal.route('/sync_trial_plan_schedule', sync_trial_plan_schedule)
appGlobal.route('/updates_cache_purge', updates_cache_purge)
// Forwards to the Cloudflare API worker, which holds the PLUGIN_STATE binding.
appGlobal.route('/plugin_state_sync', plugin_state_sync)
appGlobal.route('/on_organization_create', on_organization_create)
appGlobal.route('/on_org_update', on_org_update)
appGlobal.route('/cron_stat_app', cron_stat_app)
appGlobal.route('/cron_stat_org', cron_stat_org)
appGlobal.route('/cron_sync_sub', cron_sync_sub)
appGlobal.route('/cron_clear_versions', cron_clear_versions)
appGlobal.route('/cron_clean_orphan_images', cron_clean_orphan_images)
appGlobal.route('/cron_bandwidth_zone', cron_bandwidth_zone)
appGlobal.route('/cron_delta_storage_gc', cron_delta_storage_gc)
appGlobal.route('/cron_reconcile_build_status', cron_reconcile_build_status)
appGlobal.route('/cron_review_hold_release', cron_review_hold_release)
appGlobal.route('/cron_rollout_auto_pause', cron_rollout_auto_pause)
appGlobal.route('/cron_onboarding_refresh_apps', cron_onboarding_refresh_apps)
appGlobal.route('/canceled_org_retention_alerts', canceled_org_retention_alerts)
appGlobal.route('/credit_usage_alerts', credit_usage_alerts)
appGlobal.route('/credit_usage_posthog', credit_usage_posthog)
appGlobal.route('/on_organization_delete', on_organization_delete)
appGlobal.route('/on_deploy_history_create', on_deploy_history_create)
appGlobal.route('/plugin_notifications', pluginNotifications)
appGlobal.route('/http_dispatch', http_dispatch)
appGlobal.route('/send_email', send_email)
appGlobal.route('/webhook_delivery', webhook_delivery)
appGlobal.route('/webhook_dispatcher', webhook_dispatcher)

createAllCatch(appGlobal, functionName)
Deno.serve(appGlobal.fetch)
