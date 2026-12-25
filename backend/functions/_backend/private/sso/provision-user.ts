import type { Context } from 'hono'
import type { MiddlewareKeyVariables } from '../../utils/hono.ts'
import type { PgQueryClient } from '../../utils/pg.ts'
import type { ssoProvidersRef, usersRef } from '../../utils/shared_queries/identity.generated.ts'
import type { SsoAccess } from './role-mapping.ts'
import { gotrueAdmin } from '../../utils/gotrue_admin.ts'
import { createHono, quickError, useCors } from '../../utils/hono.ts'
import { middlewareAuth } from '../../utils/hono_jwt.ts'
import { cloudlog, cloudlogErr } from '../../utils/logging.ts'
import { closeClient, getPgClient, withPgTransaction } from '../../utils/pg.ts'
import { getRequestCountry } from '../../utils/request_country.ts'
import { userById } from '../../utils/shared_queries/lookups.ts'
import { lockRbacOrg } from '../../utils/shared_queries/ops.generated.ts'
import { version } from '../../utils/version.ts'
import {
  acquireSsoAdvisoryXactLock,
  checkSsoAccountInUse,
  countOtherOrgSuperAdmins as countOtherOrgSuperAdminsQuery,
  deleteAllUserOrgRoleBindings,
  deleteApikeysForUser,
  deleteAuthOneTimeTokensForUser,
  deleteAuthSessionsForUser,
  deleteAuthUserById,
  deleteMfaFactorsWithoutEmailVerification,
  deleteNonSsoIdentitiesForUser,
  deleteOrgUserMembership,
  deleteStaleSsoMappedAppRoleBindings,
  deleteUserGroupMembershipsInSet,
  deleteUserOrgGroupMemberships,
  deleteUserOrgScopeRoleBindings,
  findCanonicalAuthUserIdByEmail as findCanonicalAuthUserIdByEmailQuery,
  getUserOrgRoleName,
  insertOrgUserMembership,
  insertOrgUserMembershipOnConflictNothing,
  insertSsoMappedAppRoleBindings,
  insertSsoMappedGroupMemberships,
  insertSsoMappedOrgRoleBinding,
  insertSsoOrgRoleBinding,
  insertSsoPublicUser,
  listApikeyOrgIdsForUser,
  listLinkedOrgTargetsForShare,
  listUserOrgIds,
  lockAuthUserForDelete,
  lockOrgUserMembership,
  promoteOrgUserInvite,
  setAuthUserSsoOnlyMetadata,
  setUserSessionsValidAfter,
  transferSsoIdentities as transferSsoIdentitiesQuery,
  updateOrgUserRoleById,
  updatePublicUserEmail,
  upsertSsoPublicUser,
} from '../auth_queries.generated.ts'
import { activeSsoProvidersByDomain, orgRoleByName, userOrgScopeRoleBinding } from '../identity_queries.ts'
import { mappedAttributes, parseStoredRoleMapping, readAttributeValues, resolveSsoAccess } from './role-mapping.ts'

// Transactions go through withPgTransaction (one checked-out connection);
// plain reads may use the pool directly.
type PgExecutor = Awaited<ReturnType<typeof getPgClient>> | PgQueryClient

interface PublicUserSeed {
  id: string
  email: string
  first_name: string | null
  last_name: string | null
  country: string | null
}

type OrgRoleName
  = 'org_member'
    | 'org_billing_admin'
    | 'org_admin'
    | 'org_super_admin'

// Granted by a provider without a role mapping.
const DEFAULT_ORG_ROLE: OrgRoleName = 'org_member'

interface EnsureOrgMembershipResult {
  alreadyMember: boolean
  // The provider's role mapping grants no role: org access was revoked.
  noAccess?: boolean
}

// One org the login provisions: the provider's owner org (legacy behavior
// when it has no role mapping) and every linked org with a role mapping.
interface OrgAccessTarget {
  orgId: string
  access: SsoAccess | null
}

interface SsoProviderRecord {
  id: string
  org_id: string
  provider_id: string | null
  enforce_sso?: boolean | null
}

export const app = createHono('', version)

app.use('*', useCors)
app.use('*', middlewareAuth)

async function findCanonicalAuthUserIdByEmail(pgClient: PgExecutor, email: string, excludedUserId: string, trustedProviders: string[]): Promise<string | null> {
  const row = await findCanonicalAuthUserIdByEmailQuery.run(pgClient, {
    email,
    excludedUserId,
    trustedProviders,
  })

  return row?.id ?? null
}

