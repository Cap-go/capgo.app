import { app as accept_invitation } from '../_backend/private/accept_invitation.ts'
import { app as affonso_signup } from '../_backend/private/affonso_signup.ts'
import { app as assistant } from '../_backend/private/assistant.ts'
import { app as billing_region } from '../_backend/private/billing_region.ts'
import { app as plan_prices } from '../_backend/private/plan_prices.ts'
import { app as changelog } from '../_backend/private/changelog.ts'
import { app as bundle_install_stats } from '../_backend/private/bundle_install_stats.ts'
import { app as cli } from '../_backend/private/cli/index.ts'
import { app as channel_device } from '../_backend/private/channel_device.ts'
import { app as channel_impact } from '../_backend/private/channel_impact.ts'
import { app as channel_stats } from '../_backend/private/channel_stats.ts'
import { app as config } from '../_backend/private/config.ts'
import { app as console_data } from '../_backend/private/console_data.ts'
import { app as legacy_cli_rest } from '../_backend/private/legacy_cli_rest.ts'
import { app as configBuilder } from '../_backend/private/config_builder.ts'
import { app as create_device } from '../_backend/private/create_device.ts'
import { app as credits } from '../_backend/private/credits.ts'
import { app as customDomains } from '../_backend/private/custom_domains.ts'
import { app as deleted_failed_version } from '../_backend/private/delete_failed_version.ts'
import { app as devices_priv } from '../_backend/private/devices.ts'
import { app as download_link } from '../_backend/private/download_link.ts'
import { app as emailPreferences } from '../_backend/private/email_preferences.ts'
import { app as events } from '../_backend/private/events.ts'
import { app as groups } from '../_backend/private/groups.ts'
import { app as invite_existing_user_to_org } from '../_backend/private/invite_existing_user_to_org.ts'
import { app as invite_new_user_to_org } from '../_backend/private/invite_new_user_to_org.ts'
import { app as latency } from '../_backend/private/latency.ts'
import { app as legacy_channel_self } from '../_backend/private/legacy_channel_self.ts'
import { app as log_as } from '../_backend/private/log_as.ts'
import { app as agent_identity } from '../_backend/private/agent_identity.ts'
import { app as mcp_oauth } from '../_backend/private/mcp_oauth.ts'
import { app as native_observe_stats } from '../_backend/private/native_observe_stats.ts'
import { app as notification_self_proof } from '../_backend/private/notification_self_proof.ts'
import { app as observe } from '../_backend/private/observe.ts'
import { app as onboarding_ab_tests } from '../_backend/private/onboarding_ab_tests.ts'
import { app as onboarding_progress } from '../_backend/private/onboarding_progress.ts'
import { app as org_notification_stats } from '../_backend/private/org_notification_stats.ts'
import { app as organization_invitation } from '../_backend/private/organization_invitation.ts'
// Webapps API
import { app as plans } from '../_backend/private/plans.ts'
import { app as publicStats } from '../_backend/private/public_stats.ts'
import { app as release_live } from '../_backend/private/release_live.ts'
import { app as replay } from '../_backend/private/replay.ts'
import { app as request_manifest_upload } from '../_backend/private/request_manifest_upload.ts'
import { app as role_bindings } from '../_backend/private/role_bindings.ts'
import { app as roles } from '../_backend/private/roles.ts'
import { app as set_manifest } from '../_backend/private/set_manifest.ts'
import { app as set_org_email } from '../_backend/private/set_org_email.ts'
import { app as sso_check_domain } from '../_backend/private/sso/check-domain.ts'
import { app as sso_check_enforcement } from '../_backend/private/sso/check-enforcement.ts'
import { app as sso_prelink_internal } from '../_backend/private/sso/prelink-internal.ts'
import { app as sso_prelink } from '../_backend/private/sso/prelink.ts'
import { app as sso_providers } from '../_backend/private/sso/providers.ts'
import { app as sso_provision_user } from '../_backend/private/sso/provision-user.ts'
import { app as sso_sp_metadata } from '../_backend/private/sso/sp-metadata.ts'
import { app as sso_verify_dns } from '../_backend/private/sso/verify-dns.ts'
import { app as stats_priv } from '../_backend/private/stats.ts'
import { app as storeTop } from '../_backend/private/store_top.ts'
import { app as stripe_billing } from '../_backend/private/stripe_billing.ts'
import { app as stripe_checkout } from '../_backend/private/stripe_checkout.ts'
import { app as stripe_past_due } from '../_backend/private/stripe_past_due.ts'
import { app as simulator } from '../_backend/private/simulator.ts'
import { app as adminSecurityUpdates } from '../_backend/private/admin_security_updates.ts'
import { app as securityUpdates } from '../_backend/private/security_updates.ts'
import { app as stripe_portal } from '../_backend/private/stripe_portal.ts'
import { app as upload_link } from '../_backend/private/upload_link.ts'
import { app as validate_password_compliance } from '../_backend/private/validate_password_compliance.ts'
import { app as verify_email_otp } from '../_backend/private/verify_email_otp.ts'
import { app as website_preview } from '../_backend/private/website_preview.ts'
import { createAllCatch, createHono } from '../_backend/utils/hono.ts'
import { version } from '../_backend/utils/version.ts'

