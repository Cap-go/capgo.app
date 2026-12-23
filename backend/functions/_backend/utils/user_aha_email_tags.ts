import type { Context } from 'hono'
import type { Database } from './supabase.types.ts'
import { isBentoConfigured, syncBentoSubscriberTags } from './bento.ts'
import {
  backoffSweptUserAhaEmailSyncLease,
  claimExpiredUserAhaEmailSyncLease,
  claimUserAhaEmailSyncLease,
  releaseSweptUserAhaEmailSyncLease,
  releaseUserAhaEmailSyncLease,
} from './billing_queries.generated.ts'
import { cloudlogErr, serializeError } from './logging.ts'
import { parseOrgOnboardingIntent } from './org_onboarding_intent.ts'
import { closeClient, getPgClient } from './pg.ts'

// Keep syncing the legacy ab:new_emails tag for users with a known onboarding
// intent so Bento's live "Aha moment" workflow keeps routing them properly.
// Foreground sync uses atomic, uncached data-modifying CTEs scoped strictly to
// :userId inside public.user_aha_email_sync_leases (durably persisting the
// user's own expired aliases inside the new lease row so overlapping retries
// never lose an alias). After a foreground sync succeeds, a separate
// best-effort sweeper reserves due expired leases one at a time via
// FOR UPDATE SKIP LOCKED with ownership-checked release, repair-lease
// preservation on stalls, and independent exponential backoff so one rejected
// alias can never block healthy deliveries or starve newer expired rows.
export const AHA_EMAIL_ACTIVE_TAG = 'ab:new_emails'
export const AHA_EMAIL_REMOVED_TAG = 'ab:no_new_emails'
const MAX_RECONCILIATION_ATTEMPTS = 4
const AHA_EMAIL_LEASE_TTL_MS = 60 * 60 * 1000
const MAX_SWEEP_LEASES_PER_SYNC = 3
const SWEEP_BENTO_TIMEOUT_MS = 2_000
const SWEEP_BACKOFF_BASE_MS = 5 * 60 * 1000
const SWEEP_BACKOFF_MAX_MS = 24 * 60 * 60 * 1000

type UserAhaOnboardingRow = Pick<Database['public']['Tables']['users']['Row'], 'onboarding'> & {
  updated_at?: string | null
}

interface LegacyBentoSyncState {
  pending: boolean
  retired: boolean
  savedEmail?: string
  cleanupEmails: string[]
}

interface LeaseSnapshot {
  userExists: boolean
  userEmail: string
  userEligible: boolean
  allAliases: string[]
  eligibleEmails: Set<string>
  expiredLeaseKeys: string[]
  expiredLeaseRevisions: string[]
  activeLeaseRevision: string
}

interface LeaseQueryRow {
  user_exists: boolean
  user_email: string
  user_eligible: boolean
  all_aliases: unknown
  eligible_emails: unknown
  expired_lease_keys?: unknown
  expired_lease_revisions?: unknown
  active_lease_key?: string | null
  active_lease_revision?: string | number | null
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
      pending: false,
      retired: false,
      cleanupEmails: [],
    }
  }
  const bentoSync = isPlainObject(onboarding.abtests_bento_sync) ? onboarding.abtests_bento_sync : {}
  const cleanupEmails = Array.isArray(bentoSync.cleanup_emails)
    ? [...new Set(bentoSync.cleanup_emails.map(normalizeEmail).filter((email): email is string => email !== undefined))]
    : []
  const savedEmail = normalizeEmail(bentoSync.email)
  return {
    pending: bentoSync.pending === true,
    retired: bentoSync.retired === true,
    ...(savedEmail ? { savedEmail } : {}),
    cleanupEmails,
  }
}

// Intentionally ignores abtests_bento_sync.leases so claim/release UPDATE
// webhooks terminate immediately without starting recursive syncs.
function hasPendingLegacyNewEmailsSync(onboarding: unknown, currentEmail: string): boolean {
  const legacy = readLegacyBentoSyncState(onboarding)
  if (legacy.pending || legacy.cleanupEmails.length > 0)
    return true
  if (legacy.savedEmail !== undefined && legacy.savedEmail !== currentEmail)
    return true
  return !legacy.retired && hasLegacyNonANewEmailsBranch(onboarding)
}