function getTrustedSsoProviders(userProvider: string, userIdentities: any[]): string[] {
  const trustedProviders = new Set<string>()
  const isTrustedSsoProvider = (provider: string) => provider === 'sso' || provider.startsWith('sso:')

  if (isTrustedSsoProvider(userProvider)) {
    trustedProviders.add(userProvider)
  }

  for (const identity of userIdentities) {
    const provider = identity?.provider
    if (provider && isTrustedSsoProvider(provider)) {
      trustedProviders.add(provider)
    }
  }

  return [...trustedProviders]
}

function extractProviderId(provider: unknown): string | null {
  if (typeof provider !== 'string' || !provider.startsWith('sso:')) {
    return null
  }

  const providerId = provider.slice('sso:'.length).trim()
  return providerId.length > 0 ? providerId : null
}

function getAuthenticatedSsoProviders(userProvider: string | undefined, userProviders: string[], userIdentities: any[]): string[] {
  const currentProviderId = extractProviderId(userProvider)
  if (currentProviderId) {
    return [`sso:${currentProviderId}`]
  }

  const providers = new Set<string>()
  const addProvider = (provider: unknown) => {
    const providerId = extractProviderId(provider)
    if (providerId) {
      providers.add(`sso:${providerId}`)
    }
  }

  for (const provider of userProviders) {
    addProvider(provider)
  }
  for (const identity of userIdentities) {
    addProvider(identity?.provider)
  }

  return [...providers]
}

function getAuthorizedSsoProviders(provider: SsoProviderRecord, authenticatedProviders: string[]): string[] {
  const authorizedProviderIds = new Set(
    [provider.provider_id]
      .filter((providerId): providerId is string => typeof providerId === 'string' && providerId.length > 0),
  )

  return authenticatedProviders.filter((authenticatedProvider) => {
    const providerId = extractProviderId(authenticatedProvider)
    return !!providerId && authorizedProviderIds.has(providerId)
  })
}

// Role mapping input comes from the SSO identity that authenticated this login;
// Supabase Auth refreshes its identity_data on every SAML login.
function resolveMappedAccess(provider: { role_mapping?: unknown }, authorizedSsoProviders: string[], identities: any[]): SsoAccess | null {
  const mapping = parseStoredRoleMapping(provider.role_mapping)
  if (!mapping)
    return null
  const identity = identities.find(candidate => authorizedSsoProviders.includes(candidate?.provider))
  return resolveSsoAccess(mapping, readAttributeValues(identity?.identity_data, mappedAttributes(mapping)))
}

// Orgs sharing the provider (sso_provider_org_links) are only provisioned
// through their own role mapping: a link without a valid mapping grants
// nothing. Read inside the provisioning transaction with a share lock, so an
// unlink or mapping change waits for this login instead of being overridden
// by a stale read. The owner org comes first, then linked orgs by id;
// provisionOrgsInTransaction takes the org locks in its own sorted order.
async function resolveOrgTargets(
  pgClient: PgQueryClient,
  provider: { id: string, org_id: string, role_mapping?: unknown },
  authorizedSsoProviders: string[],
  identities: any[],
): Promise<OrgAccessTarget[]> {
  const rows = await listLinkedOrgTargetsForShare.run(pgClient, {
    providerId: provider.id,
    ownerOrgId: provider.org_id,
  })
  const linked = rows.flatMap((link) => {
    const access = resolveMappedAccess(link, authorizedSsoProviders, identities)
    return access ? [{ orgId: link.org_id, access }] : []
  })
  return [{ orgId: provider.org_id, access: resolveMappedAccess(provider, authorizedSsoProviders, identities) }, ...linked]
}

// The login is denied only when no org grants access.
async function provisionOrgsInTransaction(
  client: PgQueryClient,
  requestId: string,
  userId: string,
  targets: OrgAccessTarget[],
): Promise<EnsureOrgMembershipResult> {
  // Targets are not in lock order (the provider's owner org is first). Take every
  // org lock up front, in the text order lock_rbac_orgs uses, so that this login
  // cannot deadlock with a transfer or another login that locks the same orgs.
  // It also waits for a running app transfer before app owners are read.
  await lockOrgsInOrder(client, targets.map(target => target.orgId))

  const results: EnsureOrgMembershipResult[] = []
  for (const target of targets) {
    results.push(target.access
      ? await applyMappedAccessInTransaction(client, requestId, userId, target.orgId, target.access)
      : await ensureOrgMembershipInTransaction(client, requestId, userId, target.orgId))
  }
  return {
    alreadyMember: results.every(result => result.alreadyMember),
    noAccess: results.every(result => result.noAccess === true),
  }
}