const functionName = 'private'
const appGlobal = createHono(functionName, version)

// Webapps API

appGlobal.route('/plans', plans)
appGlobal.route('/console', console_data)
appGlobal.route('/legacy_cli/rest', legacy_cli_rest)
appGlobal.route('/assistant', assistant)
appGlobal.route('/custom_domains', customDomains)
appGlobal.route('/credits', credits)
appGlobal.route('/store_top', storeTop)
appGlobal.route('/website_stats', publicStats)
appGlobal.route('/cli', cli)
appGlobal.route('/billing_region', billing_region)
appGlobal.route('/plan_prices', plan_prices)
appGlobal.route('/changelog', changelog)
appGlobal.route('/config', config)
appGlobal.route('/config/builder', configBuilder)
appGlobal.route('/devices', devices_priv)
appGlobal.route('/channel_device', channel_device)
appGlobal.route('/create_device', create_device)
appGlobal.route('/channel_impact', channel_impact)
appGlobal.route('/channel_stats', channel_stats)
appGlobal.route('/bundle_install_stats', bundle_install_stats)
appGlobal.route('/release_live', release_live)
appGlobal.route('/native_observe_stats', native_observe_stats)
appGlobal.route('/observe', observe)
appGlobal.route('/onboarding_ab_tests', onboarding_ab_tests)
appGlobal.route('/onboarding_progress', onboarding_progress)
appGlobal.route('/notification_self_proof', notification_self_proof)
appGlobal.route('/org_notification_stats', org_notification_stats)
appGlobal.route('/organization_invitation', organization_invitation)
appGlobal.route('/download_link', download_link)
appGlobal.route('/legacy_channel_self', legacy_channel_self)
appGlobal.route('/log_as', log_as)
appGlobal.route('/mcp_oauth', mcp_oauth)
appGlobal.route('/agent_identity', agent_identity)
appGlobal.route('/stats', stats_priv)
appGlobal.route('/affonso_signup', affonso_signup)
appGlobal.route('/stripe_checkout', stripe_checkout)
appGlobal.route('/stripe_billing', stripe_billing)
appGlobal.route('/simulator', simulator)
appGlobal.route('/stripe_portal', stripe_portal)
appGlobal.route('/stripe_past_due', stripe_past_due)
appGlobal.route('/upload_link', upload_link)
appGlobal.route('/request_manifest_upload', request_manifest_upload)
appGlobal.route('/set_manifest', set_manifest)
appGlobal.route('/delete_failed_version', deleted_failed_version)
appGlobal.route('/set_org_email', set_org_email)
appGlobal.route('/latency', latency)
appGlobal.route('/replay', replay)
appGlobal.route('/events', events)
appGlobal.route('/groups', groups)
appGlobal.route('/role_bindings', role_bindings)
appGlobal.route('/roles', roles)
appGlobal.route('/invite_new_user_to_org', invite_new_user_to_org)
appGlobal.route('/invite_existing_user_to_org', invite_existing_user_to_org)
appGlobal.route('/accept_invitation', accept_invitation)
appGlobal.route('/email_preferences', emailPreferences)
appGlobal.route('/security_updates', securityUpdates)
appGlobal.route('/admin_security_updates', adminSecurityUpdates)
appGlobal.route('/validate_password_compliance', validate_password_compliance)
appGlobal.route('/verify_email_otp', verify_email_otp)
appGlobal.route('/website_preview', website_preview)
appGlobal.route('/sso/check-domain', sso_check_domain)
appGlobal.route('/sso/check-enforcement', sso_check_enforcement)
appGlobal.route('/sso/providers', sso_providers)
appGlobal.route('/sso/prelink-users', sso_prelink)
appGlobal.route('/sso/prelink-internal', sso_prelink_internal)
appGlobal.route('/sso/provision-user', sso_provision_user)
appGlobal.route('/sso/sp-metadata', sso_sp_metadata)
appGlobal.route('/sso/verify-dns', sso_verify_dns)

createAllCatch(appGlobal, functionName)
Deno.serve(appGlobal.fetch)
