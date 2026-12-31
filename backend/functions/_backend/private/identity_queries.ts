/**
 * Identity & access lookups of the private RBAC, group, invitation and SSO routes, built on the
 * shared bases in `utils/shared_queries/*.generated.ts` instead of one `.sql` file per filter.
 *
 * Every factory returns a Reylo query narrowed with `.extend(...)`; call it with `.run(pg)`.
 * `scripts/reylo.ts` analyzes the shapes through `utils/shared_queries/extend_profiles.ts`.
 * Per-request hot auth paths (`hono_middleware`, `pg_rls`, `rbac` permission checks) never use
 * these: they keep their own specialized statements.
 */
import { count, limit, orderBy, where } from '../utils/reylo_clauses.ts'
import { orgsRef } from '../utils/shared_queries/billing.generated.ts'
import { groupMembersRef, groupsRef, roleBindingsRef, rolesFull, ssoProvidersRef, usersRef } from '../utils/shared_queries/identity.generated.ts'
import { appsRef, channelsRef } from '../utils/shared_queries/tenancy.generated.ts'

/** A role binding as the routes handle it: `bundle_id` is a plain number (the base decodes `int8` as `bigint`). */
export type RoleBindingRow = Omit<roleBindingsRef.Row, 'bundle_id'> & { bundle_id: number | null }

/** Converts a shared-base role binding row to the route shape (JSON cannot carry a `bigint`). */
export function toRoleBindingRow(row: roleBindingsRef.Row): RoleBindingRow {
  return { ...row, bundle_id: row.bundle_id === null ? null : Number(row.bundle_id) }
}

// Tenancy

/** The app with this uuid inside the org. */
export function appByUuidInOrg(appUuid: string, orgId: string) {
  return appsRef.extend(where`${appsRef.$id} = ${appUuid}`, where`${appsRef.$owner_org} = ${orgId}`, limit(1))
}

/** The app with this uuid. */
export function appByUuid(appUuid: string) {
  return appsRef.extend(where`${appsRef.$id} = ${appUuid}`, limit(1))
}

/** The app with this public `app_id` inside the org. */
export function appByPublicIdInOrg(publicAppId: string, orgId: string) {
  return appsRef.extend(where`${appsRef.$app_id} = ${publicAppId}`, where`${appsRef.$owner_org} = ${orgId}`, limit(1))
}

/** Which of these app uuids belong to the org. */
export function orgAppsInSet(orgId: string, appUuids: string[]) {
  return appsRef.extend(where`${appsRef.$owner_org} = ${orgId}`, where`${appsRef.$id} = ANY(${appUuids})`)
}

/** The apps with any of these uuids. */
export function appsByUuids(appUuids: string[]) {
  return appsRef.extend(where`${appsRef.$id} = ANY(${appUuids})`)
}

/** The channel with this numeric id inside the app and org. */
export function channelByLegacyIdInApp(legacyChannelId: number, publicAppId: string, orgId: string) {
  return channelsRef.extend(where`${channelsRef.$id} = ${legacyChannelId}`, where`${channelsRef.$app_id} = ${publicAppId}`, where`${channelsRef.$owner_org} = ${orgId}`, limit(1))
}

/** The channels with any of these numeric ids. */
export function channelsByLegacyIds(legacyChannelIds: number[]) {
  return channelsRef.extend(where`${channelsRef.$id} = ANY(${legacyChannelIds})`)
}

/** The channel with this RBAC id inside the app and org. */
export function channelByRbacIdInApp(channelRbacId: string, publicAppId: string, orgId: string) {
  return channelsRef.extend(where`${channelsRef.$rbac_id} = ${channelRbacId}`, where`${channelsRef.$app_id} = ${publicAppId}`, where`${channelsRef.$owner_org} = ${orgId}`, limit(1))
}

/** The channels with any of these RBAC ids. */
export function channelsByRbacIds(channelRbacIds: string[]) {
  return channelsRef.extend(where`${channelsRef.$rbac_id} = ANY(${channelRbacIds})`)
}

// Billing (org)

/** The org with this id, lean columns. */
export function orgById(orgId: string) {
  return orgsRef.extend(where`${orgsRef.$id} = ${orgId}`, limit(1))
}

// Users