async function transferSsoIdentities(pgClient: PgExecutor, originalUserId: string, duplicateUserId: string, trustedProviders: string[]): Promise<number> {
  const rows = await transferSsoIdentitiesQuery.run(pgClient, {
    originalUserId,
    duplicateUserId,
    trustedProviders,
  })

  return rows.length
}

// Sessions stop refresh tokens; the timestamp stops access tokens already issued,
// which are otherwise accepted on signature alone until they expire. The timestamp
// comes before the API keys: it locks the row that key creation locks too, so a key
// created at the same time is either deleted here or refused there.
async function resetUserCredentials(pgClient: PgExecutor, userId: string): Promise<void> {
  await deleteAuthSessionsForUser.run(pgClient, { userId })
  await setUserSessionsValidAfter.run(pgClient, { userId })
  await deleteAuthOneTimeTokensForUser.run(pgClient, { userId })
  // The delete trigger removes the role bindings of each key.
  await deleteApikeysForUser.run(pgClient, { userId })
}

// Whether the SSO account holds more than this login provisions, so that deleting
// it would lose something. Every insert that references a user locks the user row
// first, and role changes lock the organization, so the answer holds until commit.
async function isSsoAccountInUse(pgClient: PgExecutor, userId: string, targets: OrgAccessTarget[]): Promise<boolean> {
  await lockAuthUserForDelete.run(pgClient, { userId })
  const grantedRoles = Object.fromEntries(targets.map(({ orgId, access }) => [orgId, access ? access.orgRole : DEFAULT_ORG_ROLE]))
  const { in_use } = await checkSsoAccountInUse.run(pgClient, { userId, grantedRoles })
  return in_use
}

// Removing a key's bindings takes the lock of its organization.
async function listApikeyOrgIds(pgClient: PgExecutor, userId: string): Promise<string[]> {
  const rows = await listApikeyOrgIdsForUser.run(pgClient, { userId })
  return rows.flatMap(row => row.org_id ? [row.org_id] : [])
}

// Same order as lock_rbac_orgs, so that concurrent transactions cannot deadlock.
async function lockOrgsInOrder(pgClient: PgExecutor, orgIds: string[]): Promise<void> {
  for (const orgId of [...new Set(orgIds)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)))
    await lockRbacOrg.run(pgClient, { orgId })
}

// From here on the account signs in through SSO only, so every credential and
// pending token issued before the conversion is reset with it.
async function setAuthUserSsoOnly(pgClient: PgExecutor, userId: string, authorizedSsoProviders: string[]): Promise<void> {
  const primarySsoProvider = authorizedSsoProviders[0]
  if (!primarySsoProvider) {
    throw new Error('missing_sso_provider')
  }

  await setAuthUserSsoOnlyMetadata.run(pgClient, {
    userId,
    primarySsoProvider,
    authorizedSsoProviders,
  })

  await deleteNonSsoIdentitiesForUser.run(pgClient, {
    userId,
    authorizedSsoProviders,
  })

  // Kept for a verified mailbox. Otherwise the factor may not belong to the SSO
  // user, who could then never complete a second step.
  await deleteMfaFactorsWithoutEmailVerification.run(pgClient, { userId })
  await resetUserCredentials(pgClient, userId)
}

function buildPublicUserSeed(c: Context, userId: string, email: string, userMetadata: Record<string, unknown> | undefined): PublicUserSeed {
  return {
    id: userId,
    email,
    first_name: typeof userMetadata?.first_name === 'string' ? userMetadata.first_name : null,
    last_name: typeof userMetadata?.last_name === 'string' ? userMetadata.last_name : null,
    country: getRequestCountry(c),
  }
}

type TargetResolver = (client: PgQueryClient) => Promise<OrgAccessTarget[]>

async function ensureOrgMembership(
  pgPool: Awaited<ReturnType<typeof getPgClient>>,
  requestId: string,
  userId: string,
  resolveTargets: TargetResolver,
): Promise<EnsureOrgMembershipResult> {
  try {
    return await withPgTransaction(pgPool, async client => provisionOrgsInTransaction(client, requestId, userId, await resolveTargets(client)))
  }
  catch (error) {
    cloudlogErr({ requestId, message: 'SSO provisioning transaction rolled back', userId, error })
    throw error
  }
}

