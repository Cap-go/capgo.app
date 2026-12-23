import type { Context } from 'hono'
import type { JsonInput } from 'reylo'
import type { PgClient } from './pg.ts'
import type { Database } from './supabase.types.ts'
import { isBentoConfigured, syncBentoSubscriberTags } from './bento.ts'
import {
  getUserBentoEventsState,
  listUsersByNormalizedEmails,
  recordUserAhaEmailPendingAliases,
  retireUserLegacyAhaEmailSync,
} from './billing_queries.generated.ts'
import { parseOrgOnboardingIntent } from './org_onboarding_intent.ts'
import { closeClient, getPgClient } from './pg.ts'

// Keep syncing the legacy ab:new_emails tag for users with a known onboarding
// intent so Bento's live "Aha moment" workflow keeps routing them properly.
// Reconciles against the authoritative primary public.users row, durably
// records any out-of-payload alias before Bento delivery, and checks every
// candidate address across all users before and after delivery so retries
// cannot re-enroll obsolete addresses, undo newer intent revocations, or lose
// cleanup/restore work across invocation boundaries.
export const AHA_EMAIL_ACTIVE_TAG = 'ab:new_emails'
export const AHA_EMAIL_REMOVED_TAG = 'ab:no_new_emails'
const MAX_RECONCILIATION_ATTEMPTS = 4

interface LegacyBentoSyncState {
  hasRawKey: boolean
  rawValue: unknown
  pending: boolean
  retired: boolean
  savedEmail?: string
  cleanupEmails: string[]
}

interface AuthoritativeAhaEmailState {
  userExists: boolean
  userEmail: string
  userEligible: boolean
  hasBentoSync: boolean
  rawBentoSync: unknown
  bentoSyncSignature: string
  needsLegacyRetirement: boolean
  persistedAliases: Set<string>
  emails: string[]
  eligibleEmails: Set<string>
}

interface AhaEmailTagUpdate {
  email: string
  segments: string[]
  deleteSegments: string[]
}

function compareStrings(a: string, b: string): number {
  return a.localeCompare(b)
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function normalizeEmail(value: unknown): string | undefined {
  if (typeof value !== 'string')
    return undefined
  const normalized = value.trim().toLowerCase()
  return normalized || undefined
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value))
    return `[${value.map(canonicalJson).join(',')}]`
  if (isPlainObject(value)) {
    const keys = Object.keys(value).sort(compareStrings)
    const entries = keys.map(key => `${JSON.stringify(key)}:${canonicalJson(value[key])}`)
    return `{${entries.join(',')}}`
  }
  return JSON.stringify(value) ?? 'null'
}

export function hasAhaEmailEligibleIntent(onboarding: unknown): boolean {
  return parseOrgOnboardingIntent(onboarding) !== 'unknown'
}

function hasLegacyNonANewEmailsBranch(onboarding: unknown): boolean {
  if (!isPlainObject(onboarding))
    return false
  const abtests = onboarding.abtests
  if (!isPlainObject(abtests))
    return false
  const newEmails = abtests.new_emails
  if (!isPlainObject(newEmails))
    return false
  return typeof newEmails.branch === 'string' && newEmails.branch !== 'A'
}

function readLegacyBentoSyncState(onboarding: unknown): LegacyBentoSyncState {
  if (!isPlainObject(onboarding) || !Object.hasOwn(onboarding, 'abtests_bento_sync')) {
    return {
      hasRawKey: false,
      rawValue: undefined,
      pending: false,
      retired: false,
      cleanupEmails: [],
    }
  }
  const rawValue = onboarding.abtests_bento_sync
  const bentoSync = isPlainObject(rawValue) ? rawValue : {}
  const cleanupEmails = Array.isArray(bentoSync.cleanup_emails)
    ? [...new Set(bentoSync.cleanup_emails.map(normalizeEmail).filter((email): email is string => email !== undefined))]
    : []
  const savedEmail = normalizeEmail(bentoSync.email)
  return {
    hasRawKey: true,
    rawValue,
    pending: bentoSync.pending === true,
    retired: bentoSync.retired === true,
    ...(savedEmail ? { savedEmail } : {}),
    cleanupEmails,
  }
}

function hasPendingLegacyNewEmailsSync(onboarding: unknown, currentEmail: string): boolean {
  const legacy = readLegacyBentoSyncState(onboarding)
  if (legacy.pending || legacy.cleanupEmails.length > 0)
    return true
  if (legacy.savedEmail !== undefined && legacy.savedEmail !== currentEmail)
    return true
  return !legacy.retired && hasLegacyNonANewEmailsBranch(onboarding)
}

function needsLegacyRetirement(onboarding: unknown): boolean {
  const legacy = readLegacyBentoSyncState(onboarding)
  if (hasLegacyNonANewEmailsBranch(onboarding))
    return !(isPlainObject(legacy.rawValue) && Object.keys(legacy.rawValue).length === 1 && legacy.rawValue.retired === true)
  return legacy.hasRawKey
}