function collectLegacyEmails(onboarding: unknown, target: Set<string>): void {
  const legacy = readLegacyBentoSyncState(onboarding)
  if (legacy.savedEmail)
    target.add(legacy.savedEmail)
  for (const email of legacy.cleanupEmails)
    target.add(email)
}

function stripBentoSync(onboarding: unknown): unknown {
  if (onboarding === null || onboarding === undefined)
    return {}
  if (!isPlainObject(onboarding) || !Object.hasOwn(onboarding, 'abtests_bento_sync'))
    return onboarding
  const copy: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(onboarding)) {
    if (key !== 'abtests_bento_sync')
      copy[key] = value
  }
  return copy
}

function isBentoSyncOnlyUpdate(
  emailChanged: boolean,
  recordOnboarding: unknown,
  oldOnboarding: unknown,
): boolean {
  if (emailChanged)
    return false
  const oldHasBentoSync = isPlainObject(oldOnboarding) && Object.hasOwn(oldOnboarding, 'abtests_bento_sync')
  const newHasBentoSync = isPlainObject(recordOnboarding) && Object.hasOwn(recordOnboarding, 'abtests_bento_sync')
  if (oldHasBentoSync === newHasBentoSync) {
    if (!oldHasBentoSync)
      return false
    const oldBentoSync = (oldOnboarding as Record<string, unknown>).abtests_bento_sync
    const newBentoSync = (recordOnboarding as Record<string, unknown>).abtests_bento_sync
    if (canonicalJson(oldBentoSync) === canonicalJson(newBentoSync))
      return false
  }
  return canonicalJson(stripBentoSync(oldOnboarding)) === canonicalJson(stripBentoSync(recordOnboarding))
}

export function isInternalAhaBentoSyncOnlyUserUpdate(
  record: Record<string, unknown>,
  oldRecord: Record<string, unknown> | undefined,
): boolean {
  if (!oldRecord)
    return false
  const keys = new Set([...Object.keys(record), ...Object.keys(oldRecord)])
  for (const key of keys) {
    if (key === 'updated_at' || key === 'onboarding')
      continue
    if (canonicalJson(record[key] ?? null) !== canonicalJson(oldRecord[key] ?? null))
      return false
  }
  return isBentoSyncOnlyUpdate(false, record.onboarding, oldRecord.onboarding)
}

function shouldSkipAhaEmailSync(
  normalizedSnapshotEmail: string,
  normalizedOldEmail: string | undefined,
  recordOnboarding: unknown,
  oldRecord?: UserAhaOnboardingRow,
): boolean {
  const snapshotEligible = hasAhaEmailEligibleIntent(recordOnboarding)
  const snapshotLegacySyncNeeded = hasPendingLegacyNewEmailsSync(recordOnboarding, normalizedSnapshotEmail)

  if (!oldRecord)
    return !snapshotEligible && !snapshotLegacySyncNeeded

  const emailChanged = (normalizedOldEmail ?? '') !== normalizedSnapshotEmail
  if (isBentoSyncOnlyUpdate(emailChanged, recordOnboarding, oldRecord.onboarding))
    return true

  const oldEligible = hasAhaEmailEligibleIntent(oldRecord.onboarding)
  if (!emailChanged && oldEligible === snapshotEligible && !snapshotLegacySyncNeeded)
    return true
  return !oldEligible && !snapshotEligible && !snapshotLegacySyncNeeded
}

function parseEmailArray(value: unknown): string[] {
  if (!Array.isArray(value))
    return []
  const normalized = value.map(normalizeEmail).filter((email): email is string => email !== undefined)
  return [...new Set(normalized)].sort(compareStrings)
}

function parseRevision(value: unknown): string | null {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 1)
    return String(value)
  if (typeof value === 'string' && /^[1-9]\d*$/.test(value))
    return value
  return null
}

function parseExpiredLeaseEntries(
  keysValue: unknown,
  revisionsValue: unknown,
): { expiredLeaseKeys: string[], expiredLeaseRevisions: string[] } {
  if (!Array.isArray(keysValue) || !Array.isArray(revisionsValue))
    return { expiredLeaseKeys: [], expiredLeaseRevisions: [] }
  const entries = new Map<string, string>()
  const len = Math.min(keysValue.length, revisionsValue.length)
  for (let i = 0; i < len; i++) {
    const key = keysValue[i]
    const rev = parseRevision(revisionsValue[i])
    if (typeof key === 'string' && key.length > 0 && rev !== null)
      entries.set(key, rev)
  }
  const sorted = [...entries.entries()].sort((a, b) => compareStrings(a[0], b[0]))
  return {
    expiredLeaseKeys: sorted.map(([key]) => key),
    expiredLeaseRevisions: sorted.map(([, rev]) => rev),
  }
}