async function ensurePublicUserRowExists(
  pgPool: Awaited<ReturnType<typeof getPgClient>>,
  requestId: string,
  user: PublicUserSeed,
): Promise<void> {
  let existingUser: usersRef.Row | null
  try {
    existingUser = (await userById(user.id).run(pgPool))[0] ?? null
  }
  catch (existingUserError) {
    cloudlogErr({ requestId, message: 'Failed to check public.users row during SSO provisioning', userId: user.id, error: existingUserError })
    throw new Error('public_user_lookup_failed')
  }

  if (!existingUser) {
    try {
      await insertSsoPublicUser.run(pgPool, {
        id: user.id,
        email: user.email,
        firstName: user.first_name,
        lastName: user.last_name,
        country: user.country,
      })
    }
    catch (insertError) {
      const pgError = insertError as { code?: string, message?: string }
      const isDuplicate = pgError.code === '23505' || pgError.message?.toLowerCase().includes('duplicate')
      if (!isDuplicate) {
        cloudlogErr({ requestId, message: 'Failed to create public.users row during SSO provisioning', userId: user.id, email: user.email, error: insertError })
        throw new Error('public_user_insert_failed')
      }
    }
  }

  if (existingUser?.email !== user.email) {
    try {
      await updatePublicUserEmail.run(pgPool, { email: user.email, userId: user.id })
    }
    catch (updateError) {
      cloudlogErr({ requestId, message: 'Failed to sync public.users email during SSO provisioning', userId: user.id, email: user.email, error: updateError })
      throw new Error('public_user_update_failed')
    }
  }
}

async function ensurePublicUserRowExistsInTransaction(
  pgClient: PgExecutor,
  requestId: string,
  user: PublicUserSeed,
): Promise<void> {
  try {
    await upsertSsoPublicUser.run(pgClient, {
      id: user.id,
      email: user.email,
      firstName: user.first_name,
      lastName: user.last_name,
      country: user.country,
    })
  }
  catch (error) {
    cloudlogErr({ requestId, message: 'Failed to sync public.users row during SSO merge transaction', userId: user.id, email: user.email, error })
    throw new Error('public_user_sync_failed')
  }
}

// org_users has no unique (user_id, org_id) constraint and FOR UPDATE cannot
// lock a missing row, so concurrent provisioning of the same user (callback
// and auth guard, or a retry after a client timeout) is serialized here.
async function lockOrgMembership(pgClient: PgExecutor, userId: string, orgId: string): Promise<void> {
  await acquireSsoAdvisoryXactLock.run(pgClient, { lockKey: `sso_org_membership:${orgId}:${userId}` })
}

async function ensureOrgMembershipInTransaction(
  pgClient: PgExecutor,
  requestId: string,
  userId: string,
  orgId: string,
  fallbackRole: OrgRoleName = DEFAULT_ORG_ROLE,
): Promise<EnsureOrgMembershipResult> {
  const ensureOrgRoleBinding = async (roleName: string, mode: 'replace' | 'repair' = 'replace') => {
    const [roleResult] = await orgRoleByName(roleName).run(pgClient)
    const roleId = roleResult?.id
    if (!roleId) {
      cloudlogErr({ requestId, message: 'Failed to resolve SSO org RBAC role', userId, orgId, roleName })
      throw new Error('missing_org_role')
    }

    if (mode === 'repair') {
      const [existingBinding] = await userOrgScopeRoleBinding(userId, orgId).run(pgClient)

      if (existingBinding)
        return
    }
    else {
      await deleteUserOrgScopeRoleBindings.run(pgClient, { userId, orgId })
    }

    await insertSsoOrgRoleBinding.run(pgClient, { userId, orgId, roleId })
  }

  const promoteExistingInvite = async (membershipId: bigint, isInvite: boolean, roleName: string | null): Promise<EnsureOrgMembershipResult> => {
    const effectiveRole = roleName ?? fallbackRole
    if (!isInvite) {
      await ensureOrgRoleBinding(effectiveRole, 'repair')
      return { alreadyMember: true }
    }

    await promoteOrgUserInvite.run(pgClient, { roleName, fallbackRole, membershipId })

    await ensureOrgRoleBinding(effectiveRole)
    return { alreadyMember: false }
  }

  try {
    await lockOrgMembership(pgClient, userId, orgId)
    const existingMemberships = await lockOrgUserMembership.run(pgClient, { userId, orgId })

    const existing = existingMemberships[0]
    if (existing) {
      return await promoteExistingInvite(existing.id, existing.is_invite, existing.rbac_role_name)
    }

    const insertedMembership = await insertOrgUserMembershipOnConflictNothing.run(pgClient, {
      userId,
      orgId,
      rbacRoleName: fallbackRole,
    })

    if (insertedMembership) {
      await ensureOrgRoleBinding(fallbackRole)
      return { alreadyMember: false }
    }

    const racedMemberships = await lockOrgUserMembership.run(pgClient, { userId, orgId })

    const raced = racedMemberships[0]
    if (raced) {
      return await promoteExistingInvite(raced.id, raced.is_invite, raced.rbac_role_name)
    }

    throw new Error('membership_insert_failed')
  }
  catch (error) {
    cloudlogErr({ requestId, message: 'Failed to ensure org membership during SSO merge transaction', userId, orgId, fallbackRole, error })
    throw new Error('provision_failed')
  }
}