function collectLegacyEmails(onboarding: unknown, target: Set<string>): void {
  const legacy = readLegacyBentoSyncState(onboarding)
  if (legacy.savedEmail)
    target.add(legacy.savedEmail)
  for (const email of legacy.cleanupEmails)
    target.add(email)
}

function shouldSkipAhaEmailSync(
  normalizedSnapshotEmail: string,
  normalizedOldEmail: string | undefined,
  recordOnboarding: unknown,
  oldRecord?: Pick<Database['public']['Tables']['users']['Row'], 'onboarding'>,
): boolean {
  const snapshotEligible = hasAhaEmailEligibleIntent(recordOnboarding)
  const snapshotLegacySyncNeeded = hasPendingLegacyNewEmailsSync(recordOnboarding, normalizedSnapshotEmail)

  if (!oldRecord)
    return !snapshotEligible && !snapshotLegacySyncNeeded

  const oldEligible = hasAhaEmailEligibleIntent(oldRecord.onboarding)
  const emailChanged = Boolean(normalizedOldEmail && normalizedOldEmail !== normalizedSnapshotEmail)
  if (!emailChanged && oldEligible === snapshotEligible && !snapshotLegacySyncNeeded)
    return true
  return !oldEligible && !snapshotEligible && !snapshotLegacySyncNeeded
}

function sameEmailOwnershipState(a: AuthoritativeAhaEmailState, b: AuthoritativeAhaEmailState): boolean {
  if (
    a.userExists !== b.userExists
    || a.userEmail !== b.userEmail
    || a.userEligible !== b.userEligible
    || a.emails.length !== b.emails.length
  ) {
    return false
  }
  return a.emails.every((email, i) => email === b.emails[i] && a.eligibleEmails.has(email) === b.eligibleEmails.has(email))
}

function sameAuthoritativeState(a: AuthoritativeAhaEmailState, b: AuthoritativeAhaEmailState): boolean {
  return sameEmailOwnershipState(a, b)
    && a.hasBentoSync === b.hasBentoSync
    && a.bentoSyncSignature === b.bentoSyncSignature
    && a.needsLegacyRetirement === b.needsLegacyRetirement
}

function buildAhaEmailTagUpdates(
  candidateEmails: Set<string>,
  current: AuthoritativeAhaEmailState,
): AhaEmailTagUpdate[] {
  const orderedEmails: string[] = []
  if (current.userEmail && candidateEmails.has(current.userEmail))
    orderedEmails.push(current.userEmail)
  for (const email of candidateEmails) {
    if (email !== current.userEmail)
      orderedEmails.push(email)
  }

  return orderedEmails.map((email) => {
    if (current.eligibleEmails.has(email)) {
      return {
        email,
        segments: [AHA_EMAIL_ACTIVE_TAG],
        deleteSegments: [AHA_EMAIL_REMOVED_TAG],
      }
    }
    return {
      email,
      segments: [],
      deleteSegments: [AHA_EMAIL_ACTIVE_TAG, AHA_EMAIL_REMOVED_TAG],
    }
  })
}

async function readAuthoritativeAhaEmailState(
  pg: PgClient,
  userId: string,
  candidateEmails: Set<string>,
): Promise<AuthoritativeAhaEmailState> {
  const row = await getUserBentoEventsState.run(pg, { userId })
  const userExists = row !== null
  const userEmail = normalizeEmail(row?.email) ?? ''
  const userEligible = Boolean(userEmail && hasAhaEmailEligibleIntent(row?.onboarding))
  const legacy = readLegacyBentoSyncState(row?.onboarding)
  const persistedAliases = new Set<string>()
  collectLegacyEmails(row?.onboarding, persistedAliases)

  if (userEmail)
    candidateEmails.add(userEmail)
  for (const alias of persistedAliases)
    candidateEmails.add(alias)

  const emails = [...candidateEmails].sort(compareStrings)
  const eligibleEmails = new Set<string>()
  if (emails.length > 0) {
    const owners = await listUsersByNormalizedEmails.run(pg, { emails })
    for (const owner of owners) {
      if (hasAhaEmailEligibleIntent(owner.onboarding))
        eligibleEmails.add(owner.normalized_email)
    }
  }

  return {
    userExists,
    userEmail,
    userEligible,
    hasBentoSync: legacy.hasRawKey,
    rawBentoSync: legacy.rawValue,
    bentoSyncSignature: legacy.hasRawKey ? canonicalJson(legacy.rawValue) : 'ABSENT',
    needsLegacyRetirement: userExists && needsLegacyRetirement(row?.onboarding),
    persistedAliases,
    emails,
    eligibleEmails,
  }
}