function parseLeaseSnapshot(row: LeaseQueryRow): LeaseSnapshot {
  const allAliases = parseEmailArray(row.all_aliases)
  const eligibleEmails = new Set<string>(parseEmailArray(row.eligible_emails))
  const { expiredLeaseKeys, expiredLeaseRevisions } = parseExpiredLeaseEntries(
    row.expired_lease_keys,
    row.expired_lease_revisions,
  )
  const activeLeaseRevision = parseRevision(row.active_lease_revision) ?? '0'
  const userEmail = normalizeEmail(row.user_email) ?? ''
  return {
    userExists: row.user_exists,
    userEmail,
    userEligible: row.user_eligible,
    allAliases,
    eligibleEmails,
    expiredLeaseKeys,
    expiredLeaseRevisions,
    activeLeaseRevision,
  }
}

function buildAhaEmailTagUpdates(state: LeaseSnapshot): AhaEmailTagUpdate[] {
  const orderedEmails: string[] = []
  if (state.userEmail && state.allAliases.includes(state.userEmail))
    orderedEmails.push(state.userEmail)
  for (const alias of state.allAliases) {
    if (alias !== state.userEmail)
      orderedEmails.push(alias)
  }

  return orderedEmails.map((email) => {
    if (state.eligibleEmails.has(email)) {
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

function computeSweepBackoffMs(sweepAttempts: number): number {
  const exponent = Math.min(Math.max(0, Math.trunc(sweepAttempts)), 9)
  return Math.min(SWEEP_BACKOFF_MAX_MS, SWEEP_BACKOFF_BASE_MS * (2 ** exponent))
}

type PrimaryPgClient = Awaited<ReturnType<typeof getPgClient>>

interface PrimaryPgSession {
  pg: PrimaryPgClient
}

async function runWithFreshPrimaryRetry<T>(
  c: Context,
  session: PrimaryPgSession,
  operation: (pg: PrimaryPgClient) => Promise<T>,
): Promise<T> {
  try {
    return await operation(session.pg)
  }
  catch (firstError) {
    const stalePg = session.pg
    let freshPg: PrimaryPgClient
    try {
      freshPg = await getPgClient(c, false)
    }
    catch {
      throw firstError
    }
    session.pg = freshPg
    try {
      await closeClient(c, stalePg)
    }
    catch {
      // Best-effort cleanup of stale client; proceed with fresh client retry.
    }
    return await operation(freshPg)
  }
}

async function preserveForegroundLease(
  c: Context,
  session: PrimaryPgSession,
  userId: string,
  leaseKey: string,
  discoveredAliases: Set<string>,
): Promise<void> {
  if (discoveredAliases.size === 0)
    return
  const fallbackLeaseKey = crypto.randomUUID()
  const aliases = [...discoveredAliases].sort(compareStrings)
  const now = new Date()
  const leaseExpiresAt = new Date(now.getTime() + AHA_EMAIL_LEASE_TTL_MS).toISOString()
  const nowIso = now.toISOString()
  try {
    await runWithFreshPrimaryRetry(c, session, pg =>
      claimUserAhaEmailSyncLease.run(pg, {
        userId,
        leaseKey,
        fallbackLeaseKey,
        aliases,
        leaseExpiresAt,
        nowIso,
      }))
  }
  catch (preserveError) {
    cloudlogErr({
      requestId: c.get('requestId'),
      message: 'preserveForegroundLease error',
      error: serializeError(preserveError),
    })
  }
}

async function syncSweptBentoSubscriberTags(
  c: Context,
  updates: AhaEmailTagUpdate[],
): Promise<{ ok: boolean, timedOut: boolean }> {
  const controller = new AbortController()
  let timedOut = false
  const timeoutId = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, SWEEP_BENTO_TIMEOUT_MS)
  try {
    const result = await syncBentoSubscriberTags(c, updates, controller.signal)
    return { ok: result !== false && !timedOut, timedOut }
  }
  catch (error) {
    if (timedOut) {
      cloudlogErr({
        requestId: c.get('requestId'),
        message: 'sweepExpiredUserAhaEmailSyncLeases Bento timeout',
        error: serializeError(error),
      })
      return { ok: false, timedOut: true }
    }
    throw error
  }
  finally {
    clearTimeout(timeoutId)
  }
}

async function sweepExpiredUserAhaEmailSyncLeases(
  c: Context,
  session: PrimaryPgSession,
): Promise<void> {
  try {
    for (let swept = 0; swept < MAX_SWEEP_LEASES_PER_SYNC; swept++) {
      const sweepToken = crypto.randomUUID()
      const now = new Date()
      const claimed = await claimExpiredUserAhaEmailSyncLease.run(session.pg, {
        sweepToken,
        leaseExpiresAt: new Date(now.getTime() + AHA_EMAIL_LEASE_TTL_MS).toISOString(),
        nowIso: now.toISOString(),
      })
      if (!claimed)
        break

      let activeLeaseKey = claimed.lease_key
      const sweptUserId = claimed.user_id
      const sweepAttempts = claimed.sweep_attempts
      if (!sweptUserId) {
        const repairLeaseKey = crypto.randomUUID()
        const backoffUntil = new Date(Date.now() + computeSweepBackoffMs(sweepAttempts)).toISOString()
        try {
          await runWithFreshPrimaryRetry(c, session, pg =>
            backoffSweptUserAhaEmailSyncLease.run(pg, {
              leaseKey: activeLeaseKey,
              userId: '00000000-0000-0000-0000-000000000000',
              sweepToken,
              repairLeaseKey,
              aliases: [],
              sweepAttempts,
              preserveOnMissing: false,
              backoffUntil,
            }))
        }
        catch (backoffError) {
          cloudlogErr({
            requestId: c.get('requestId'),
            message: 'backoffSweptUserAhaEmailSyncLease error',
            error: serializeError(backoffError),
          })
        }
        continue
      }
      let allAliases = parseEmailArray(claimed.all_aliases)
      let eligibleEmails = new Set<string>(parseEmailArray(claimed.eligible_emails))
      let completed = false
      let bentoAttempted = false
      let sweepTimedOut = false
      let attemptRepairLeaseKey: string = crypto.randomUUID()

      try {
        for (let attempt = 0; attempt < MAX_RECONCILIATION_ATTEMPTS; attempt++) {
          attemptRepairLeaseKey = crypto.randomUUID()
          const updates = buildAhaEmailTagUpdates({
            userExists: false,
            userEmail: '',
            userEligible: false,
            allAliases,
            eligibleEmails,
            expiredLeaseKeys: [],
            expiredLeaseRevisions: [],
            activeLeaseRevision: '0',
          })
          if (updates.length > 0) {
            bentoAttempted = true
            const bentoResult = await syncSweptBentoSubscriberTags(c, updates)
            if (bentoResult.timedOut)
              sweepTimedOut = true
            if (!bentoResult.ok)
              break
          }

          const released = await releaseSweptUserAhaEmailSyncLease.run(session.pg, {
            leaseKey: activeLeaseKey,
            userId: sweptUserId,
            sweepToken,
            repairLeaseKey: attemptRepairLeaseKey,
            aliases: allAliases,
            expectedAliases: allAliases,
            expectedEligibleEmails: [...eligibleEmails].sort(compareStrings),
            leaseExpiresAt: new Date(Date.now() + AHA_EMAIL_LEASE_TTL_MS).toISOString(),
            sweepAttempts,
          })
          if (released.released === true) {
            completed = true
            break
          }

          activeLeaseKey = released.active_lease_key
          allAliases = [...new Set([...allAliases, ...parseEmailArray(released.all_aliases)])].sort(compareStrings)
          eligibleEmails = new Set<string>(parseEmailArray(released.eligible_emails))
        }
      }
      catch (error) {
        cloudlogErr({
          requestId: c.get('requestId'),
          message: 'sweepExpiredUserAhaEmailSyncLeases error',
          error: serializeError(error),
        })
      }

      if (!completed) {
        const repairLeaseKey = attemptRepairLeaseKey
        const backoffUntil = new Date(Date.now() + computeSweepBackoffMs(sweepAttempts)).toISOString()
        try {
          await runWithFreshPrimaryRetry(c, session, pg =>
            backoffSweptUserAhaEmailSyncLease.run(pg, {
              leaseKey: activeLeaseKey,
              userId: sweptUserId,
              sweepToken,
              repairLeaseKey,
              aliases: allAliases,
              sweepAttempts,
              preserveOnMissing: bentoAttempted,
              backoffUntil,
            }))
        }
        catch (backoffError) {
          cloudlogErr({
            requestId: c.get('requestId'),
            message: 'backoffSweptUserAhaEmailSyncLease error',
            error: serializeError(backoffError),
          })
        }
      }

      if (sweepTimedOut)
        break
    }
  }
  catch (error) {
    cloudlogErr({
      requestId: c.get('requestId'),
      message: 'sweepExpiredUserAhaEmailSyncLeases fatal error',
      error: serializeError(error),
    })
  }
}

export async function syncUserAhaEmailTags(
  c: Context,
  userId: string,
  snapshotEmail: string,
  record: UserAhaOnboardingRow,
  oldRecord?: UserAhaOnboardingRow,
  oldEmail?: string,
): Promise<boolean | undefined> {
  if (!isBentoConfigured(c))
    return undefined

  const normalizedSnapshotEmail = normalizeEmail(snapshotEmail) ?? ''
  const normalizedOldEmail = normalizeEmail(oldEmail)
  if (shouldSkipAhaEmailSync(normalizedSnapshotEmail, normalizedOldEmail, record.onboarding, oldRecord))
    return undefined

  const candidateEmails = new Set<string>(
    [normalizedOldEmail, normalizedSnapshotEmail].filter((email): email is string => Boolean(email)),
  )
  collectLegacyEmails(oldRecord?.onboarding, candidateEmails)
  collectLegacyEmails(record.onboarding, candidateEmails)

  const discoveredAliases = new Set<string>(candidateEmails)
  let leaseKey: string = crypto.randomUUID()
  const session: PrimaryPgSession = { pg: await getPgClient(c, false) }
  let bentoAttempted = false
  try {
    for (let attempt = 0; attempt < MAX_RECONCILIATION_ATTEMPTS; attempt++) {
      const now = new Date()
      const claimed = await claimUserAhaEmailSyncLease.run(session.pg, {
        userId,
        leaseKey,
        fallbackLeaseKey: crypto.randomUUID(),
        aliases: [...discoveredAliases].sort(compareStrings),
        leaseExpiresAt: new Date(now.getTime() + AHA_EMAIL_LEASE_TTL_MS).toISOString(),
        nowIso: now.toISOString(),
      })
      if (claimed.active_lease_key)
        leaseKey = claimed.active_lease_key
      const state = parseLeaseSnapshot(claimed)
      for (const alias of state.allAliases)
        discoveredAliases.add(alias)
      const updates = buildAhaEmailTagUpdates(state)

      if (updates.length > 0) {
        bentoAttempted = true
        if (await syncBentoSubscriberTags(c, updates) === false) {
          await preserveForegroundLease(c, session, userId, leaseKey, discoveredAliases)
          return false
        }
      }

      const released = await releaseUserAhaEmailSyncLease.run(session.pg, {
        userId,
        leaseKey,
        aliases: [...discoveredAliases].sort(compareStrings),
        expiredLeaseKeys: state.expiredLeaseKeys,
        expiredLeaseRevisions: state.expiredLeaseRevisions,
        expectedLeaseRevision: state.activeLeaseRevision,
        expectedUserExists: state.userExists,
        expectedEmail: state.userEmail,
        expectedEligible: state.userEligible,
        expectedAliases: state.allAliases,
        expectedEligibleEmails: [...state.eligibleEmails].sort(compareStrings),
        nowIso: new Date().toISOString(),
      })
      if (released.released === true) {
        await sweepExpiredUserAhaEmailSyncLeases(c, session)
        return true
      }

      for (const alias of parseEmailArray(released.all_aliases))
        discoveredAliases.add(alias)
    }

    // State kept changing across all passes; fail so PGMQ retries reconciliation.
    await preserveForegroundLease(c, session, userId, leaseKey, discoveredAliases)
    return false
  }
  catch (error) {
    if (bentoAttempted)
      await preserveForegroundLease(c, session, userId, leaseKey, discoveredAliases)
    throw error
  }
  finally {
    await closeClient(c, session.pg)
  }
}
