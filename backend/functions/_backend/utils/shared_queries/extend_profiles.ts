/**
 * Representative `.extend(...)` shapes of every shared base, for `scripts/reylo.ts` to analyze
 * against the migrated database (`bun run db:check-queries`). A base whose columns, filters or
 * sorts stop type-checking in Postgres fails CI here, before any call site runs it.
 *
 * Each base gets a filter on its usual lookup key, a sorted page (`where` + `orderBy` + `limit` +
 * `offset`) and a `count()`, then every distinct shape a call site or factory runs (`lookups.ts`,
 * `private/identity_queries.ts`, `public/build/build_request_lookups.ts`, `utils/webhook_lookups.ts`).
 */
import { activeMcpSubscriptionCount, consoleWebhooksForEvent, existingMcpSubscription, mcpWebhooksForEvent, webhookById, webhookFullById } from '../webhook_lookups.ts'
import { plansNamed } from '../billing_rows.ts'
import { count, limit, offset, orderBy, where } from '../reylo_clauses.ts'
import * as identity from '../../private/identity_queries.ts'
import { listDeviceVersions } from '../../public/app_queries.generated.ts'
import * as builds from '../../public/build/build_request_lookups.ts'
import { orgsBilling, orgsFull, orgsRef, plansFull, stripeInfoFull, stripeInfoRef } from './billing.generated.ts'
import { groupMembersRef, groupsRef, roleBindingsRef, rolesFull, ssoProvidersRef, usersRef } from './identity.generated.ts'
import { appByAppId, appsByAppIds, appVersionById, appVersionByName, channelByName, orgBillingById, planByName, stripeInfoByCustomerId, userByEmail, userById } from './lookups.ts'
import { buildRequestsRef, webhooksFull, webhooksRef } from './ops.generated.ts'
import { appsFull, appsOnboarding, appsRef, appVersionsRef, channelDevicesRef, channelsRef, devicesRef } from './tenancy.generated.ts'

interface ExtendProfile {
  location: string
  sql: string
}

const APP = 'com.example.app'
const ORG = '00000000-0000-4000-8000-000000000001'
const USER = '00000000-0000-4000-8000-000000000002'
const ID = '00000000-0000-4000-8000-000000000003'