async function persistOutOfPayloadAliases(
  pg: PgClient,
  userId: string,
  immutablePayloadEmails: Set<string>,
  candidateEmails: Set<string>,
  current: AuthoritativeAhaEmailState,
): Promise<'ready' | 'reread'> {
  if (!current.userExists)
    return 'ready'

  const unrecordedAliases = [...candidateEmails]
    .filter(email => !immutablePayloadEmails.has(email) && !current.persistedAliases.has(email))
    .sort(compareStrings)
  if (unrecordedAliases.length === 0)
    return 'ready'

  const recorded = await recordUserAhaEmailPendingAliases.run(pg, {
    userId,
    expectedEmail: current.userEmail,
    expectedEligible: current.userEligible,
    aliases: unrecordedAliases,
  })
  if (!recorded)
    return 'reread'

  const recordedAliases = new Set<string>()
  collectLegacyEmails({ abtests_bento_sync: recorded.bento_sync }, recordedAliases)
  let discoveredNewAlias = false
  for (const alias of recordedAliases) {
    if (!candidateEmails.has(alias)) {
      candidateEmails.add(alias)
      discoveredNewAlias = true
    }
  }
  if (discoveredNewAlias)
    return 'reread'

  current.hasBentoSync = true
  current.rawBentoSync = recorded.bento_sync
  current.bentoSyncSignature = canonicalJson(recorded.bento_sync)
  current.needsLegacyRetirement = true
  for (const alias of recordedAliases)
    current.persistedAliases.add(alias)
  for (const alias of unrecordedAliases)
    current.persistedAliases.add(alias)
  return 'ready'
}

async function retireStableLegacyState(
  pg: PgClient,
  userId: string,
  candidateEmails: Set<string>,
  after: AuthoritativeAhaEmailState,
): Promise<AuthoritativeAhaEmailState | null> {
  if (!after.userExists || !after.needsLegacyRetirement)
    return null

  const retired = await retireUserLegacyAhaEmailSync.run(pg, {
    userId,
    expectedEmail: after.userEmail,
    expectedEligible: after.userEligible,
    hasExpectedBentoSync: after.hasBentoSync,
    expectedBentoSync: after.hasBentoSync && after.rawBentoSync !== null
      ? (after.rawBentoSync as JsonInput)
      : undefined,
  })
  if (retired)
    return null

  const afterMiss = await readAuthoritativeAhaEmailState(pg, userId, candidateEmails)
  if (sameEmailOwnershipState(after, afterMiss) && !afterMiss.needsLegacyRetirement)
    return null
  return afterMiss
}

export async function syncUserAhaEmailTags(
  c: Context,
  userId: string,
  snapshotEmail: string,
  record: Pick<Database['public']['Tables']['users']['Row'], 'onboarding'>,
  oldRecord?: Pick<Database['public']['Tables']['users']['Row'], 'onboarding'>,
  oldEmail?: string,
): Promise<boolean | undefined> {
  if (!isBentoConfigured(c))
    return undefined

  const normalizedSnapshotEmail = normalizeEmail(snapshotEmail) ?? ''
  const normalizedOldEmail = normalizeEmail(oldEmail)
  if (shouldSkipAhaEmailSync(normalizedSnapshotEmail, normalizedOldEmail, record.onboarding, oldRecord))
    return undefined

  const immutablePayloadEmails = new Set<string>(
    [normalizedOldEmail, normalizedSnapshotEmail].filter((email): email is string => Boolean(email)),
  )
  collectLegacyEmails(oldRecord?.onboarding, immutablePayloadEmails)
  collectLegacyEmails(record.onboarding, immutablePayloadEmails)
  const candidateEmails = new Set<string>(immutablePayloadEmails)

  const pg = await getPgClient(c, false)
  try {
    let nextState = await readAuthoritativeAhaEmailState(pg, userId, candidateEmails)
    for (let attempt = 0; attempt < MAX_RECONCILIATION_ATTEMPTS; attempt++) {
      const current = nextState
      const persistStatus = await persistOutOfPayloadAliases(pg, userId, immutablePayloadEmails, candidateEmails, current)
      if (persistStatus === 'reread') {
        nextState = await readAuthoritativeAhaEmailState(pg, userId, candidateEmails)
        continue
      }

      const updates = buildAhaEmailTagUpdates(candidateEmails, current)
      if (updates.length > 0 && await syncBentoSubscriberTags(c, updates) === false)
        return false

      const after = await readAuthoritativeAhaEmailState(pg, userId, candidateEmails)
      if (!sameAuthoritativeState(current, after)) {
        nextState = after
        continue
      }

      const retryState = await retireStableLegacyState(pg, userId, candidateEmails, after)
      if (!retryState)
        return true
      nextState = retryState
    }

    // State kept changing across all passes; fail so PGMQ retries reconciliation.
    return false
  }
  finally {
    await closeClient(c, pg)
  }
}
