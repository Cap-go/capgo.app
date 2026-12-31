/**
 * Shared single-table lookups built on the lean bases in `utils/shared_queries/*.generated.ts`.
 *
 * Every base is `SELECT <cols> FROM public.<table>` with no filter, sort, page or lock, so a call
 * site narrows it with `.extend(where, orderBy, limit, offset, count)`. Postgres flattens Reylo's
 * `select * from (<base>) reylo_query where ...` wrapper, so the filter reaches the table's index.
 * Call sites with their own filters load the bases directly from `utils/shared_queries/*.generated.ts`
 * and clauses from `utils/reylo_clauses.ts`:
 *
 * ```ts
 * const latest = await appVersionsRef.extend(
 *   where`${appVersionsRef.$app_id} = ${appId}`,
 *   where`${appVersionsRef.$deleted} = ${false}`,
 *   orderBy`${appVersionsRef.$id} desc`,
 *   limit(1),
 * ).run(pg)
 * ```
 *
 * The factories below cover the lookups repeated across modules. `scripts/reylo.ts` analyzes every
 * one of them against the migrated database through `extend_profiles.ts`.
 */
import type { PostgresClient } from 'reylo'
import { limit, orderBy, where } from '../reylo_clauses.ts'
import { orgsBilling, plansFull, stripeInfoRef } from './billing.generated.ts'
import { listOrgMemberIdsByEmail, listSsoUserIdsByEmail, usersRef } from './identity.generated.ts'
import { appsRef, appVersionsRef, channelsRef } from './tenancy.generated.ts'

/** Any client, transaction or connection a generated query runs on. */
type Pg = PostgresClient

// Tenancy

/** The app with this `app_id` (unique), lean columns. */
export function appByAppId(appId: string) {
  return appsRef.extend(where`${appsRef.$app_id} = ${appId}`, limit(1))
}

/** The apps with any of these `app_id`s, lean columns. */
export function appsByAppIds(appIds: string[]) {
  return appsRef.extend(where`${appsRef.$app_id} = ANY(${appIds})`)
}

/** The org owning the app, or `null` when the app does not exist. */
export async function getAppOwnerOrg(pg: Pg, appId: string): Promise<string | null> {
  const [app] = await appByAppId(appId).run(pg)
  return app?.owner_org ?? null
}

/** The bundle named `name` in the app (unique per app), without its manifest. */
export function appVersionByName(appId: string, name: string) {
  return appVersionsRef.extend(where`${appVersionsRef.$app_id} = ${appId}`, where`${appVersionsRef.$name} = ${name}`, limit(1))
}

/** The bundle with this id, scoped to its app, without its manifest. */
export function appVersionById(appId: string, versionId: number | bigint) {
  return appVersionsRef.extend(where`${appVersionsRef.$id} = ${versionId}`, where`${appVersionsRef.$app_id} = ${appId}`, limit(1))
}

/** The channel named `name` in the app (unique per app). */
export function channelByName(appId: string, name: string) {
  return channelsRef.extend(where`${channelsRef.$app_id} = ${appId}`, where`${channelsRef.$name} = ${name}`, limit(1))
}

// Billing

/** The org with this id, billing and policy columns. */
export function orgBillingById(orgId: string) {
  return orgsBilling.extend(where`${orgsBilling.$id} = ${orgId}`, limit(1))
}

/** The org's Stripe customer id, or `null` when the org has none or does not exist. */
export async function getOrgCustomerId(pg: Pg, orgId: string): Promise<string | null> {
  const [org] = await orgBillingById(orgId).run(pg)
  return org?.customer_id ?? null
}

/** The `stripe_info` row of this Stripe customer (unique). */
export function stripeInfoByCustomerId(customerId: string) {
  return stripeInfoRef.extend(where`${stripeInfoRef.$customer_id} = ${customerId}`, limit(1))
}

/** The plan named `name` (unique). */
export function planByName(name: string) {
  return plansFull.extend(where`${plansFull.$name} = ${name}`, limit(1))
}

/** The plan named `name`, or `null`. */
export async function getPlanByName(pg: Pg, name: string): Promise<plansFull.Row | null> {
  const [plan] = await planByName(name).run(pg)
  return plan ?? null
}

// Identity

/** The user with this id, profile columns (never `onboarding`). */
export function userById(userId: string) {
  return usersRef.extend(where`${usersRef.$id} = ${userId}`, limit(1))
}

/** The user's email, or `null` when the user does not exist. */
export async function getUserEmailById(pg: Pg, userId: string): Promise<string | null> {
  const [user] = await userById(userId).run(pg)
  return user?.email ?? null
}

/** The user with exactly this email (case-sensitive, as stored, so the `users.email` index applies). */
export function userByEmail(email: string) {
  return usersRef.extend(where`${usersRef.$email} = ${email}`, limit(1))
}

// Two accounts can share an email when one of them signs in through SSO.
async function findUsersByEmail(pg: Pg, email: string) {
  const users = await usersRef.extend(
    where`${usersRef.$email} = ${email}`,
    orderBy`${usersRef.$created_at}, ${usersRef.$id}`,
    limit(10),
  ).run(pg)
  if (users.length < 2)
    return { users, preferred: users[0] ?? null }
  const ssoIds = new Set((await listSsoUserIdsByEmail.run(pg, { email })).map(row => row.id))
  const ssoUsers = users.filter(user => ssoIds.has(user.id))
  return { users, preferred: ssoUsers.length === 1 ? ssoUsers[0] : null }
}

/**
 * The user with exactly this email, or `null`. When accounts share it, the SSO
 * account wins, else the oldest one.
 */
export async function findUserByEmail(pg: Pg, email: string): Promise<usersRef.Row | null> {
  const { users, preferred } = await findUsersByEmail(pg, email)
  return preferred ?? users[0] ?? null
}

/**
 * The user with exactly this email, for an action on a member of the org. When
 * accounts share it, the only member (or invitee) of the org wins, then the SSO
 * account. `null` when the email stays ambiguous.
 */
export async function findOrgMemberByEmail(pg: Pg, email: string, orgId: string): Promise<usersRef.Row | null> {
  const { users, preferred } = await findUsersByEmail(pg, email)
  if (users.length < 2)
    return preferred
  const memberIds = new Set((await listOrgMemberIdsByEmail.run(pg, { email, orgId })).map(row => row.id))
  const members = users.filter(user => memberIds.has(user.id))
  return members.length === 1 ? members[0] : preferred
}