export function sharedExtendProfiles(): ExtendProfile[] {
  const profiles: Record<string, { readonly sql: string }> = {
    // tenancy
    'appsRef where app_id': appsRef.extend(where`${appsRef.$app_id} = ${APP}`, limit(2)),
    'appsRef owner_org page': appsRef.extend(where`${appsRef.$owner_org} = ${ORG}`, orderBy`${appsRef.$created_at} desc`, limit(50), offset(50)),
    'appsRef app_id any': appsRef.extend(where`${appsRef.$app_id} = ANY(${[APP]})`),
    'appsRef count': appsRef.extend(where`${appsRef.$owner_org} = ${ORG}`, count()),
    'appsOnboarding pending': appsOnboarding.extend(where`${appsOnboarding.$owner_org} = ${ORG}`, where`${appsOnboarding.$need_onboarding}`, orderBy`${appsOnboarding.$created_at} desc`, limit(2)),
    'appsFull page': appsFull.extend(where`${appsFull.$owner_org} = ANY(${[ORG]})`, limit(100), offset(0)),
    'appVersionsRef active latest': appVersionsRef.extend(where`${appVersionsRef.$app_id} = ${APP}`, where`${appVersionsRef.$deleted} = ${false}`, orderBy`${appVersionsRef.$id} desc`, limit(1)),
    'appVersionsRef count': appVersionsRef.extend(where`${appVersionsRef.$app_id} = ${APP}`, where`${appVersionsRef.$created_at} >= ${'2026-01-01T00:00:00Z'}`, count()),
    'channelsRef app page': channelsRef.extend(where`${channelsRef.$app_id} = ${APP}`, where`${channelsRef.$public}`, orderBy`${channelsRef.$name}`, limit(50), offset(0)),
    'channelsRef count': channelsRef.extend(where`${channelsRef.$app_id} = ${APP}`, count()),
    'devicesRef app page': devicesRef.extend(where`${devicesRef.$app_id} = ${APP}`, where`${devicesRef.$device_id} = ${'device'}`, orderBy`${devicesRef.$updated_at} desc`, limit(1)),
    'devicesRef count': devicesRef.extend(where`${devicesRef.$app_id} = ${APP}`, count()),
    'channelDevicesRef device': channelDevicesRef.extend(where`${channelDevicesRef.$app_id} = ${APP}`, where`${channelDevicesRef.$device_id} = ${'device'}`, limit(1)),
    'channelDevicesRef count': channelDevicesRef.extend(where`${channelDevicesRef.$channel_id} = ${1}`, count()),
    // billing
    'orgsRef id': orgsRef.extend(where`${orgsRef.$id} = ${ORG}`, limit(1)),
    'orgsRef page': orgsRef.extend(orderBy`${orgsRef.$created_at}`, limit(100), offset(0)),
    'orgsFull customer': orgsFull.extend(where`${orgsFull.$customer_id} = ${'cus_example'}`, limit(2)),
    'orgsBilling count': orgsBilling.extend(where`${orgsBilling.$has_usage_credits}`, count()),
    'stripeInfoFull customer': stripeInfoFull.extend(where`${stripeInfoFull.$customer_id} = ${'cus_example'}`, limit(2)),
    'stripeInfoRef past due': stripeInfoRef.extend(where`${stripeInfoRef.$past_due_at} IS NOT NULL`, orderBy`${stripeInfoRef.$past_due_at}`, limit(100), offset(0)),
    'stripeInfoRef count': stripeInfoRef.extend(where`${stripeInfoRef.$status} = ${'succeeded'}`, count()),
    'plansFull by mau': plansFull.extend(where`${plansFull.$mau} >= ${1000}`, orderBy`${plansFull.$mau} asc`, limit(1)),
    'plansFull names': plansFull.extend(where`${plansFull.$name} = ANY(${['Solo']})`, orderBy`${plansFull.$price_m}`),
    // identity
    'usersRef ids': usersRef.extend(where`${usersRef.$id} = ANY(${[USER]})`),
    'usersRef email count': usersRef.extend(where`${usersRef.$email} = ${'user@example.com'}`, count()),
    'rolesFull scope': rolesFull.extend(where`${rolesFull.$scope_type} = ${'org'}`, where`${rolesFull.$is_assignable}`, orderBy`${rolesFull.$priority_rank} desc`),
    'roleBindingsRef org': roleBindingsRef.extend(where`${roleBindingsRef.$org_id} = ${ORG}`, where`${roleBindingsRef.$principal_id} = ${USER}`, orderBy`${roleBindingsRef.$granted_at} desc`, limit(100), offset(0)),
    'roleBindingsRef count': roleBindingsRef.extend(where`${roleBindingsRef.$role_id} = ${USER}`, count()),
    'groupsRef org': groupsRef.extend(where`${groupsRef.$org_id} = ${ORG}`, orderBy`${groupsRef.$name}`, limit(100), offset(0)),
    'groupMembersRef group': groupMembersRef.extend(where`${groupMembersRef.$group_id} = ${USER}`, count()),
    'ssoProvidersRef domain': ssoProvidersRef.extend(where`${ssoProvidersRef.$domain} = ${'example.com'}`, where`${ssoProvidersRef.$status} = ${'active'}`, limit(2)),
    'ssoProvidersRef org': ssoProvidersRef.extend(where`${ssoProvidersRef.$org_id} = ${ORG}`, orderBy`${ssoProvidersRef.$created_at} desc`, limit(1000), offset(0)),
    // ops
    'buildRequestsRef job': buildRequestsRef.extend(where`${buildRequestsRef.$builder_job_id} = ${'job'}`, where`${buildRequestsRef.$app_id} = ${APP}`, orderBy`${buildRequestsRef.$created_at} desc`, limit(2)),
    'buildRequestsRef count': buildRequestsRef.extend(where`${buildRequestsRef.$owner_org} = ${ORG}`, where`${buildRequestsRef.$status} = ANY(${['pending', 'running']})`, count()),
    'webhooksRef org': webhooksRef.extend(where`${webhooksRef.$org_id} = ${ORG}`, orderBy`${webhooksRef.$created_at} desc`, limit(100), offset(0)),
    'webhooksFull events': webhooksFull.extend(where`${webhooksFull.$org_id} = ${ORG}`, where`${webhooksFull.$enabled}`, where`${webhooksFull.$events} @> ${['apps']}`),
    'webhooksFull count': webhooksFull.extend(where`${webhooksFull.$source} = ${'mcp'}`, count()),
    // Call-site shapes (WS2 tenancy): one profile per distinct `.extend()` shape in the routes.
    'site appsRef app_id': appsRef.extend(where`${appsRef.$app_id} = ${APP}`),
    'site appsRef owner_org app_id': appsRef.extend(where`${appsRef.$owner_org} = ${ORG}`, where`${appsRef.$app_id} = ${APP}`, limit(2)),
    'site appsRef id or app_id': appsRef.extend(where`${appsRef.$id} = ${ID} OR ${appsRef.$app_id} = ${APP}`, limit(1)),
    'site appsOnboarding app_id': appsOnboarding.extend(where`${appsOnboarding.$app_id} = ${APP}`),
    'site appsOnboarding app_id limit': appsOnboarding.extend(where`${appsOnboarding.$app_id} = ${APP}`, limit(2)),
    'site appsFull app_id': appsFull.extend(where`${appsFull.$app_id} = ${APP}`),
    'site appsFull page': appsFull.extend(limit(100), offset(0)),
    'site appsFull pending app': appsFull.extend(where`${appsFull.$owner_org} = ${ORG}`, where`${appsFull.$app_id} = ${APP}`, where`${appsFull.$need_onboarding} = ${true}`, limit(2)),
    'site appsFull latest pending': appsFull.extend(where`${appsFull.$owner_org} = ${ORG}`, where`${appsFull.$need_onboarding} = ${true}`, orderBy`${appsFull.$created_at} DESC`, limit(2)),
    'site listDeviceVersions name': listDeviceVersions.extend(where`${listDeviceVersions.$name} = ${'1.0.0'}`, limit(2)),
    'site listDeviceVersions names': listDeviceVersions.extend(where`${listDeviceVersions.$name} = ANY(${['1.0.0']})`),
    'site listDeviceVersions ids': listDeviceVersions.extend(where`${listDeviceVersions.$id} = ANY(${[1, 2]})`),
    'site appVersionsRef id': appVersionsRef.extend(where`${appVersionsRef.$id} = ${1}`),
    'site appVersionsRef app id': appVersionsRef.extend(where`${appVersionsRef.$app_id} = ${APP}`, where`${appVersionsRef.$id} = ${1}`),
    'site appVersionsRef app ids': appVersionsRef.extend(where`${appVersionsRef.$app_id} = ${APP}`, where`${appVersionsRef.$id} = ANY(${[1, 2]})`),
    'site appVersionsRef app names': appVersionsRef.extend(where`${appVersionsRef.$app_id} = ${APP}`, where`${appVersionsRef.$name} = ANY(${['1.0.0']})`),
    'site appVersionsRef app name': appVersionsRef.extend(where`${appVersionsRef.$app_id} = ${APP}`, where`${appVersionsRef.$name} = ${'1.0.0'}`, limit(2)),
    'site appVersionsRef r2 upload': appVersionsRef.extend(where`${appVersionsRef.$name} = ${'1.0.0'}`, where`${appVersionsRef.$app_id} = ${APP}`, where`${appVersionsRef.$storage_provider} = ${'r2-direct'}`, where`${appVersionsRef.$user_id} = ${USER}`, limit(2)),
    'site appVersionsRef applied bundle': appVersionsRef.extend(where`${appVersionsRef.$app_id} = ${APP}`, where`${appVersionsRef.$name} = ANY(${['1.0.0']})`, where`${appVersionsRef.$storage_provider} <> ${'revert_to_builtin'}`, limit(1)),
    'site appVersionsRef total': appVersionsRef.extend(count()),
    'site channelsRef id': channelsRef.extend(where`${channelsRef.$id} = ${1}`),
    'site channelsRef version': channelsRef.extend(where`${channelsRef.$version} = ${1}`),
    'site channelsRef app_id': channelsRef.extend(where`${channelsRef.$app_id} = ${APP}`),
    'site channelsRef app id': channelsRef.extend(where`${channelsRef.$app_id} = ${APP}`, where`${channelsRef.$id} = ${1}`),
    'site channelsRef app name': channelsRef.extend(where`${channelsRef.$app_id} = ${APP}`, where`${channelsRef.$name} = ${'production'}`),
    'site channelsRef app name limit': channelsRef.extend(where`${channelsRef.$app_id} = ${APP}`, where`${channelsRef.$name} = ${'production'}`, limit(2)),
    'site channelsRef public': channelsRef.extend(where`${channelsRef.$app_id} = ${APP}`, where`${channelsRef.$public} = ${true}`, orderBy`${channelsRef.$name} ASC, ${channelsRef.$id} ASC`),
    'site channelDevicesRef device app': channelDevicesRef.extend(where`${channelDevicesRef.$device_id} = ${'device'}`, where`${channelDevicesRef.$app_id} = ${APP}`),
    // Call-site shapes (WS3 billing & orgs)
    'site orgsBilling id': orgsBilling.extend(where`${orgsBilling.$id} = ${ORG}`, limit(2)),
    'site orgsBilling ids': orgsBilling.extend(where`${orgsBilling.$id} = ANY(${[ORG]})`),
    'site stripeInfoRef customer': stripeInfoRef.extend(where`${stripeInfoRef.$customer_id} = ${'cus_example'}`, limit(2)),
    'site stripeInfoFull customer one': stripeInfoFull.extend(where`${stripeInfoFull.$customer_id} = ${'cus_example'}`, limit(1)),
    'site plansNamed': plansNamed('Solo'),
    'site plansFull stripe_id': plansFull.extend(where`${plansFull.$stripe_id} = ${'price_example'}`, limit(1)),
    'site plansFull by price': plansFull.extend(orderBy`${plansFull.$price_m}`),
    'site plansFull names any': plansFull.extend(where`${plansFull.$name} = ANY(${['Solo', 'Maker', 'Team', 'Enterprise']})`),
    'site orgsFull id': orgsFull.extend(where`${orgsFull.$id} = ${ORG}`, limit(1)),
    'site orgsFull page': orgsFull.extend(limit(100), offset(0)),
    'site orgsRef customer': orgsRef.extend(where`${orgsRef.$customer_id} = ${'cus_example'}`, limit(2)),
    'site usersRef email': usersRef.extend(where`${usersRef.$email} = ${'user@example.com'}`, limit(2)),
    'site appsRef org keyset': appsRef.extend(where`${appsRef.$owner_org} = ${ORG}`, where`${appsRef.$app_id} > ${''}`, orderBy`${appsRef.$app_id}`, limit(101)),
    // Call-site shapes (WS4 identity & access): the factories of `private/identity_queries.ts`
    'identity appByUuidInOrg': identity.appByUuidInOrg(ID, ORG),
    'identity appByUuid': identity.appByUuid(ID),
    'identity appByPublicIdInOrg': identity.appByPublicIdInOrg(APP, ORG),
    'identity orgAppsInSet': identity.orgAppsInSet(ORG, [ID]),
    'identity appsByUuids': identity.appsByUuids([ID]),
    'identity channelByLegacyIdInApp': identity.channelByLegacyIdInApp(1, APP, ORG),
    'identity channelsByLegacyIds': identity.channelsByLegacyIds([1, 2]),
    'identity channelByRbacIdInApp': identity.channelByRbacIdInApp(ID, APP, ORG),
    'identity channelsByRbacIds': identity.channelsByRbacIds([ID]),
    'identity orgById': identity.orgById(ORG),
    'identity userCountByEmail': identity.userCountByEmail('user@example.com'),
    'identity groupById': identity.groupById(ID),
    'identity groupInOrg': identity.groupInOrg(ID, ORG),
    'identity groupsByOrg': identity.groupsByOrg(ORG),
    'identity orgGroupsInSet': identity.orgGroupsInSet(ORG, [ID]),
    'identity groupMember': identity.groupMember(ID, USER),
    'identity roleByName': identity.roleByName('org_admin'),
    'identity rolesByNames': identity.rolesByNames(['org_admin', 'org_member']),
    'identity roleById': identity.roleById(ID),
    'identity orgRoleByName': identity.orgRoleByName('org_admin'),
    'identity assignableRolesByScope': identity.assignableRolesByScope('org'),
    'identity assignableRoles': identity.assignableRoles(),
    'identity roleBindingById': identity.roleBindingById(ID),
    'identity activeUserOrgRoleBinding': identity.activeUserOrgRoleBinding(USER, ORG),
    'identity userOrgScopeRoleBinding': identity.userOrgScopeRoleBinding(USER, ORG),
    'identity ssoProviderById': identity.ssoProviderById(ID),
    'identity activeSsoProvidersByDomain': identity.activeSsoProvidersByDomain('example.com'),
    'site usersRef email ilike': usersRef.extend(where`${usersRef.$email} ILIKE ${'user@example.com'}`, limit(2)),
    // Call-site shapes (WS5 ops): `public/build/build_request_lookups.ts`, `utils/webhook_lookups.ts`
    'builds buildRequestsByJob': builds.buildRequestsByJob('job'),
    'builds buildRequestsByJobAndApp': builds.buildRequestsByJobAndApp('job', APP),
    'builds latestBuildRequestByJobAndApp': builds.latestBuildRequestByJobAndApp(APP, 'job'),
    'builds buildRequestsByJobAndRequester app': builds.buildRequestsByJobAndRequester('job', USER, APP),
    'builds buildRequestsByJobAndRequester': builds.buildRequestsByJobAndRequester('job', USER, null),
    'builds finishedBuildRequestsByJobs': builds.finishedBuildRequestsByJobs(APP, ORG, ['job']),
    'site buildRequestsRef stale': buildRequestsRef.extend(where`${buildRequestsRef.$status} <> ALL(${['succeeded', 'failed']})`, where`${buildRequestsRef.$updated_at} < ${'2026-01-01T00:00:00.000Z'}`, orderBy`${buildRequestsRef.$updated_at} ASC`, limit(50)),
    'webhooks webhookById': webhookById(ID),
    'webhooks webhookFullById': webhookFullById(ID),
    'webhooks consoleWebhooksForEvent': consoleWebhooksForEvent(ORG, 'apps'),
    'webhooks mcpWebhooksForEvent': mcpWebhooksForEvent(ORG, 'bundle.uploaded'),
    'webhooks existingMcpSubscription': existingMcpSubscription(USER, 'https://example.com/hook', 'bundle.uploaded', { app_id: APP }),
    'webhooks activeMcpSubscriptionCount': activeMcpSubscriptionCount(ORG),
    'webhooks activeMcpSubscriptionCount excluding': activeMcpSubscriptionCount(ORG, ID),
    'site appsRef user app': appsRef.extend(where`${appsRef.$user_id} = ${USER}`, where`${appsRef.$app_id} = ${APP}`, limit(1)),
    // lookups.ts factories
    'lookups appByAppId': appByAppId(APP),
    'lookups appsByAppIds': appsByAppIds([APP]),
    'lookups appVersionByName': appVersionByName(APP, '1.0.0'),
    'lookups appVersionById': appVersionById(APP, 1),
    'lookups channelByName': channelByName(APP, 'production'),
    'lookups orgBillingById': orgBillingById(ORG),
    'lookups stripeInfoByCustomerId': stripeInfoByCustomerId('cus_example'),
    'lookups userById': userById(USER),
    'lookups planByName': planByName('Solo'),
    'lookups userByEmail': userByEmail('user@example.com'),
  }
  return Object.entries(profiles).map(([name, query]) => ({ location: 'utils/shared_queries/extend_profiles.ts ' + name, sql: query.sql }))
}