async function countOtherOrgSuperAdmins(client: PgQueryClient, orgId: string, userId: string): Promise<number> {
  const { count } = await countOtherOrgSuperAdminsQuery.run(client, { orgId, userId })
  return count
}

async function getOrgRoleName(client: PgQueryClient, orgId: string, userId: string): Promise<string | null> {
  const row = await getUserOrgRoleName.run(client, { userId, orgId })
  return row?.name ?? null
}

// Applies a role mapping result on every login: the IdP is the source of
// truth for the org role and for membership of the groups the mapping
// references (upgrades and downgrades). The org's last super admin is never
// demoted or removed, so a misconfigured IdP cannot orphan the org.
async function applyMappedAccessInTransaction(
  client: PgQueryClient,
  requestId: string,
  userId: string,
  orgId: string,
  access: SsoAccess,
): Promise<EnsureOrgMembershipResult> {
  await lockOrgMembership(client, userId, orgId)
  const memberships = await lockOrgUserMembership.run(client, { userId, orgId })
  const existing = memberships[0]
  const currentRole = await getOrgRoleName(client, orgId, userId)
  // Two super admins demoted by concurrent logins could each still count the
  // other: serialize on the same org-wide lock the last-super-admin triggers use.
  if (currentRole === 'org_super_admin')
    await acquireSsoAdvisoryXactLock.run(client, { lockKey: orgId })
  const isLastSuperAdmin = currentRole === 'org_super_admin' && await countOtherOrgSuperAdmins(client, orgId, userId) === 0

  if (access.orgRole === null) {
    if (isLastSuperAdmin) {
      cloudlog({ requestId, message: 'SSO role mapping grants no access but user is the last super admin; keeping membership', userId, orgId })
      return { alreadyMember: true, noAccess: true }
    }
    // Every group of the org, not only mapped ones: group bindings grant
    // permissions without an org_users row.
    await deleteUserOrgGroupMemberships.run(client, { userId, orgId })
    await deleteAllUserOrgRoleBindings.run(client, { userId, orgId })
    await deleteOrgUserMembership.run(client, { userId, orgId })
    cloudlog({ requestId, message: 'SSO role mapping revoked org access', userId, orgId, hadMembership: !!existing })
    return { alreadyMember: false, noAccess: true }
  }

  const targetRole = isLastSuperAdmin ? 'org_super_admin' : access.orgRole
  if (isLastSuperAdmin && access.orgRole !== 'org_super_admin')
    cloudlog({ requestId, message: 'SSO role mapping would demote the last super admin; keeping org_super_admin', userId, orgId, mappedRole: access.orgRole })

  if (existing) {
    await updateOrgUserRoleById.run(client, { rbacRoleName: targetRole, membershipId: existing.id })
  }
  else {
    await insertOrgUserMembership.run(client, { userId, orgId, rbacRoleName: targetRole })
  }

  if (currentRole !== targetRole) {
    await deleteUserOrgScopeRoleBindings.run(client, { userId, orgId })
    await insertSsoMappedOrgRoleBinding.run(client, { userId, orgId, roleName: targetRole })
  }

  if (access.managedAppIds.length > 0) {
    // provisionOrgsInTransaction already holds this org's lock, so the app owner
    // read here cannot change. The role_bindings trigger takes the same lock, but
    // only after the insert has already selected the apps the org owns.
    // Drop this org's bindings on mapped apps the user no longer matches, or whose
    // role changed. A mapped app may have moved to another org: keep that org's bindings.
    await deleteStaleSsoMappedAppRoleBindings.run(client, {
      userId,
      orgId,
      managedAppIds: access.managedAppIds,
      appRoles: access.appRoles,
    })
    await insertSsoMappedAppRoleBindings.run(client, {
      userId,
      orgId,
      appRoles: access.appRoles,
    })
  }

  const removedGroupIds = access.managedGroupIds.filter(groupId => !access.groupIds.includes(groupId))
  if (removedGroupIds.length > 0)
    await deleteUserGroupMembershipsInSet.run(client, { userId, groupIds: removedGroupIds })
  if (access.groupIds.length > 0) {
    await insertSsoMappedGroupMemberships.run(client, {
      userId,
      orgId,
      groupIds: access.groupIds,
    })
  }

  return { alreadyMember: !!existing && !existing.is_invite }
}

