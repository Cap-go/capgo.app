import type { Context } from 'hono'
import type { JsonInput } from 'reylo'
import type { Database } from './supabase.types.ts'
import { isBentoConfigured, syncBentoSubscriberTags } from './bento.ts'
import {
  getUserBentoEventsState,
  listUsersByNormalizedEmails,
  retireUserLegacyAhaEmailSync,
} from './billing_queries.generated.ts'
import { parseOrgOnboardingIntent } from './org_onboarding_intent.ts'
import { closeClient, getPgClient } from './pg.ts'

// Keep syncing the legacy ab:new_emails tag for users with a known onboarding
// intent so Bento's live "Aha moment" workflow keeps routing them properly.
// Reconciles against the authoritative primary public.users row and checks
// every candidate address across all users before and after Bento delivery so
// out-of-order queue retries cannot re-enroll obsolete addresses, undo newer
// intent revocations, or delete tags owned by another eligible account.
export const AHA_EMAIL_ACTIVE_TAG = 'ab:new_emails'
export const AHA_EMAIL_REMOVED_TAG = 'ab:no_new_emails'
const MAX_RECONCILIATION_ATTEMPTS = 3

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
  emails: string[]
  eligibleEmails: Set<string>
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function normalizeEmail(value: unknown): string | undefined {
  if (typeof value !== 'string')
    return undefined
  const normalized = value.trim().toLowerCase()
  return normalized ? normalized : undefined
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value))
    return `[${value.map(canonicalJson).join(',')}]`
  if (isPlainObject(value)) {
    const keys = Object.keys(value).sort()
    return `{${keys.map(key => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`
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
  if (!isPlainObject(onboarding) || !Object.prototype.hasOwnProperty.call(onboarding, 'abtests_bento_sync')) {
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

function sameEmailOwnershipState(a: AuthoritativeAhaEmailState, b: AuthoritativeAhaEmailState): boolean {
  if (
    a.userExists !== b.userExists
    || a.userEmail !== b.userEmail
    || a.userEligible !== b.userEligible
    || a.emails.length !== b.emails.length
  ) {
    return false
  }
  for (let i = 0; i < a.emails.length; i++) {
    const email = a.emails[i]!
    if (email !== b.emails[i] || a.eligibleEmails.has(email) !== b.eligibleEmails.has(email))
      return false
  }
  return true
}

function sameAuthoritativeState(a: AuthoritativeAhaEmailState, b: AuthoritativeAhaEmailState): boolean {
  return sameEmailOwnershipState(a, b)
    && a.hasBentoSync === b.hasBentoSync
    && a.bentoSyncSignature === b.bentoSyncSignature
    && a.needsLegacyRetirement === b.needsLegacyRetirement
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
  const snapshotEligible = hasAhaEmailEligibleIntent(record.onboarding)
  const snapshotLegacySyncNeeded = hasPendingLegacyNewEmailsSync(record.onboarding, normalizedSnapshotEmail)

  if (!oldRecord) {
    if (!snapshotEligible && !snapshotLegacySyncNeeded)
      return undefined
  }
  else {
    const oldEligible = hasAhaEmailEligibleIntent(oldRecord.onboarding)
    const emailChanged = Boolean(normalizedOldEmail && normalizedOldEmail !== normalizedSnapshotEmail)
    if (!emailChanged && oldEligible === snapshotEligible && !snapshotLegacySyncNeeded)
      return undefined
    if (!oldEligible && !snapshotEligible && !snapshotLegacySyncNeeded)
      return undefined
  }

  const candidateEmails = new Set<string>(
    [normalizedOldEmail, normalizedSnapshotEmail].filter((email): email is string => Boolean(email)),
  )
  collectLegacyEmails(oldRecord?.onboarding, candidateEmails)
  collectLegacyEmails(record.onboarding, candidateEmails)
  const deletedEmails = new Set<string>()

  const pg = await getPgClient(c, false)
  try {
    const readAuthoritativeState = async (): Promise<AuthoritativeAhaEmailState> => {
      const row = await getUserBentoEventsState.run(pg, { userId })
      const userExists = row !== null
      const userEmail = normalizeEmail(row?.email) ?? ''
      const userEligible = Boolean(userEmail && hasAhaEmailEligibleIntent(row?.onboarding))
      const legacy = readLegacyBentoSyncState(row?.onboarding)
      if (userEmail)
        candidateEmails.add(userEmail)
      collectLegacyEmails(row?.onboarding, candidateEmails)

      const emails = [...candidateEmails].sort()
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
        emails,
        eligibleEmails,
      }
    }

    let nextState = await readAuthoritativeState()
    for (let attempt = 0; attempt < MAX_RECONCILIATION_ATTEMPTS; attempt++) {
      const current = nextState
      const orderedEmails: string[] = []
      if (current.userEmail && candidateEmails.has(current.userEmail))
        orderedEmails.push(current.userEmail)
      for (const email of candidateEmails) {
        if (email !== current.userEmail)
          orderedEmails.push(email)
      }

      const updates: Array<{ email: string, segments: string[], deleteSegments: string[] }> = []
      const pendingDeletes: string[] = []
      const pendingRestores: string[] = []
      for (const email of orderedEmails) {
        if (current.eligibleEmails.has(email)) {
          if (email === current.userEmail || deletedEmails.has(email)) {
            updates.push({
              email,
              segments: [AHA_EMAIL_ACTIVE_TAG],
              deleteSegments: [AHA_EMAIL_REMOVED_TAG],
            })
            if (deletedEmails.has(email))
              pendingRestores.push(email)
          }
        }
        else {
          updates.push({
            email,
            segments: [],
            deleteSegments: [AHA_EMAIL_ACTIVE_TAG, AHA_EMAIL_REMOVED_TAG],
          })
          pendingDeletes.push(email)
        }
      }

      if (updates.length > 0) {
        const synced = await syncBentoSubscriberTags(c, updates)
        if (synced === false)
          return false
        for (const email of pendingDeletes)
          deletedEmails.add(email)
        for (const email of pendingRestores)
          deletedEmails.delete(email)
      }

      const after = await readAuthoritativeState()
      if (sameAuthoritativeState(current, after)) {
        if (after.userExists && after.needsLegacyRetirement) {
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
            return true

          const afterMiss = await readAuthoritativeState()
          if (sameEmailOwnershipState(after, afterMiss) && !afterMiss.needsLegacyRetirement)
            return true

          nextState = afterMiss
          continue
        }
        return true
      }

      nextState = after
    }

    // State kept changing across all passes; fail so PGMQ retries reconciliation.
    return false
  }
  finally {
    await closeClient(c, pg)
  }
}
