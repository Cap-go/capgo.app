/**
 * Representative `.extend(...)` shapes of every shared base, for `scripts/reylo.ts` to analyze
 * against the migrated database (`bun run db:check-queries`). A base whose columns, filters or
 * sorts stop type-checking in Postgres fails CI here, before any call site runs it.
 *
 * Each base gets a filter on its usual lookup key, a sorted page (`where` + `orderBy` + `limit` +
 * `offset`) and a `count()`; the factories in `lookups.ts` are added as they are.
 */
import { count, limit, offset, orderBy, where } from '../reylo_clauses.ts'
import { orgsBilling, orgsFull, orgsRef, plansFull, stripeInfoFull, stripeInfoRef } from './billing.generated.ts'
import { groupMembersRef, groupsRef, roleBindingsRef, rolesFull, ssoProvidersRef, usersRef } from './identity.generated.ts'
import { appByAppId, appVersionById, appVersionByName, channelByName, orgBillingById, planByName, stripeInfoByCustomerId, userByEmail, userById } from './lookups.ts'
import { buildRequestsRef, webhooksFull, webhooksRef } from './ops.generated.ts'
import { appsFull, appsOnboarding, appsRef, appVersionsRef, channelDevicesRef, channelsRef, devicesRef } from './tenancy.generated.ts'

interface ExtendProfile {
  location: string
  sql: string
}

const APP = 'com.example.app'
const ORG = '00000000-0000-4000-8000-000000000001'
const USER = '00000000-0000-4000-8000-000000000002'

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
    // lookups.ts factories
    'lookups appByAppId': appByAppId(APP),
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