// Moves the SSO identity to the existing account and deletes the SSO account, all
// or nothing. Returns null, with nothing changed, when the SSO account is in use:
// both accounts then stay separate.
async function mergeSsoIdentityWithExistingAccount(
  pgPool: Awaited<ReturnType<typeof getPgClient>>,
  requestId: string,
  params: {
    originalUserId: string
    duplicateUserId: string
    publicUser: PublicUserSeed
    resolveTargets: TargetResolver
    authorizedSsoProviders: string[]
  },
): Promise<{ noAccess: boolean } | null> {
  try {
    return await withPgTransaction(pgPool, async (pgClient) => {
      const targets = await params.resolveTargets(pgClient)
      const duplicateOrgs = await listUserOrgIds.run(pgClient, { userId: params.duplicateUserId })
      await lockOrgsInOrder(pgClient, [
        ...targets.map(target => target.orgId),
        ...duplicateOrgs.flatMap(row => row.org_id ? [row.org_id] : []),
        ...await listApikeyOrgIds(pgClient, params.originalUserId),
      ])
      if (await isSsoAccountInUse(pgClient, params.duplicateUserId, targets))
        return null

      let transferredIdentityCount = 0
      try {
        transferredIdentityCount = await transferSsoIdentities(pgClient, params.originalUserId, params.duplicateUserId, params.authorizedSsoProviders)
      }
      catch (identityTransferError) {
        cloudlogErr({ requestId, message: 'Failed to transfer SSO identity during merge', userId: params.duplicateUserId, originalUserId: params.originalUserId, error: identityTransferError })
        throw new Error('identity_transfer_failed')
      }

      if (transferredIdentityCount === 0) {
        cloudlogErr({ requestId, message: 'No SSO identities were transferred during merge', userId: params.duplicateUserId, originalUserId: params.originalUserId })
        throw new Error('identity_transfer_failed')
      }

      await ensurePublicUserRowExistsInTransaction(pgClient, requestId, params.publicUser)
      const membership = await provisionOrgsInTransaction(pgClient, requestId, params.originalUserId, targets)

      try {
        await setAuthUserSsoOnly(pgClient, params.originalUserId, params.authorizedSsoProviders)
      }
      catch (ssoFlagError) {
        cloudlogErr({ requestId, message: 'Failed to enforce SSO-only auth state on original user during merge', originalUserId: params.originalUserId, error: ssoFlagError })
        throw new Error('sso_flag_update_failed')
      }
      // Cascades to the profile and the memberships provisioned above.
      await deleteAuthUserById.run(pgClient, { userId: params.duplicateUserId })
      // The identity is still linked: the account belongs to this person even
      // when the mapping currently grants them no access.
      return { noAccess: membership.noAccess === true }
    })
  }
  catch (error) {
    cloudlogErr({ requestId, message: 'SSO merge transaction rolled back', userId: params.duplicateUserId, originalUserId: params.originalUserId, error })
    throw error
  }
}