/** How many users have exactly this email (case-sensitive, as stored). */
export function userCountByEmail(email: string) {
  return usersRef.extend(where`${usersRef.$email} = ${email}`, count())
}

// Groups

/** The group with this id. */
export function groupById(groupId: string) {
  return groupsRef.extend(where`${groupsRef.$id} = ${groupId}`, limit(1))
}

/** The group with this id inside the org. */
export function groupInOrg(groupId: string, orgId: string) {
  return groupsRef.extend(where`${groupsRef.$id} = ${groupId}`, where`${groupsRef.$org_id} = ${orgId}`, limit(1))
}

/** The org's groups, by name. */
export function groupsByOrg(orgId: string) {
  return groupsRef.extend(where`${groupsRef.$org_id} = ${orgId}`, orderBy`${groupsRef.$name}`)
}

/** Which of these group ids belong to the org. */
export function orgGroupsInSet(orgId: string, groupIds: string[]) {
  return groupsRef.extend(where`${groupsRef.$org_id} = ${orgId}`, where`${groupsRef.$id} = ANY(${groupIds})`)
}

/** The membership of the user in the group. */
export function groupMember(groupId: string, userId: string) {
  return groupMembersRef.extend(where`${groupMembersRef.$group_id} = ${groupId}`, where`${groupMembersRef.$user_id} = ${userId}`, limit(1))
}

// Roles

/** The role named `name` (any scope). */
export function roleByName(name: string) {
  return rolesFull.extend(where`${rolesFull.$name} = ${name}`, limit(1))
}

/** The roles named in `names`. */
export function rolesByNames(names: string[]) {
  return rolesFull.extend(where`${rolesFull.$name} = ANY(${names})`)
}

/** The role with this id. */
export function roleById(roleId: string) {
  return rolesFull.extend(where`${rolesFull.$id} = ${roleId}`, limit(1))
}

/** The org-scoped role named `name`. */
export function orgRoleByName(name: string) {
  return rolesFull.extend(where`${rolesFull.$name} = ${name}`, where`${rolesFull.$scope_type} = ${'org'}`, limit(1))
}

/** The assignable roles of a scope, lowest rank first. */
export function assignableRolesByScope(scopeType: string) {
  return rolesFull.extend(where`${rolesFull.$scope_type} = ${scopeType}`, where`${rolesFull.$is_assignable} = ${true}`, orderBy`${rolesFull.$priority_rank}`)
}

/** Every assignable role, lowest rank first. */
export function assignableRoles() {
  return rolesFull.extend(where`${rolesFull.$is_assignable} = ${true}`, orderBy`${rolesFull.$priority_rank}`)
}

// Role bindings

/** The role binding with this id. */
export function roleBindingById(bindingId: string) {
  return roleBindingsRef.extend(where`${roleBindingsRef.$id} = ${bindingId}`, limit(1))
}

/** An unexpired direct binding of the user in the org (any scope). */
export function activeUserOrgRoleBinding(userId: string, orgId: string) {
  return roleBindingsRef.extend(
    where`${roleBindingsRef.$principal_type} = ${'user'}`,
    where`${roleBindingsRef.$principal_id} = ${userId}`,
    where`${roleBindingsRef.$org_id} = ${orgId}`,
    where`(${roleBindingsRef.$expires_at} IS NULL OR ${roleBindingsRef.$expires_at} > now())`,
    limit(1),
  )
}

/** The user's org-scope binding in the org (expired or not). */
export function userOrgScopeRoleBinding(userId: string, orgId: string) {
  return roleBindingsRef.extend(
    where`${roleBindingsRef.$principal_type} = ${'user'}`,
    where`${roleBindingsRef.$principal_id} = ${userId}`,
    where`${roleBindingsRef.$scope_type} = ${'org'}`,
    where`${roleBindingsRef.$org_id} = ${orgId}`,
    limit(1),
  )
}

// SSO providers

/** The SSO provider with this id (never `metadata_xml`). */
export function ssoProviderById(providerId: string) {
  return ssoProvidersRef.extend(where`${ssoProvidersRef.$id} = ${providerId}`, limit(1))
}

/** The active SSO providers of an email domain. */
export function activeSsoProvidersByDomain(domain: string) {
  return ssoProvidersRef.extend(where`${ssoProvidersRef.$domain} = ${domain}`, where`${ssoProvidersRef.$status} = ${'active'}`)
}