app.post('/', async (c: Context<MiddlewareKeyVariables>) => {
  const auth = c.get('auth')
  if (!auth) {
    return quickError(401, 'not_authorized', 'Not authorized')
  }

  const userId = auth.userId
  const requestId = c.get('requestId')

  if (!userId) {
    return quickError(401, 'not_authorized', 'User ID not found in auth context')
  }

  const admin = gotrueAdmin(c)
  let pgClient: Awaited<ReturnType<typeof getPgClient>> | undefined
  const getSharedPgClient = async () => {
    pgClient ??= await getPgClient(c)
    return pgClient
  }

  try {
    // Verify the user actually authenticated via SSO (not email/password)
    const { data: userAuth, error: userAuthError } = await admin.getUserById(userId)

    if (userAuthError || !userAuth?.user) {
      cloudlogErr({ requestId, message: 'Failed to retrieve user auth data for SSO verification', userId, error: userAuthError })
      return quickError(500, 'user_auth_check_failed', 'Failed to verify authentication method')
    }

    const userProvider = userAuth.user.app_metadata?.provider
    const userProviders: string[] = userAuth.user.app_metadata?.providers ?? []
    const isSsoProvider = (p: string) => p === 'sso' || p.startsWith('sso:')
    if (!isSsoProvider(userProvider ?? '') && !userProviders.some(isSsoProvider)) {
      cloudlog({ requestId, message: 'User did not authenticate via SSO, rejecting provisioning', userId, provider: userProvider, providers: userProviders })
      return quickError(403, 'sso_auth_required', 'User must authenticate via SSO to be provisioned')
    }

    const userIdentities = userAuth.user.identities ?? []
    const trustedSsoProviders = getTrustedSsoProviders(userProvider ?? '', userIdentities)
    if (trustedSsoProviders.length === 0) {
      cloudlog({ requestId, message: 'User has no SSO identity, rejecting provisioning', userId })
      return quickError(403, 'sso_identity_required', 'User must have an SSO identity to be provisioned')
    }
    const authenticatedSsoProviders = getAuthenticatedSsoProviders(userProvider, userProviders, userIdentities)

    const userEmail = userAuth.user.email
    if (!userEmail) {
      return quickError(400, 'no_email', 'User has no email address')
    }
    const publicUserSeed = buildPublicUserSeed(c, userId, userEmail, userAuth.user.user_metadata)

    const userDomain = userEmail.split('@')[1]?.toLowerCase().trim()
    if (!userDomain) {
      return quickError(400, 'invalid_email', 'User email has no domain')
    }

    // Detect pre-existing auth identity with the same trusted email (different UUID).
    // This happens when SSO is enabled for a domain where users already had email/password accounts.
    // Supabase Auth creates a new auth_cf.users record instead of linking — we fix this by merging.
    //
    // Security note: never resolve the merge candidate from public.users.email. That profile
    // column is user-editable; only auth_cf.users.email and the current verified SSO session are
    // trusted identity sources for account linking. Unconfirmed auth_cf.users rows are ignored,
    // and so are accounts without a verified mailbox or a membership in an organization that
    // uses the domain's provider (see the query): the SSO user then keeps a separate account.
    // It also does once it is in use (isSsoAccountInUse). A merge resets every credential of the
    // existing account (setAuthUserSsoOnly).
    let resolvedExistingUserId: string | null = null
    try {
      resolvedExistingUserId = await findCanonicalAuthUserIdByEmail(await getSharedPgClient(), userEmail, userId, trustedSsoProviders)
      if (resolvedExistingUserId) {
        cloudlog({ requestId, message: 'Canonical pre-existing auth account found — will merge SSO identity after provider authorization', userId, originalUserId: resolvedExistingUserId, email: userEmail })
      }
    }
    catch (existingAuthUserError) {
      cloudlogErr({ requestId, message: 'Failed to check auth_cf.users for pre-existing account by email', userId, email: userEmail, error: existingAuthUserError })
      return quickError(500, 'user_lookup_failed', 'Failed to resolve existing account for SSO merge')
    }

    if (resolvedExistingUserId) {
      const originalUserId = resolvedExistingUserId
      cloudlog({ requestId, message: 'Pre-existing user found with same email — merging SSO identity', userId, originalUserId, email: userEmail })

      if (trustedSsoProviders.length === 0) {
        cloudlog({ requestId, message: 'User has no trusted SSO provider to transfer during merge', userId, originalUserId, provider: userProvider })
        return quickError(403, 'sso_identity_required', 'User must have a trusted SSO identity to be provisioned')
      }

      // Step 1: Resolve the SSO provider org so we can ensure the original user is a member
      let mergeProvider: ssoProvidersRef.Row | null = null
      let mergeProviderError: unknown = null
      try {
        mergeProvider = (await activeSsoProvidersByDomain(userDomain).run(await getSharedPgClient()))[0] ?? null
      }
      catch (error) {
        mergeProviderError = error
      }

      if (mergeProviderError) {
        cloudlogErr({ requestId, message: 'Failed to resolve SSO provider during merge', originalUserId, domain: userDomain, error: mergeProviderError })
        return quickError(500, 'provider_lookup_failed', 'Failed to resolve SSO provider for your email domain')
      }

      if (!mergeProvider) {
        cloudlogErr({ requestId, message: 'No active SSO provider found during merge', originalUserId, domain: userDomain })
        return quickError(404, 'provider_not_found', 'No active SSO provider found for your email domain')
      }

      const authorizedSsoProviders = getAuthorizedSsoProviders(mergeProvider, authenticatedSsoProviders)
      if (authorizedSsoProviders.length === 0) {
        cloudlog({ requestId, message: 'Authenticating SSO provider does not match email domain provider — aborting merge', userId, originalUserId, domain: userDomain, providerId: mergeProvider.id, externalProviderId: mergeProvider.provider_id, authenticatedProviders: authenticatedSsoProviders })
        return quickError(403, 'provider_mismatch', 'SSO provider does not match the email domain provider')
      }

      // Step 2: Transfer the SSO identity, provision the merged account and delete the
      // duplicate auth user atomically.
      let mergeResult: Awaited<ReturnType<typeof mergeSsoIdentityWithExistingAccount>>
      try {
        mergeResult = await mergeSsoIdentityWithExistingAccount(await getSharedPgClient(), requestId, {
          originalUserId,
          duplicateUserId: userId,
          publicUser: {
            ...publicUserSeed,
            id: originalUserId,
          },
          resolveTargets: client => resolveOrgTargets(client, mergeProvider, authorizedSsoProviders, userIdentities),
          authorizedSsoProviders,
        })
      }
      catch (mergeError) {
        if (mergeError instanceof Error) {
          if (mergeError.message === 'identity_transfer_failed') {
            return quickError(500, 'identity_transfer_failed', 'Failed to merge SSO identity with existing account')
          }
          if (mergeError.message === 'public_user_sync_failed') {
            return quickError(500, 'public_user_sync_failed', 'Failed to create user profile for merged SSO account')
          }
          if (mergeError.message === 'provision_failed') {
            return quickError(500, 'provision_failed', 'Failed to provision user to organization')
          }
          if (mergeError.message === 'sso_flag_update_failed') {
            return quickError(500, 'sso_flag_update_failed', 'Failed to enforce SSO on merged account')
          }
        }

        cloudlogErr({ requestId, message: 'Failed to complete SSO merge transaction', userId, originalUserId, error: mergeError })
        return quickError(500, 'merge_failed', 'Failed to merge SSO account')
      }

      if (mergeResult) {
        // A password sign-in that was already in flight can add a session, and use it,
        // right after the merge commits. The SSO user only signs in again after this response.
        try {
          const pgPool = await getSharedPgClient()
          await withPgTransaction(pgPool, async (client) => {
            await lockOrgsInOrder(client, await listApikeyOrgIds(client, originalUserId))
            await resetUserCredentials(client, originalUserId)
          })
        }
        catch (resetError) {
          cloudlogErr({ requestId, message: 'Failed to repeat the credential reset after SSO merge', originalUserId, error: resetError })
        }

        if (mergeResult.noAccess)
          return quickError(403, 'sso_no_access', 'Your identity provider does not grant you access to this organization. Contact your administrator.')

        cloudlog({ requestId, message: 'SSO account merged successfully, user must re-login', userId, originalUserId })
        return c.json({ success: true, merged: true })
      }
      cloudlog({ requestId, message: 'SSO account already in use, keeping both accounts separate', userId, originalUserId })
    }

    // Resolve the provider from the user's email domain server-side
    let provider: ssoProvidersRef.Row | null = null
    let providerError: unknown = null
    try {
      provider = (await activeSsoProvidersByDomain(userDomain).run(await getSharedPgClient()))[0] ?? null
    }
    catch (error) {
      providerError = error
    }

    if (providerError) {
      cloudlogErr({ requestId, message: 'Failed to resolve SSO provider for domain', userId, domain: userDomain, error: providerError })
      return quickError(500, 'provider_lookup_failed', 'Failed to resolve SSO provider for your email domain')
    }

    if (!provider) {
      cloudlog({ requestId, message: 'No active SSO provider found for domain', userId, domain: userDomain })
      return quickError(404, 'provider_not_found', 'No active SSO provider found for your email domain')
    }

    const authorizedSsoProviders = getAuthorizedSsoProviders(provider, authenticatedSsoProviders)
    if (authorizedSsoProviders.length === 0) {
      cloudlog({ requestId, message: 'Authenticating SSO provider does not match email domain provider — rejecting provisioning', userId, domain: userDomain, providerId: provider.id, externalProviderId: provider.provider_id, authenticatedProviders: authenticatedSsoProviders })
      return quickError(403, 'provider_mismatch', 'SSO provider does not match the email domain provider')
    }

    try {
      await ensurePublicUserRowExists(await getSharedPgClient(), requestId, publicUserSeed)
    }
    catch {
      return quickError(500, 'public_user_sync_failed', 'Failed to create user profile for SSO account')
    }

    let membershipResult: EnsureOrgMembershipResult
    try {
      membershipResult = await ensureOrgMembership(await getSharedPgClient(), requestId, userId, client => resolveOrgTargets(client, provider, authorizedSsoProviders, userIdentities))
    }
    catch {
      return quickError(500, 'provision_failed', 'Failed to provision user to organization')
    }

    if (membershipResult.noAccess) {
      return quickError(403, 'sso_no_access', 'Your identity provider does not grant you access to this organization. Contact your administrator.')
    }

    if (membershipResult.alreadyMember) {
      cloudlog({ requestId, message: 'User already belongs to org', userId, orgId: provider.org_id })
      return c.json({ success: true, already_member: true })
    }

    cloudlog({ requestId, message: 'SSO user provisioned successfully', userId, orgId: provider.org_id, providerId: provider.id })
    return c.json({ success: true })
  }
  finally {
    if (pgClient) {
      await closeClient(c, pgClient)
    }
  }
})
