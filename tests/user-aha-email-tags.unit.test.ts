import type { Json } from '../supabase/functions/_backend/utils/supabase.types.ts'
import { beforeEach, describe, expect, it, vi } from 'vitest'

interface SimUser {
  id: string
  email: string | null
  onboarding: Record<string, unknown>
}

interface SimUpdate {
  email: string
  segments: string[]
  deleteSegments: string[]
}

interface ClaimParams {
  userId: string
  leaseKey: string
  fallbackLeaseKey: string
  aliases: string[]
  leaseExpiresAt: string
  nowIso: string
}

interface ReleaseParams {
  userId: string
  leaseKey: string
  aliases: string[]
  expiredLeaseKeys: string[]
  expiredLeaseRevisions: string[]
  expectedLeaseRevision: string
  expectedUserExists: boolean
  expectedEmail: string
  expectedEligible: boolean
  expectedAliases: string[]
  expectedEligibleEmails: string[]
  nowIso: string
}

interface ClaimExpiredParams {
  sweepToken: string
  leaseExpiresAt: string
  nowIso: string
}

interface ClaimExpiredRow {
  lease_key: string
  user_id: string
  sweep_attempts: number
  all_aliases: string[]
  eligible_emails: string[]
}

interface ReleaseSweptParams {
  leaseKey: string
  userId: string
  sweepToken: string
  repairLeaseKey: string
  aliases: string[]
  expectedAliases: string[]
  expectedEligibleEmails: string[]
  leaseExpiresAt: string
  sweepAttempts: number
}

interface ReleaseSweptRow {
  released: boolean
  active_lease_key: string
  all_aliases: string[]
  eligible_emails: string[]
}

interface BackoffSweptParams {
  leaseKey: string
  userId: string
  sweepToken: string
  repairLeaseKey: string
  aliases: string[]
  sweepAttempts: number
  preserveOnMissing: boolean
  backoffUntil: string
}

interface BackoffSweptRow {
  lease_key: string
  sweep_attempts: number
  expires_at: string
}

interface LeaseRow {
  user_exists: boolean
  user_email: string
  user_eligible: boolean
  all_aliases: string[]
  eligible_emails: string[]
  expired_lease_keys?: string[]
  expired_lease_revisions?: string[]
  active_lease_key: string
  active_lease_revision: string
}

const {
  backoffSweptUserAhaEmailSyncLeaseRunMock,
  bentoState,
  claimExpiredUserAhaEmailSyncLeaseRunMock,
  claimUserAhaEmailSyncLeaseRunMock,
  closeClientMock,
  getPgClientMock,
  releaseSweptUserAhaEmailSyncLeaseRunMock,
  releaseUserAhaEmailSyncLeaseRunMock,
  syncBentoSubscriberTagsMock,
} = vi.hoisted(() => ({
  backoffSweptUserAhaEmailSyncLeaseRunMock: vi.fn(async (_pg: unknown, _params: BackoffSweptParams): Promise<BackoffSweptRow | null> => null),
  bentoState: { configured: true },
  claimExpiredUserAhaEmailSyncLeaseRunMock: vi.fn(async (_pg: unknown, _params: ClaimExpiredParams): Promise<ClaimExpiredRow | null> => null),
  claimUserAhaEmailSyncLeaseRunMock: vi.fn(async (_pg: unknown, _params: ClaimParams): Promise<LeaseRow> => ({
    user_exists: false,
    user_email: '',
    user_eligible: false,
    all_aliases: [],
    eligible_emails: [],
    active_lease_key: _params.leaseKey,
    active_lease_revision: '1',
  })),
  closeClientMock: vi.fn((_c: unknown, _pg: unknown): void => undefined),
  getPgClientMock: vi.fn(async () => ({ id: 'pg' })),
  releaseSweptUserAhaEmailSyncLeaseRunMock: vi.fn(async (_pg: unknown, _params: ReleaseSweptParams): Promise<ReleaseSweptRow> => ({
    released: true,
    active_lease_key: _params.leaseKey,
    all_aliases: [],
    eligible_emails: [],
  })),
  releaseUserAhaEmailSyncLeaseRunMock: vi.fn(async (_pg: unknown, _params: ReleaseParams): Promise<Omit<LeaseRow, 'active_lease_key' | 'active_lease_revision'> & { released: boolean }> => ({
    released: true,
    user_exists: false,
    user_email: '',
    user_eligible: false,
    all_aliases: [],
    eligible_emails: [],
  })),
  syncBentoSubscriberTagsMock: vi.fn(async (_c: unknown, _updates: SimUpdate[], _signal?: AbortSignal) => true as boolean | undefined),
}))

vi.mock('../supabase/functions/_backend/utils/bento.ts', () => ({
  isBentoConfigured: () => bentoState.configured,
  syncBentoSubscriberTags: syncBentoSubscriberTagsMock,
}))

vi.mock('../supabase/functions/_backend/utils/pg.ts', () => ({
  closeClient: closeClientMock,
  getPgClient: getPgClientMock,
}))

vi.mock('../supabase/functions/_backend/utils/billing_queries.generated.ts', () => ({
  backoffSweptUserAhaEmailSyncLease: {
    run: backoffSweptUserAhaEmailSyncLeaseRunMock,
  },
  claimExpiredUserAhaEmailSyncLease: {
    run: claimExpiredUserAhaEmailSyncLeaseRunMock,
  },
  claimUserAhaEmailSyncLease: {
    run: claimUserAhaEmailSyncLeaseRunMock,
  },
  releaseSweptUserAhaEmailSyncLease: {
    run: releaseSweptUserAhaEmailSyncLeaseRunMock,
  },
  releaseUserAhaEmailSyncLease: {
    run: releaseUserAhaEmailSyncLeaseRunMock,
  },
}))

const {
  AHA_EMAIL_ACTIVE_TAG,
  hasAhaEmailEligibleIntent,
  syncUserAhaEmailTags,
} = await import('../supabase/functions/_backend/utils/user_aha_email_tags.ts')

const ctx = { get: () => 'req-1' } as any
const USER_ID = '11111111-1111-4111-8111-111111111111'
const OTHER_USER_ID = '22222222-2222-4222-8222-222222222222'

function compareStrings(a: string, b: string) {
  return a.localeCompare(b)
}

function normalize(email: string) {
  return email.trim().toLowerCase()
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function hasNonANewEmailsBranch(onboarding: Record<string, unknown>): boolean {
  const abtests = onboarding.abtests
  if (!isPlainObject(abtests))
    return false
  const newEmails = abtests.new_emails
  return isPlainObject(newEmails) && typeof newEmails.branch === 'string' && newEmails.branch !== 'A'
}

function computeEligibleEmails(users: Map<string, SimUser>, allAliases: string[]): string[] {
  const wanted = new Set(allAliases)
  const eligible = new Set<string>()
  for (const user of users.values()) {
    if (user.email && hasAhaEmailEligibleIntent(user.onboarding)) {
      const email = normalize(user.email)
      if (wanted.has(email))
        eligible.add(email)
    }
  }
  return [...eligible].sort(compareStrings)
}

interface SimLease {
  leaseKey: string
  userId: string
  aliases: string[]
  expiresAt: string
  sweepToken?: string | null
  lastBackoffToken?: string | null
  sweepAttempts?: number
  revision?: string
}

function createLeaseHarness(initialUsers: SimUser[], initialTags: Record<string, string[]> = {}) {
  const users = new Map<string, SimUser>(initialUsers.map(u => [u.id, { ...u, onboarding: structuredClone(u.onboarding) }]))
  const leases = new Map<string, SimLease>()
  const bentoTags = new Map<string, Set<string>>(Object.entries(initialTags).map(([email, tags]) => [normalize(email), new Set(tags)]))
  let nextRevision = 100
  const allocRevision = () => String(++nextRevision)

  const collectOwnExpiredLeases = (userId: string, excludeLeaseKey: string, nowMs: number): Array<{ leaseKey: string, revision: string }> =>
    [...leases.values()]
      .filter(lease => lease.userId === userId && lease.leaseKey !== excludeLeaseKey && Date.parse(lease.expiresAt) <= nowMs)
      .sort((a, b) => {
        const dt = Date.parse(a.expiresAt) - Date.parse(b.expiresAt)
        return dt !== 0 ? dt : compareStrings(a.leaseKey, b.leaseKey)
      })
      .slice(0, 20)
      .map(lease => ({ leaseKey: lease.leaseKey, revision: lease.revision ?? '0' }))
      .sort((a, b) => compareStrings(a.leaseKey, b.leaseKey))

  const collectRowAliasesForUser = (
    userId: string,
    leaseKey: string,
    seedAliases: string[],
  ): string[] => {
    const out = new Set<string>(seedAliases.map(normalize).filter(Boolean))
    const user = users.get(userId)
    if (user) {
      if (user.email)
        out.add(normalize(user.email))
      const sync = user.onboarding.abtests_bento_sync
      if (isPlainObject(sync)) {
        if (typeof sync.email === 'string' && sync.email.trim())
          out.add(normalize(sync.email))
        if (Array.isArray(sync.cleanup_emails)) {
          for (const alias of sync.cleanup_emails) {
            if (typeof alias === 'string' && alias.trim())
              out.add(normalize(alias))
          }
        }
      }
    }
    for (const lease of leases.values()) {
      if (lease.userId === userId || lease.leaseKey === leaseKey) {
        for (const alias of lease.aliases) {
          if (alias.trim())
            out.add(normalize(alias))
        }
      }
    }
    return [...out].sort(compareStrings)
  }

  const applyBentoBatch = (updates: SimUpdate[]) => {
    for (const update of updates) {
      const key = normalize(update.email)
      const tags = bentoTags.get(key) ?? new Set<string>()
      for (const seg of update.deleteSegments)
        tags.delete(seg)
      for (const seg of update.segments)
        tags.add(seg)
      bentoTags.set(key, tags)
    }
  }

  const deadHandles = new Set<unknown>()
  const commitThenDropHandles = new Set<unknown>()
  const assertAlive = (pg: unknown) => {
    if (deadHandles.has(pg))
      throw new Error('connection closed')
  }
  const maybeDropAfterCommit = (pg: unknown) => {
    if (commitThenDropHandles.has(pg)) {
      commitThenDropHandles.delete(pg)
      deadHandles.add(pg)
      throw new Error('connection closed')
    }
  }

  claimUserAhaEmailSyncLeaseRunMock.mockImplementation(async (pg, params) => {
    assertAlive(pg)
    const nowMs = Date.parse(params.nowIso)
    const user = users.get(params.userId)
    const ownExpired = collectOwnExpiredLeases(params.userId, params.leaseKey, nowMs)
    const mergedAliases = collectRowAliasesForUser(params.userId, params.leaseKey, params.aliases)
    const existing = leases.get(params.leaseKey)
    let activeLeaseKey = params.leaseKey
    let activeLeaseRevision = '0'
    let storedAliases: string[]
    const existingFallback = leases.get(params.fallbackLeaseKey)
    if (existingFallback && (existingFallback.sweepToken ?? null) === null) {
      activeLeaseKey = params.fallbackLeaseKey
      storedAliases = [...new Set([...existingFallback.aliases, ...mergedAliases].map(normalize).filter(Boolean))].sort(compareStrings)
      existingFallback.aliases = storedAliases
      existingFallback.expiresAt = params.leaseExpiresAt
      existingFallback.revision = allocRevision()
      activeLeaseRevision = existingFallback.revision
    }
    else if (existing && (existing.sweepToken ?? null) !== null) {
      activeLeaseKey = params.fallbackLeaseKey
      storedAliases = [...new Set(mergedAliases.map(normalize).filter(Boolean))].sort(compareStrings)
      activeLeaseRevision = allocRevision()
      leases.set(activeLeaseKey, {
        leaseKey: activeLeaseKey,
        userId: params.userId,
        aliases: storedAliases,
        expiresAt: params.leaseExpiresAt,
        sweepToken: null,
        sweepAttempts: 0,
        revision: activeLeaseRevision,
      })
    }
    else {
      storedAliases = [...new Set([...(existing?.aliases ?? []), ...mergedAliases].map(normalize).filter(Boolean))].sort(compareStrings)
      activeLeaseRevision = allocRevision()
      leases.set(params.leaseKey, {
        leaseKey: params.leaseKey,
        userId: params.userId,
        aliases: storedAliases,
        expiresAt: params.leaseExpiresAt,
        sweepToken: null,
        sweepAttempts: existing?.sweepAttempts ?? 0,
        revision: activeLeaseRevision,
      })
    }
    maybeDropAfterCommit(pg)
    return {
      user_exists: Boolean(user),
      user_email: user?.email ? normalize(user.email) : '',
      user_eligible: Boolean(user && hasAhaEmailEligibleIntent(user.onboarding)),
      all_aliases: storedAliases,
      eligible_emails: computeEligibleEmails(users, storedAliases),
      expired_lease_keys: ownExpired.map(entry => entry.leaseKey),
      expired_lease_revisions: ownExpired.map(entry => entry.revision),
      active_lease_key: activeLeaseKey,
      active_lease_revision: activeLeaseRevision,
    }
  })

  releaseUserAhaEmailSyncLeaseRunMock.mockImplementation(async (pg, params) => {
    assertAlive(pg)
    const nowMs = Date.parse(params.nowIso)
    const user = users.get(params.userId)
    const userExists = Boolean(user)
    const userEmail = user?.email ? normalize(user.email) : ''
    const userEligible = Boolean(user && hasAhaEmailEligibleIntent(user.onboarding))
    const allAliases = collectRowAliasesForUser(params.userId, params.leaseKey, params.aliases)
    const eligibleEmails = computeEligibleEmails(users, allAliases)
    const normExpAliases = [...new Set(params.expectedAliases.map(normalize).filter(Boolean))].sort(compareStrings)
    const normExpEligible = [...new Set(params.expectedEligibleEmails.map(normalize).filter(Boolean))].sort(compareStrings)
    const stateMatches = userExists === params.expectedUserExists
      && userEmail === params.expectedEmail
      && userEligible === params.expectedEligible
      && JSON.stringify(allAliases) === JSON.stringify(normExpAliases)
      && JSON.stringify(eligibleEmails) === JSON.stringify(normExpEligible)

    if (stateMatches) {
      if (user) {
        const nextOnboarding = { ...user.onboarding }
        if (hasNonANewEmailsBranch(nextOnboarding)) {
          nextOnboarding.abtests_bento_sync = { retired: true }
        }
        else {
          delete nextOnboarding.abtests_bento_sync
        }
        user.onboarding = nextOnboarding
      }
      const ownLease = leases.get(params.leaseKey)
      if (ownLease && (ownLease.sweepToken ?? null) === null && (ownLease.revision ?? '0') === params.expectedLeaseRevision)
        leases.delete(params.leaseKey)
      const pairCount = Math.min(params.expiredLeaseKeys.length, params.expiredLeaseRevisions.length)
      for (let i = 0; i < pairCount; i++) {
        const expiredKey = params.expiredLeaseKeys[i]!
        const expectedRev = params.expiredLeaseRevisions[i]!
        const lease = leases.get(expiredKey)
        if (
          lease
          && lease.userId === params.userId
          && (lease.sweepToken ?? null) === null
          && (lease.revision ?? '0') === expectedRev
          && Date.parse(lease.expiresAt) <= nowMs
        ) {
          leases.delete(expiredKey)
        }
      }
    }

    return {
      released: stateMatches,
      user_exists: userExists,
      user_email: userEmail,
      user_eligible: userEligible,
      all_aliases: allAliases,
      eligible_emails: eligibleEmails,
    }
  })

  claimExpiredUserAhaEmailSyncLeaseRunMock.mockImplementation(async (pg, params) => {
    assertAlive(pg)
    const nowMs = Date.parse(params.nowIso)
    const due = [...leases.values()]
      .filter(lease => Date.parse(lease.expiresAt) <= nowMs)
      .sort((a, b) => {
        const dt = Date.parse(a.expiresAt) - Date.parse(b.expiresAt)
        return dt !== 0 ? dt : compareStrings(a.leaseKey, b.leaseKey)
      })[0]
    if (!due)
      return null

    due.sweepToken = params.sweepToken
    due.lastBackoffToken = null
    due.expiresAt = params.leaseExpiresAt
    due.revision = allocRevision()
    const allAliases = [...new Set(due.aliases.map(normalize).filter(Boolean))].sort(compareStrings)
    return {
      lease_key: due.leaseKey,
      user_id: due.userId,
      sweep_attempts: due.sweepAttempts ?? 0,
      all_aliases: allAliases,
      eligible_emails: computeEligibleEmails(users, allAliases),
    }
  })

  releaseSweptUserAhaEmailSyncLeaseRunMock.mockImplementation(async (pg, params) => {
    assertAlive(pg)
    const lease = leases.get(params.leaseKey)
    const allAliases = [...new Set([
      ...params.aliases,
      ...(lease?.aliases ?? []),
    ].map(normalize).filter(Boolean))].sort(compareStrings)
    const eligibleEmails = computeEligibleEmails(users, allAliases)
    const normExpAliases = [...new Set(params.expectedAliases.map(normalize).filter(Boolean))].sort(compareStrings)
    const normExpEligible = [...new Set(params.expectedEligibleEmails.map(normalize).filter(Boolean))].sort(compareStrings)
    const stateMatches = JSON.stringify(allAliases) === JSON.stringify(normExpAliases)
      && JSON.stringify(eligibleEmails) === JSON.stringify(normExpEligible)

    if (stateMatches) {
      if (lease && (lease.sweepToken ?? null) === params.sweepToken)
        leases.delete(params.leaseKey)
      return {
        released: true,
        active_lease_key: params.leaseKey,
        all_aliases: allAliases,
        eligible_emails: eligibleEmails,
      }
    }

    if (lease && (lease.sweepToken ?? null) === params.sweepToken) {
      lease.aliases = allAliases
      lease.expiresAt = params.leaseExpiresAt
      lease.revision = allocRevision()
      return {
        released: false,
        active_lease_key: lease.leaseKey,
        all_aliases: allAliases,
        eligible_emails: eligibleEmails,
      }
    }

    leases.set(params.repairLeaseKey, {
      leaseKey: params.repairLeaseKey,
      userId: params.userId,
      aliases: allAliases,
      expiresAt: params.leaseExpiresAt,
      sweepToken: params.sweepToken,
      sweepAttempts: params.sweepAttempts,
      revision: allocRevision(),
    })
    maybeDropAfterCommit(pg)
    return {
      released: false,
      active_lease_key: params.repairLeaseKey,
      all_aliases: allAliases,
      eligible_emails: eligibleEmails,
    }
  })

  backoffSweptUserAhaEmailSyncLeaseRunMock.mockImplementation(async (pg, params) => {
    assertAlive(pg)
    const ownedCandidate = [leases.get(params.leaseKey), leases.get(params.repairLeaseKey)]
      .find(lease => lease && (lease.sweepToken ?? null) === params.sweepToken)
    if (ownedCandidate) {
      ownedCandidate.sweepToken = null
      ownedCandidate.lastBackoffToken = params.repairLeaseKey
      ownedCandidate.sweepAttempts = Math.min((ownedCandidate.sweepAttempts ?? 0) + 1, 1000000)
      ownedCandidate.expiresAt = params.backoffUntil
      ownedCandidate.revision = allocRevision()
      maybeDropAfterCommit(pg)
      return {
        lease_key: ownedCandidate.leaseKey,
        sweep_attempts: ownedCandidate.sweepAttempts,
        expires_at: params.backoffUntil,
      }
    }
    const existingByBackoffToken = [...leases.values()].find(lease => lease.lastBackoffToken === params.repairLeaseKey)
    if (existingByBackoffToken) {
      maybeDropAfterCommit(pg)
      return {
        lease_key: existingByBackoffToken.leaseKey,
        sweep_attempts: existingByBackoffToken.sweepAttempts ?? 0,
        expires_at: existingByBackoffToken.expiresAt,
      }
    }
    const normalizedAliases = [...new Set(params.aliases.map(normalize).filter(Boolean))].sort(compareStrings)
    if (!params.preserveOnMissing || normalizedAliases.length === 0) {
      maybeDropAfterCommit(pg)
      return null
    }
    if (leases.has(params.repairLeaseKey) || [...leases.values()].some(l => l.lastBackoffToken === params.repairLeaseKey)) {
      maybeDropAfterCommit(pg)
      return null
    }
    const nextAttempts = Math.min(Math.max(Math.trunc(params.sweepAttempts), 0) + 1, 1000000)
    leases.set(params.repairLeaseKey, {
      leaseKey: params.repairLeaseKey,
      userId: params.userId,
      aliases: normalizedAliases,
      expiresAt: params.backoffUntil,
      sweepToken: null,
      lastBackoffToken: params.repairLeaseKey,
      sweepAttempts: nextAttempts,
      revision: allocRevision(),
    })
    maybeDropAfterCommit(pg)
    return {
      lease_key: params.repairLeaseKey,
      sweep_attempts: nextAttempts,
      expires_at: params.backoffUntil,
    }
  })

  return {
    users,
    leases,
    bentoTags,
    deadHandles,
    commitThenDropHandles,
    applyBentoBatch,
    tagsFor: (email: string) => [...(bentoTags.get(normalize(email)) ?? [])].sort(compareStrings),
    leasesFor: (id = USER_ID): Record<string, SimLease> => {
      const out: Record<string, SimLease> = {}
      for (const [key, lease] of leases.entries()) {
        if (lease.userId === id)
          out[key] = lease
      }
      return out
    },
  }
}

describe('hasAhaEmailEligibleIntent', () => {
  it.concurrent('accepts every valid non-unknown onboarding intent', () => {
    for (const intent of ['ota', 'builder', 'both', 'exploring', 'publish'])
      expect(hasAhaEmailEligibleIntent({ intent })).toBe(true)
  })

  it.concurrent('rejects missing, invalid, and unknown intents', () => {
    expect(hasAhaEmailEligibleIntent(null)).toBe(false)
    expect(hasAhaEmailEligibleIntent({})).toBe(false)
    expect(hasAhaEmailEligibleIntent({ intent: 'unknown' })).toBe(false)
    expect(hasAhaEmailEligibleIntent({ intent: 'other' })).toBe(false)
  })
})

describe('syncUserAhaEmailTags', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    bentoState.configured = true
    syncBentoSubscriberTagsMock.mockResolvedValue(true)
  })

  it('skips DB and Bento calls when Bento is not configured', async () => {
    bentoState.configured = false
    const result = await syncUserAhaEmailTags(ctx, USER_ID, 'user@example.com', { onboarding: { intent: 'ota' } })

    expect(result).toBeUndefined()
    expect(getPgClientMock).not.toHaveBeenCalled()
    expect(syncBentoSubscriberTagsMock).not.toHaveBeenCalled()
  })

  it('adds ab:new_emails on user create with known intent via claim/release CTEs and cleans up lease', async () => {
    const harness = createLeaseHarness([{ id: USER_ID, email: 'User@Example.com', onboarding: { intent: 'ota' } }])
    syncBentoSubscriberTagsMock.mockImplementation(async (_c, updates) => {
      harness.applyBentoBatch(updates)
      return true
    })

    const result = await syncUserAhaEmailTags(ctx, USER_ID, 'User@Example.com', { onboarding: { intent: 'ota' } })

    expect(result).toBe(true)
    expect(claimUserAhaEmailSyncLeaseRunMock).toHaveBeenCalledTimes(1)
    expect(releaseUserAhaEmailSyncLeaseRunMock).toHaveBeenCalledTimes(1)
    expect(closeClientMock).toHaveBeenCalledTimes(1)
    expect(harness.tagsFor('user@example.com')).toEqual([AHA_EMAIL_ACTIVE_TAG])
    expect(harness.users.get(USER_ID)?.onboarding.abtests_bento_sync).toBeUndefined()
  })

  it('early-returns on secondary webhooks caused by writing or removing abtests_bento_sync.leases', async () => {
    const withLease = {
      intent: 'ota',
      abtests_bento_sync: {
        leases: { l_abc: { emails: ['a@example.com'], expires_at: '2099-01-01T00:00:00.000Z' } },
      },
    }
    const withoutLease = { intent: 'ota' }

    expect(await syncUserAhaEmailTags(ctx, USER_ID, 'a@example.com', { onboarding: withLease }, { onboarding: withoutLease }, 'a@example.com')).toBeUndefined()
    expect(await syncUserAhaEmailTags(ctx, USER_ID, 'a@example.com', { onboarding: withoutLease }, { onboarding: withLease }, 'a@example.com')).toBeUndefined()

    const legacyPendingBefore = {
      intent: 'ota',
      abtests_bento_sync: { pending: true, cleanup_emails: ['old@example.com'] },
    }
    const legacyPendingAfter = {
      intent: 'ota',
      abtests_bento_sync: {
        pending: true,
        cleanup_emails: ['old@example.com'],
        leases: { l_leg: { emails: ['a@example.com', 'old@example.com'], expires_at: '2099-01-01T00:00:00.000Z' } },
      },
    }
    expect(await syncUserAhaEmailTags(ctx, USER_ID, 'a@example.com', { onboarding: legacyPendingAfter }, { onboarding: legacyPendingBefore }, 'a@example.com')).toBeUndefined()
    expect(await syncUserAhaEmailTags(ctx, USER_ID, 'a@example.com', { onboarding: legacyPendingBefore }, { onboarding: legacyPendingAfter }, 'a@example.com')).toBeUndefined()

    const nonABefore = {
      intent: 'ota',
      abtests: { new_emails: { branch: 'C' } },
    }
    const nonAAfter = {
      intent: 'ota',
      abtests: { new_emails: { branch: 'C' } },
      abtests_bento_sync: {
        leases: { l_c: { emails: ['a@example.com'], expires_at: '2099-01-01T00:00:00.000Z' } },
      },
    }
    expect(await syncUserAhaEmailTags(ctx, USER_ID, 'a@example.com', { onboarding: nonAAfter }, { onboarding: nonABefore }, 'a@example.com')).toBeUndefined()
    expect(await syncUserAhaEmailTags(ctx, USER_ID, 'a@example.com', { onboarding: nonABefore }, { onboarding: nonAAfter }, 'a@example.com')).toBeUndefined()

    const nullWithLease = {
      abtests_bento_sync: {
        leases: { l_null: { emails: ['a@example.com'], expires_at: '2099-01-01T00:00:00.000Z' } },
      },
    }
    expect(await syncUserAhaEmailTags(ctx, USER_ID, 'a@example.com', { onboarding: nullWithLease }, { onboarding: null as unknown as NonNullable<Json> }, 'a@example.com')).toBeUndefined()
    expect(await syncUserAhaEmailTags(ctx, USER_ID, 'a@example.com', { onboarding: null as unknown as NonNullable<Json> }, { onboarding: nullWithLease }, 'a@example.com')).toBeUndefined()

    const explicitNullBefore = { intent: 'ota', abtests_bento_sync: null }
    const explicitNullAfter = { intent: 'ota' }
    expect(await syncUserAhaEmailTags(ctx, USER_ID, 'a@example.com', { onboarding: explicitNullAfter }, { onboarding: explicitNullBefore }, 'a@example.com')).toBeUndefined()

    const retiredUnchanged = {
      intent: 'ota',
      abtests: { new_emails: { branch: 'C' } },
      abtests_bento_sync: { retired: true },
    }
    expect(await syncUserAhaEmailTags(ctx, USER_ID, 'a@example.com', { onboarding: retiredUnchanged }, { onboarding: retiredUnchanged }, 'a@example.com')).toBeUndefined()
    expect(getPgClientMock).not.toHaveBeenCalled()
    expect(syncBentoSubscriberTagsMock).not.toHaveBeenCalled()
  })

  it('does nothing on create with unknown intent, same-known intent transition, or unrelated unknown-intent update', async () => {
    expect(await syncUserAhaEmailTags(ctx, USER_ID, 'u@example.com', { onboarding: {} })).toBeUndefined()
    expect(await syncUserAhaEmailTags(ctx, USER_ID, 'u@example.com', { onboarding: { intent: 'builder' } }, { onboarding: { intent: 'ota' } }, 'u@example.com')).toBeUndefined()
    expect(await syncUserAhaEmailTags(ctx, USER_ID, 'new@example.com', { onboarding: {} }, { onboarding: {} }, 'old@example.com')).toBeUndefined()
    expect(getPgClientMock).not.toHaveBeenCalled()
    expect(syncBentoSubscriberTagsMock).not.toHaveBeenCalled()
  })

  it('preserves lease on Bento failure so PGMQ retry recovers and releases it', async () => {
    const harness = createLeaseHarness([{ id: USER_ID, email: 'user@example.com', onboarding: { intent: 'publish' } }])
    syncBentoSubscriberTagsMock
      .mockResolvedValueOnce(false)
      .mockImplementationOnce(async (_c, updates) => {
        harness.applyBentoBatch(updates)
        return true
      })

    expect(await syncUserAhaEmailTags(ctx, USER_ID, 'user@example.com', { onboarding: { intent: 'publish' } }, { onboarding: {} }, 'user@example.com')).toBe(false)
    expect(Object.keys(harness.leasesFor())).toHaveLength(1)

    expect(await syncUserAhaEmailTags(ctx, USER_ID, 'user@example.com', { onboarding: { intent: 'publish' } }, { onboarding: {} }, 'user@example.com')).toBe(true)
    expect(harness.tagsFor('user@example.com')).toEqual([AHA_EMAIL_ACTIVE_TAG])
    // Per-invocation lease keys: the failed attempt's lease expires naturally via bounded pruning
    // so an overlapping duplicate attempt can never delete it early.
    expect(Object.keys(harness.leasesFor())).toHaveLength(1)
    expect(harness.users.get(USER_ID)?.onboarding.abtests_bento_sync).toBeUndefined()
  })

  it('strips ab:new_emails on revocation immediately after enrollment without relying on cached reads', async () => {
    const harness = createLeaseHarness([{ id: USER_ID, email: 'u@example.com', onboarding: { intent: 'ota' } }])
    syncBentoSubscriberTagsMock.mockImplementation(async (_c, updates) => {
      harness.applyBentoBatch(updates)
      return true
    })

    expect(await syncUserAhaEmailTags(ctx, USER_ID, 'u@example.com', { onboarding: { intent: 'ota' } }, { onboarding: {} }, 'u@example.com')).toBe(true)
    expect(harness.tagsFor('u@example.com')).toEqual([AHA_EMAIL_ACTIVE_TAG])

    harness.users.get(USER_ID)!.onboarding = {}
    expect(await syncUserAhaEmailTags(ctx, USER_ID, 'u@example.com', { onboarding: {} }, { onboarding: { intent: 'ota' } }, 'u@example.com')).toBe(true)
    expect(harness.tagsFor('u@example.com')).toEqual([])
  })

  it('handles legacy pending cleanup_emails, saved-email drift (pending false), and non-A retirement', async () => {
    const harness = createLeaseHarness([{
      id: USER_ID,
      email: 'b@example.com',
      onboarding: {
        intent: 'ota',
        abtests: { new_emails: { branch: 'C' } },
        abtests_bento_sync: { pending: false, email: 'a@example.com', cleanup_emails: ['old@example.com'] },
      },
    }], { 'a@example.com': [AHA_EMAIL_ACTIVE_TAG], 'old@example.com': [AHA_EMAIL_ACTIVE_TAG] })
    syncBentoSubscriberTagsMock.mockImplementation(async (_c, updates) => {
      harness.applyBentoBatch(updates)
      return true
    })

    const onboarding = structuredClone(harness.users.get(USER_ID)!.onboarding) as NonNullable<Json>
    expect(await syncUserAhaEmailTags(ctx, USER_ID, 'b@example.com', { onboarding }, { onboarding }, 'b@example.com')).toBe(true)
    expect(harness.tagsFor('b@example.com')).toEqual([AHA_EMAIL_ACTIVE_TAG])
    expect(harness.tagsFor('a@example.com')).toEqual([])
    expect(harness.tagsFor('old@example.com')).toEqual([])
    expect(harness.users.get(USER_ID)?.onboarding.abtests_bento_sync).toEqual({ retired: true })

    vi.clearAllMocks()
    const retiredOnboarding = structuredClone(harness.users.get(USER_ID)!.onboarding) as NonNullable<Json>
    expect(await syncUserAhaEmailTags(ctx, USER_ID, 'b@example.com', { onboarding: retiredOnboarding }, { onboarding }, 'b@example.com')).toBeUndefined()
    expect(getPgClientMock).not.toHaveBeenCalled()
    expect(syncBentoSubscriberTagsMock).not.toHaveBeenCalled()
  })

  it('keeps another eligible user tagged on deleted-user path and repairs in-flight takeover', async () => {
    const harness = createLeaseHarness([
      { id: OTHER_USER_ID, email: 'old@example.com', onboarding: { intent: 'both' } },
    ], { 'new@example.com': [AHA_EMAIL_ACTIVE_TAG], 'old@example.com': [AHA_EMAIL_ACTIVE_TAG] })
    syncBentoSubscriberTagsMock.mockImplementation(async (_c, updates) => {
      harness.applyBentoBatch(updates)
      return true
    })

    expect(await syncUserAhaEmailTags(ctx, USER_ID, 'new@example.com', { onboarding: { intent: 'ota' } }, { onboarding: { intent: 'ota' } }, 'old@example.com')).toBe(true)
    expect(harness.tagsFor('old@example.com')).toEqual([AHA_EMAIL_ACTIVE_TAG])
    expect(harness.tagsFor('new@example.com')).toEqual([])
  })

  it.each(['release_throws', 'repair_rejected'] as const)(
    'preserves W1 lease when competing W2 finishes and retires on delayed enrollment (%s)',
    async (failureMode) => {
      const harness = createLeaseHarness(
        [{ id: USER_ID, email: 'b@example.com', onboarding: { intent: 'ota' } }],
        { 'b@example.com': [] },
      )
      const w1Record = { onboarding: { intent: 'ota' }, updated_at: '2026-12-23T10:00:00.000Z' }
      const w1OldRecord = { onboarding: {}, updated_at: '2026-12-23T09:59:00.000Z' }
      const w2Record = { onboarding: { intent: 'ota' }, updated_at: '2026-12-23T10:05:00.000Z' }
      const w2OldRecord = { onboarding: { intent: 'ota' }, updated_at: '2026-12-23T10:04:00.000Z' }

      let w1Started = false
      let w1Finished = false
      let w1RepairFailed = false
      const origRelease = releaseUserAhaEmailSyncLeaseRunMock.getMockImplementation()!

      syncBentoSubscriberTagsMock.mockImplementation(async (_c, updates) => {
        if (!w1Started) {
          w1Started = true
          // While W1 is in flight with lease L1 containing [a, b], user moves B -> C
          // and a COMPLETE competing sync W2 (L2) runs and releases L2.
          harness.users.get(USER_ID)!.email = 'c@example.com'
          const w2Result = await syncUserAhaEmailTags(ctx, USER_ID, 'c@example.com', w2Record, w2OldRecord, 'b@example.com')
          expect(w2Result).toBe(true)
          expect(harness.tagsFor('b@example.com')).toEqual([])
          expect(harness.tagsFor('c@example.com')).toEqual([AHA_EMAIL_ACTIVE_TAG])
          // W1's lease L1 MUST still survive W2's completion.
          expect(Object.keys(harness.leasesFor())).toHaveLength(1)

          // Now W1's delayed enrollment batch lands and re-enrolls obsolete B.
          harness.applyBentoBatch(updates)
          expect(harness.tagsFor('b@example.com')).toEqual([AHA_EMAIL_ACTIVE_TAG])
          w1Finished = true
          if (failureMode === 'release_throws') {
            releaseUserAhaEmailSyncLeaseRunMock.mockImplementationOnce(async () => {
              throw new Error('release DB failure')
            })
          }
          return true
        }
        if (failureMode === 'repair_rejected' && w1Finished && !w1RepairFailed) {
          w1RepairFailed = true
          return false
        }
        harness.applyBentoBatch(updates)
        return true
      })

      if (failureMode === 'release_throws') {
        await expect(syncUserAhaEmailTags(ctx, USER_ID, 'a@example.com', w1Record, w1OldRecord, 'a@example.com')).rejects.toThrow('release DB failure')
      }
      else {
        expect(await syncUserAhaEmailTags(ctx, USER_ID, 'a@example.com', w1Record, w1OldRecord, 'a@example.com')).toBe(false)
      }

      releaseUserAhaEmailSyncLeaseRunMock.mockImplementation(origRelease)
      expect(Object.keys(harness.leasesFor())).toHaveLength(1)

      // Replay original A-only W1 webhook: recovers B from L1, strips B, keeps C active, removes L1.
      expect(await syncUserAhaEmailTags(ctx, USER_ID, 'a@example.com', w1Record, w1OldRecord, 'a@example.com')).toBe(true)
      expect(harness.tagsFor('a@example.com')).toEqual([])
      expect(harness.tagsFor('b@example.com')).toEqual([])
      expect(harness.tagsFor('c@example.com')).toEqual([AHA_EMAIL_ACTIVE_TAG])
      expect(harness.users.get(USER_ID)?.onboarding.abtests_bento_sync).toBeUndefined()
    },
  )

  it.each(['release_throws', 'repair_rejected'] as const)(
    'preserves W1 lease when competing W2 finishes and retires on delayed revocation (%s)',
    async (failureMode) => {
      const harness = createLeaseHarness(
        [{ id: USER_ID, email: 'b@example.com', onboarding: { intent: 'unknown' } }],
        { 'b@example.com': [AHA_EMAIL_ACTIVE_TAG] },
      )
      const w1Record = { onboarding: { intent: 'unknown' }, updated_at: '2026-12-23T11:00:00.000Z' }
      const w1OldRecord = { onboarding: { intent: 'ota' }, updated_at: '2026-12-23T10:59:00.000Z' }
      const w2Record = { onboarding: { intent: 'ota' }, updated_at: '2026-12-23T11:05:00.000Z' }
      const w2OldRecord = { onboarding: {}, updated_at: '2026-12-23T11:04:00.000Z' }

      let w1Started = false
      let w1Finished = false
      let w1RepairFailed = false
      const origRelease = releaseUserAhaEmailSyncLeaseRunMock.getMockImplementation()!

      syncBentoSubscriberTagsMock.mockImplementation(async (_c, updates) => {
        if (!w1Started) {
          w1Started = true
          // While W1 deletes B, user 1 moves B -> C and eligible user 2 claims B and completes its own sync.
          harness.users.get(USER_ID)!.email = 'c@example.com'
          harness.users.set(OTHER_USER_ID, { id: OTHER_USER_ID, email: 'b@example.com', onboarding: { intent: 'ota' } })
          const w2Result = await syncUserAhaEmailTags(ctx, OTHER_USER_ID, 'b@example.com', w2Record, w2OldRecord, 'b@example.com')
          expect(w2Result).toBe(true)
          expect(harness.tagsFor('b@example.com')).toEqual([AHA_EMAIL_ACTIVE_TAG])
          expect(Object.keys(harness.leasesFor())).toHaveLength(1)

          // Now W1's delayed deletion wipes B's tag.
          harness.applyBentoBatch(updates)
          expect(harness.tagsFor('b@example.com')).toEqual([])
          w1Finished = true
          if (failureMode === 'release_throws') {
            releaseUserAhaEmailSyncLeaseRunMock.mockImplementationOnce(async () => {
              throw new Error('release DB failure')
            })
          }
          return true
        }
        if (failureMode === 'repair_rejected' && w1Finished && !w1RepairFailed) {
          w1RepairFailed = true
          return false
        }
        harness.applyBentoBatch(updates)
        return true
      })

      if (failureMode === 'release_throws') {
        await expect(syncUserAhaEmailTags(ctx, USER_ID, 'a@example.com', w1Record, w1OldRecord, 'a@example.com')).rejects.toThrow('release DB failure')
      }
      else {
        expect(await syncUserAhaEmailTags(ctx, USER_ID, 'a@example.com', w1Record, w1OldRecord, 'a@example.com')).toBe(false)
      }

      releaseUserAhaEmailSyncLeaseRunMock.mockImplementation(origRelease)
      expect(Object.keys(harness.leasesFor())).toHaveLength(1)

      // Replay original A-only W1 webhook: recovers B from L1, restores B's active tag, strips A/C, removes L1.
      expect(await syncUserAhaEmailTags(ctx, USER_ID, 'a@example.com', w1Record, w1OldRecord, 'a@example.com')).toBe(true)
      expect(harness.tagsFor('b@example.com')).toEqual([AHA_EMAIL_ACTIVE_TAG])
      expect(harness.tagsFor('a@example.com')).toEqual([])
      expect(harness.tagsFor('c@example.com')).toEqual([])
      expect(harness.users.get(USER_ID)?.onboarding.abtests_bento_sync).toBeUndefined()
    },
  )

  it('keeps overlapping identical-payload duplicate deliveries isolated so replay still strips obsolete alias', async () => {
    const harness = createLeaseHarness(
      [{ id: USER_ID, email: 'b@example.com', onboarding: { intent: 'ota' } }],
      { 'b@example.com': [] },
    )
    const eventRecord = { onboarding: { intent: 'ota' }, updated_at: '2026-12-23T10:00:00.000Z' }
    const eventOldRecord = { onboarding: {}, updated_at: '2026-12-23T09:59:00.000Z' }
    const moveRecord = { onboarding: { intent: 'ota' }, updated_at: '2026-12-23T10:05:00.000Z' }
    const moveOldRecord = { onboarding: { intent: 'ota' }, updated_at: '2026-12-23T10:04:00.000Z' }

    const origRelease = releaseUserAhaEmailSyncLeaseRunMock.getMockImplementation()!
    let firstPaused = false

    syncBentoSubscriberTagsMock.mockImplementation(async (_c, updates) => {
      if (!firstPaused) {
        firstPaused = true
        // While attempt 1 (A-only event discovering B) is paused, user moves B -> C and completes,
        // and an overlapping DUPLICATE of the exact same A-only event completes and releases its own lease.
        harness.users.get(USER_ID)!.email = 'c@example.com'
        expect(await syncUserAhaEmailTags(ctx, USER_ID, 'c@example.com', moveRecord, moveOldRecord, 'b@example.com')).toBe(true)
        expect(await syncUserAhaEmailTags(ctx, USER_ID, 'a@example.com', eventRecord, eventOldRecord, 'a@example.com')).toBe(true)
        expect(harness.tagsFor('b@example.com')).toEqual([])
        expect(harness.tagsFor('c@example.com')).toEqual([AHA_EMAIL_ACTIVE_TAG])
        // Attempt 1's own lease MUST still survive the overlapping duplicate's release.
        expect(Object.keys(harness.leasesFor())).toHaveLength(1)

        // Now attempt 1's delayed enrollment lands and re-enrolls obsolete B, then release fails.
        harness.applyBentoBatch(updates)
        expect(harness.tagsFor('b@example.com')).toEqual([AHA_EMAIL_ACTIVE_TAG])
        releaseUserAhaEmailSyncLeaseRunMock.mockImplementationOnce(async () => {
          throw new Error('release DB failure')
        })
        return true
      }
      harness.applyBentoBatch(updates)
      return true
    })

    await expect(syncUserAhaEmailTags(ctx, USER_ID, 'a@example.com', eventRecord, eventOldRecord, 'a@example.com')).rejects.toThrow('release DB failure')
    releaseUserAhaEmailSyncLeaseRunMock.mockImplementation(origRelease)

    // Replay exact same A-only event: recovers B from attempt 1's surviving lease and strips B.
    expect(await syncUserAhaEmailTags(ctx, USER_ID, 'a@example.com', eventRecord, eventOldRecord, 'a@example.com')).toBe(true)
    expect(harness.tagsFor('a@example.com')).toEqual([])
    expect(harness.tagsFor('b@example.com')).toEqual([])
    expect(harness.tagsFor('c@example.com')).toEqual([AHA_EMAIL_ACTIVE_TAG])
  })

  it('recovers cross-lease alias on retry after sibling lease retires and owner revokes intent', async () => {
    const harness = createLeaseHarness(
      [
        { id: USER_ID, email: 'a@example.com', onboarding: { intent: 'ota' } },
        { id: OTHER_USER_ID, email: 'x@example.com', onboarding: { intent: 'ota' } },
      ],
      { 'x@example.com': [AHA_EMAIL_ACTIVE_TAG] },
    )
    harness.leases.set('l_sib', {
      leaseKey: 'l_sib',
      userId: USER_ID,
      aliases: ['x@example.com'],
      expiresAt: '2099-01-01T00:00:00.000Z',
    })
    const w1Record = { onboarding: { intent: 'ota' }, updated_at: '2026-12-23T12:00:00.000Z' }
    const w1OldRecord = { onboarding: {}, updated_at: '2026-12-23T11:59:00.000Z' }
    const origRelease = releaseUserAhaEmailSyncLeaseRunMock.getMockImplementation()!
    let w1FirstCall = true

    syncBentoSubscriberTagsMock.mockImplementation(async (_c, updates) => {
      if (w1FirstCall) {
        w1FirstCall = false
        // Sibling lease retires and OTHER_USER_ID revokes intent before W1's delayed enrollment lands.
        harness.users.get(OTHER_USER_ID)!.onboarding = {}
        harness.leases.delete('l_sib')
        harness.applyBentoBatch(updates)
        expect(harness.tagsFor('x@example.com')).toEqual([AHA_EMAIL_ACTIVE_TAG])
        releaseUserAhaEmailSyncLeaseRunMock.mockImplementationOnce(async () => {
          throw new Error('release DB failure')
        })
        return true
      }
      harness.applyBentoBatch(updates)
      return true
    })

    await expect(syncUserAhaEmailTags(ctx, USER_ID, 'a@example.com', w1Record, w1OldRecord, 'a@example.com')).rejects.toThrow('release DB failure')
    releaseUserAhaEmailSyncLeaseRunMock.mockImplementation(origRelease)

    // Replay W1 with no x@example.com in payload or sibling leases: W1 recovers x@example.com from the failed attempt's lease and strips it.
    expect(await syncUserAhaEmailTags(ctx, USER_ID, 'a@example.com', w1Record, w1OldRecord, 'a@example.com')).toBe(true)
    expect(harness.tagsFor('x@example.com')).toEqual([])
    expect(harness.tagsFor('a@example.com')).toEqual([AHA_EMAIL_ACTIVE_TAG])
    // Only the failed attempt's lease remains (to expire naturally); the replay released its own lease.
    expect(Object.keys(harness.leasesFor())).toHaveLength(1)
  })

  it('recovers discovered alias on replay even when the source user is deleted mid-flight', async () => {
    const harness = createLeaseHarness(
      [
        { id: USER_ID, email: 'a@example.com', onboarding: { intent: 'ota' } },
        { id: OTHER_USER_ID, email: 'x@example.com', onboarding: { intent: 'ota' } },
      ],
      { 'x@example.com': [AHA_EMAIL_ACTIVE_TAG] },
    )
    harness.leases.set('l_sib', {
      leaseKey: 'l_sib',
      userId: USER_ID,
      aliases: ['x@example.com'],
      expiresAt: '2099-01-01T00:00:00.000Z',
    })
    const w1Record = { onboarding: { intent: 'ota' }, updated_at: '2026-12-23T12:30:00.000Z' }
    const w1OldRecord = { onboarding: {}, updated_at: '2026-12-23T12:29:00.000Z' }
    const origRelease = releaseUserAhaEmailSyncLeaseRunMock.getMockImplementation()!
    let w1FirstCall = true

    syncBentoSubscriberTagsMock.mockImplementation(async (_c, updates) => {
      if (w1FirstCall) {
        w1FirstCall = false
        // Source user deleted, sibling lease gone, and X's owner revoked intent before delayed batch lands.
        harness.users.delete(USER_ID)
        harness.leases.delete('l_sib')
        harness.users.get(OTHER_USER_ID)!.onboarding = {}
        harness.applyBentoBatch(updates)
        expect(harness.tagsFor('x@example.com')).toEqual([AHA_EMAIL_ACTIVE_TAG])
        releaseUserAhaEmailSyncLeaseRunMock.mockImplementationOnce(async () => {
          throw new Error('release DB failure')
        })
        return true
      }
      harness.applyBentoBatch(updates)
      return true
    })

    await expect(syncUserAhaEmailTags(ctx, USER_ID, 'a@example.com', w1Record, w1OldRecord, 'a@example.com')).rejects.toThrow('release DB failure')
    releaseUserAhaEmailSyncLeaseRunMock.mockImplementation(origRelease)

    // Replay A-only webhook: survives source-user deletion via dedicated lease table, strips X, releases its own lease.
    expect(await syncUserAhaEmailTags(ctx, USER_ID, 'a@example.com', w1Record, w1OldRecord, 'a@example.com')).toBe(true)
    expect(harness.tagsFor('x@example.com')).toEqual([])
    expect(harness.tagsFor('a@example.com')).toEqual([])
    // Only the failed attempt's lease remains until expiry; the replay released its own lease.
    expect(Object.keys(harness.leasesFor())).toHaveLength(1)
  })

  it('reconciles unresolved alias on retry after the one-hour lease expiry before deleting it', async () => {
    const harness = createLeaseHarness(
      [{ id: USER_ID, email: 'b@example.com', onboarding: { intent: 'ota' } }],
      { 'b@example.com': [] },
    )
    const w1Record = { onboarding: { intent: 'ota' }, updated_at: '2026-12-23T10:00:00.000Z' }
    const w1OldRecord = { onboarding: {}, updated_at: '2026-12-23T09:59:00.000Z' }
    const moveRecord = { onboarding: { intent: 'ota' }, updated_at: '2026-12-23T10:05:00.000Z' }
    const moveOldRecord = { onboarding: { intent: 'ota' }, updated_at: '2026-12-23T10:04:00.000Z' }

    const origRelease = releaseUserAhaEmailSyncLeaseRunMock.getMockImplementation()!
    let firstPaused = false

    syncBentoSubscriberTagsMock.mockImplementation(async (_c, updates) => {
      if (!firstPaused) {
        firstPaused = true
        harness.users.get(USER_ID)!.email = 'c@example.com'
        expect(await syncUserAhaEmailTags(ctx, USER_ID, 'c@example.com', moveRecord, moveOldRecord, 'b@example.com')).toBe(true)
        harness.applyBentoBatch(updates)
        expect(harness.tagsFor('b@example.com')).toEqual([AHA_EMAIL_ACTIVE_TAG])
        releaseUserAhaEmailSyncLeaseRunMock.mockImplementationOnce(async () => {
          throw new Error('release DB failure')
        })
        return true
      }
      harness.applyBentoBatch(updates)
      return true
    })

    await expect(syncUserAhaEmailTags(ctx, USER_ID, 'a@example.com', w1Record, w1OldRecord, 'a@example.com')).rejects.toThrow('release DB failure')
    releaseUserAhaEmailSyncLeaseRunMock.mockImplementation(origRelease)

    // Force the failed attempt's lease past the 1-hour expiry window (but within the 7-day abandonment GC window).
    for (const lease of harness.leases.values())
      lease.expiresAt = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString()

    // Retry with a brand-new lease key still discovers B from the expired lease, strips B, and deletes both leases.
    expect(await syncUserAhaEmailTags(ctx, USER_ID, 'a@example.com', w1Record, w1OldRecord, 'a@example.com')).toBe(true)
    expect(harness.tagsFor('a@example.com')).toEqual([])
    expect(harness.tagsFor('b@example.com')).toEqual([])
    expect(harness.tagsFor('c@example.com')).toEqual([AHA_EMAIL_ACTIVE_TAG])
    expect(Object.keys(harness.leasesFor())).toHaveLength(0)
  })

  it.each(['intervening_succeeds', 'intervening_fails'] as const)(
    'reconciles expired aliases past 7 days before deleting them even during another user sync (%s)',
    async (mode) => {
      const harness = createLeaseHarness(
        [
          { id: USER_ID, email: 'b@example.com', onboarding: { intent: 'ota' } },
          { id: OTHER_USER_ID, email: 'other@example.com', onboarding: { intent: 'ota' } },
        ],
        { 'b@example.com': [] },
      )
      const w1Record = { onboarding: { intent: 'ota' }, updated_at: '2026-12-10T10:00:00.000Z' }
      const w1OldRecord = { onboarding: {}, updated_at: '2026-12-10T09:59:00.000Z' }
      const moveRecord = { onboarding: { intent: 'ota' }, updated_at: '2026-12-10T10:05:00.000Z' }
      const moveOldRecord = { onboarding: { intent: 'ota' }, updated_at: '2026-12-10T10:04:00.000Z' }

      const origRelease = releaseUserAhaEmailSyncLeaseRunMock.getMockImplementation()!
      let firstPaused = false

      syncBentoSubscriberTagsMock.mockImplementation(async (_c, updates) => {
        if (!firstPaused) {
          firstPaused = true
          harness.users.get(USER_ID)!.email = 'c@example.com'
          expect(await syncUserAhaEmailTags(ctx, USER_ID, 'c@example.com', moveRecord, moveOldRecord, 'b@example.com')).toBe(true)
          harness.applyBentoBatch(updates)
          expect(harness.tagsFor('b@example.com')).toEqual([AHA_EMAIL_ACTIVE_TAG])
          releaseUserAhaEmailSyncLeaseRunMock.mockImplementationOnce(async () => {
            throw new Error('release DB failure')
          })
          return true
        }
        harness.applyBentoBatch(updates)
        return true
      })

      await expect(syncUserAhaEmailTags(ctx, USER_ID, 'a@example.com', w1Record, w1OldRecord, 'a@example.com')).rejects.toThrow('release DB failure')
      releaseUserAhaEmailSyncLeaseRunMock.mockImplementation(origRelease)

      // Advance past the 7-day window and also keep a renewed/active lease for another user.
      for (const lease of harness.leases.values())
        lease.expiresAt = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000).toISOString()
      harness.leases.set('l_renewed', {
        leaseKey: 'l_renewed',
        userId: OTHER_USER_ID,
        aliases: ['live@example.com'],
        expiresAt: '2099-01-01T00:00:00.000Z',
      })

      if (mode === 'intervening_fails') {
        syncBentoSubscriberTagsMock.mockImplementation(async (_c, updates) => {
          if (updates.some(u => u.email === 'b@example.com'))
            return false
          harness.applyBentoBatch(updates)
          return true
        })
        // Isolated sweeper failure MUST NOT fail OTHER_USER_ID's foreground sync or delete USER_ID's expired lease.
        expect(await syncUserAhaEmailTags(ctx, OTHER_USER_ID, 'other@example.com', { onboarding: { intent: 'ota' } }, { onboarding: {} }, 'other@example.com')).toBe(true)
        expect(harness.tagsFor('other@example.com')).toEqual([AHA_EMAIL_ACTIVE_TAG])
        expect(harness.tagsFor('b@example.com')).toEqual([AHA_EMAIL_ACTIVE_TAG])
        const preservedLeases = Object.values(harness.leasesFor(USER_ID))
        expect(preservedLeases).toHaveLength(1)
        expect(preservedLeases[0]?.sweepToken).toBeNull()
        expect(preservedLeases[0]?.sweepAttempts).toBe(1)
        expect(harness.leases.has('l_renewed')).toBe(true)

        // Late retry for USER_ID still recovers B from the backed-off lease and strips B.
        // The lease remains until its backoff expires, then is swept and deleted cleanly.
        syncBentoSubscriberTagsMock.mockImplementation(async (_c, updates) => {
          harness.applyBentoBatch(updates)
          return true
        })
        expect(await syncUserAhaEmailTags(ctx, USER_ID, 'a@example.com', w1Record, w1OldRecord, 'a@example.com')).toBe(true)
        expect(harness.tagsFor('b@example.com')).toEqual([])
        expect(harness.tagsFor('c@example.com')).toEqual([AHA_EMAIL_ACTIVE_TAG])
        const remainingOwn = Object.values(harness.leasesFor(USER_ID))
        expect(remainingOwn).toHaveLength(1)
        expect(Date.parse(remainingOwn[0]!.expiresAt)).toBeGreaterThan(Date.now())
        remainingOwn[0]!.expiresAt = new Date(Date.now() - 1000).toISOString()
        expect(await syncUserAhaEmailTags(ctx, OTHER_USER_ID, 'other@example.com', { onboarding: { intent: 'ota' } }, { onboarding: {} }, 'other@example.com')).toBe(true)
        expect(Object.keys(harness.leasesFor(USER_ID))).toHaveLength(0)
        expect(harness.leases.has('l_renewed')).toBe(true)
        return
      }

      // Intervening sync for OTHER_USER_ID succeeds: sweeper reconciles B (stripping its tag) BEFORE deleting USER_ID's expired lease.
      expect(await syncUserAhaEmailTags(ctx, OTHER_USER_ID, 'other@example.com', { onboarding: { intent: 'ota' } }, { onboarding: {} }, 'other@example.com')).toBe(true)
      expect(harness.tagsFor('b@example.com')).toEqual([])
      expect(harness.tagsFor('other@example.com')).toEqual([AHA_EMAIL_ACTIVE_TAG])
      expect(Object.keys(harness.leasesFor(USER_ID))).toHaveLength(0)
      expect(harness.leases.has('l_renewed')).toBe(true)

      // Late retry for USER_ID completes cleanly with B already stripped and C active.
      expect(await syncUserAhaEmailTags(ctx, USER_ID, 'a@example.com', w1Record, w1OldRecord, 'a@example.com')).toBe(true)
      expect(harness.tagsFor('a@example.com')).toEqual([])
      expect(harness.tagsFor('b@example.com')).toEqual([])
      expect(harness.tagsFor('c@example.com')).toEqual([AHA_EMAIL_ACTIVE_TAG])
      expect(Object.keys(harness.leasesFor(USER_ID))).toHaveLength(0)
      expect(harness.leases.has('l_renewed')).toBe(true)
    },
  )

  it.each(['in_loop_repair', 'release_failure_backoff', 'stall_deleted_repair_lease'] as const)(
    'keeps revoked alias stripped when a concurrent sweep applies a stale add (%s)',
    async (mode) => {
      const ownerId = '33333333-3333-4333-8333-333333333333'
      const harness = createLeaseHarness(
        [
          { id: ownerId, email: 'b@example.com', onboarding: { intent: 'ota' } },
          { id: OTHER_USER_ID, email: 'other@example.com', onboarding: { intent: 'ota' } },
        ],
        { 'b@example.com': [AHA_EMAIL_ACTIVE_TAG] },
      )
      harness.leases.set('l_owner_exp', {
        leaseKey: 'l_owner_exp',
        userId: ownerId,
        aliases: ['b@example.com'],
        expiresAt: new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString(),
        sweepToken: null,
        sweepAttempts: 0,
      })

      const origReleaseSwept = releaseSweptUserAhaEmailSyncLeaseRunMock.getMockImplementation()!
      let pausedSweeper = false
      let failedOnce = false

      syncBentoSubscriberTagsMock.mockImplementation(async (_c, updates) => {
        const sweepingB = updates.some(u => u.email === 'b@example.com' && u.segments.includes(AHA_EMAIL_ACTIVE_TAG))
        if (sweepingB && !pausedSweeper) {
          pausedSweeper = true
          // A second concurrent worker must NOT pick up the already-reserved expired row.
          const secondClaim = await claimExpiredUserAhaEmailSyncLeaseRunMock(
            { id: 'pg' },
            {
              sweepToken: 'tok-second',
              leaseExpiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
              nowIso: new Date().toISOString(),
            },
          )
          expect(secondClaim).toBeNull()

          // Owner revokes intent and finishes its foreground sync, stripping b@example.com.
          harness.users.get(ownerId)!.onboarding = { intent: 'unknown' }
          expect(await syncUserAhaEmailTags(
            ctx,
            ownerId,
            'b@example.com',
            { onboarding: { intent: 'unknown' } },
            { onboarding: { intent: 'ota' } },
            'b@example.com',
          )).toBe(true)
          expect(harness.tagsFor('b@example.com')).toEqual([])

          if (mode === 'stall_deleted_repair_lease') {
            // Simulate a >1h stall where another worker deleted l_owner_exp before the delayed batch lands.
            harness.leases.delete('l_owner_exp')
          }
          else {
            // Normal case: reserved row is untouched by owner's foreground sync.
            expect(harness.leases.has('l_owner_exp')).toBe(true)
          }

          // Resume stalled sweeper: stale add restores b@example.com temporarily.
          harness.applyBentoBatch(updates)
          expect(harness.tagsFor('b@example.com')).toEqual([AHA_EMAIL_ACTIVE_TAG])

          if (mode === 'release_failure_backoff' && !failedOnce) {
            failedOnce = true
            releaseSweptUserAhaEmailSyncLeaseRunMock.mockImplementationOnce(async () => {
              throw new Error('transient swept release failure')
            })
          }
          return true
        }
        harness.applyBentoBatch(updates)
        return true
      })

      expect(await syncUserAhaEmailTags(
        ctx,
        OTHER_USER_ID,
        'other@example.com',
        { onboarding: { intent: 'ota' } },
        { onboarding: {} },
        'other@example.com',
      )).toBe(true)
      releaseSweptUserAhaEmailSyncLeaseRunMock.mockImplementation(origReleaseSwept)

      if (mode === 'release_failure_backoff') {
        expect(harness.leases.has('l_owner_exp')).toBe(true)
        const row = harness.leases.get('l_owner_exp')!
        expect(row.sweepToken).toBeNull()
        expect(row.sweepAttempts).toBe(1)
        // Advance past backoff window and run another sync to replay and strip b@example.com.
        row.expiresAt = new Date(Date.now() - 1000).toISOString()
        expect(await syncUserAhaEmailTags(
          ctx,
          OTHER_USER_ID,
          'other@example.com',
          { onboarding: { intent: 'ota' } },
          { onboarding: {} },
          'other@example.com',
        )).toBe(true)
      }

      expect(harness.tagsFor('b@example.com')).toEqual([])
      expect(harness.leases.size).toBe(0)
    },
  )

  it('retains own expired alias across overlapping same-user syncs when owner revokes intent', async () => {
    const harness = createLeaseHarness(
      [{ id: USER_ID, email: 'b@example.com', onboarding: { intent: 'ota' } }],
      { 'b@example.com': [AHA_EMAIL_ACTIVE_TAG] },
    )
    harness.leases.set('l_own_exp', {
      leaseKey: 'l_own_exp',
      userId: USER_ID,
      aliases: ['b@example.com'],
      expiresAt: new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString(),
      sweepToken: null,
      sweepAttempts: 0,
    })

    const wRecord = { onboarding: { intent: 'ota' }, updated_at: '2026-12-23T10:00:00.000Z' }
    const wOldRecord = { onboarding: {}, updated_at: '2026-12-23T09:59:00.000Z' }
    let pausedSecond = false

    syncBentoSubscriberTagsMock.mockImplementation(async (_c, updates) => {
      if (!pausedSecond) {
        pausedSecond = true
        // First overlapping same-user sync claims the same expired lease and deletes it after finishing.
        harness.users.get(USER_ID)!.email = 'c@example.com'
        expect(await syncUserAhaEmailTags(
          ctx,
          USER_ID,
          'c@example.com',
          { onboarding: { intent: 'ota' } },
          { onboarding: { intent: 'ota' } },
          'b@example.com',
        )).toBe(true)
        expect(harness.leases.has('l_own_exp')).toBe(false)

        // Owner becomes ineligible and strips b@example.com.
        harness.users.get(USER_ID)!.onboarding = { intent: 'unknown' }
        expect(await syncUserAhaEmailTags(
          ctx,
          USER_ID,
          'c@example.com',
          { onboarding: { intent: 'unknown' } },
          { onboarding: { intent: 'ota' } },
          'c@example.com',
        )).toBe(true)
        expect(harness.tagsFor('b@example.com')).toEqual([])

        // Delayed second sync applies stale add for b@example.com; it MUST retain b@example.com
        // in its own lease & discoveredAliases and strip it before returning true.
        harness.applyBentoBatch(updates)
        expect(harness.tagsFor('b@example.com')).toEqual([AHA_EMAIL_ACTIVE_TAG])
        return true
      }
      harness.applyBentoBatch(updates)
      return true
    })

    expect(await syncUserAhaEmailTags(ctx, USER_ID, 'a@example.com', wRecord, wOldRecord, 'a@example.com')).toBe(true)
    expect(harness.tagsFor('b@example.com')).toEqual([])
    expect(harness.tagsFor('c@example.com')).toEqual([])
    expect(harness.leases.size).toBe(0)
  })

  it('isolates a persistently rejected expired alias with backoff while 20 unrelated syncs and a healthy expired lease succeed', async () => {
    const harness = createLeaseHarness(
      [{ id: OTHER_USER_ID, email: 'healthy-expired@example.com', onboarding: { intent: 'unknown' } }],
      {
        'poison@example.com': [AHA_EMAIL_ACTIVE_TAG],
        'healthy-expired@example.com': [AHA_EMAIL_ACTIVE_TAG],
      },
    )
    const poisonOwner = '44444444-4444-4444-8444-444444444444'
    harness.leases.set('l_poison', {
      leaseKey: 'l_poison',
      userId: poisonOwner,
      aliases: ['poison@example.com'],
      expiresAt: new Date(Date.now() - 10 * 24 * 60 * 60 * 1000).toISOString(),
      sweepToken: null,
      sweepAttempts: 0,
    })
    harness.leases.set('l_healthy_exp', {
      leaseKey: 'l_healthy_exp',
      userId: OTHER_USER_ID,
      aliases: ['healthy-expired@example.com'],
      expiresAt: new Date(Date.now() - 5 * 24 * 60 * 60 * 1000).toISOString(),
      sweepToken: null,
      sweepAttempts: 0,
    })

    let rejectPoison = true
    syncBentoSubscriberTagsMock.mockImplementation(async (_c, updates) => {
      if (rejectPoison && updates.some(u => u.email === 'poison@example.com'))
        return false
      harness.applyBentoBatch(updates)
      return true
    })

    let succeeded = 0
    for (let i = 0; i < 20; i++) {
      const uid = `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`
      const email = `unrelated-${i}@example.com`
      harness.users.set(uid, { id: uid, email, onboarding: { intent: 'ota' } })
      const res = await syncUserAhaEmailTags(ctx, uid, email, { onboarding: { intent: 'ota' } }, { onboarding: {} }, email)
      if (res === true)
        succeeded++
      expect(harness.tagsFor(email)).toEqual([AHA_EMAIL_ACTIVE_TAG])
    }

    expect(succeeded).toBe(20)
    expect(harness.tagsFor('healthy-expired@example.com')).toEqual([])
    expect(harness.leases.has('l_healthy_exp')).toBe(false)
    expect(harness.leases.size).toBe(1)
    const poisonRow = harness.leases.get('l_poison')!
    expect(poisonRow.sweepToken).toBeNull()
    expect(poisonRow.sweepAttempts).toBe(1)
    expect(Date.parse(poisonRow.expiresAt)).toBeGreaterThan(Date.now())

    // Once Bento recovers and backoff expires, the next sync reconciles and deletes l_poison.
    rejectPoison = false
    poisonRow.expiresAt = new Date(Date.now() - 1000).toISOString()
    expect(await syncUserAhaEmailTags(
      ctx,
      '00000000-0000-4000-8000-000000000021',
      'unrelated-20@example.com',
      { onboarding: { intent: 'ota' } },
      { onboarding: {} },
      'unrelated-20@example.com',
    )).toBe(true)
    expect(harness.tagsFor('poison@example.com')).toEqual([])
    expect(harness.leases.size).toBe(0)
  })

  it.each([
    'deleted_then_release_throws',
    'taken_over_then_release_throws',
    'deleted_then_bento_returns_false',
    'taken_over_then_bento_returns_false',
  ] as const)(
    'creates a backed-off repair lease when a stalled sweep fails after losing ownership (%s)',
    async (mode) => {
      const ownerId = '33333333-3333-4333-8333-333333333333'
      const harness = createLeaseHarness(
        [
          { id: ownerId, email: 'b@example.com', onboarding: { intent: 'ota' } },
          { id: OTHER_USER_ID, email: 'other@example.com', onboarding: { intent: 'ota' } },
        ],
        { 'b@example.com': [AHA_EMAIL_ACTIVE_TAG] },
      )
      harness.leases.set('l_owner_exp', {
        leaseKey: 'l_owner_exp',
        userId: ownerId,
        aliases: ['b@example.com'],
        expiresAt: new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString(),
        sweepToken: null,
        sweepAttempts: 0,
      })

      const origReleaseSwept = releaseSweptUserAhaEmailSyncLeaseRunMock.getMockImplementation()!
      let paused = false

      syncBentoSubscriberTagsMock.mockImplementation(async (_c, updates) => {
        const sweepingB = updates.some(u => u.email === 'b@example.com' && u.segments.includes(AHA_EMAIL_ACTIVE_TAG))
        if (sweepingB && !paused) {
          paused = true
          // Owner revokes intent and removes tag.
          harness.users.get(ownerId)!.onboarding = { intent: 'unknown' }
          expect(await syncUserAhaEmailTags(
            ctx,
            ownerId,
            'b@example.com',
            { onboarding: { intent: 'unknown' } },
            { onboarding: { intent: 'ota' } },
            'b@example.com',
          )).toBe(true)
          expect(harness.tagsFor('b@example.com')).toEqual([])

          if (mode.startsWith('deleted_')) {
            harness.leases.delete('l_owner_exp')
          }
          else {
            const existing = harness.leases.get('l_owner_exp')!
            existing.sweepToken = 'tok-new-owner'
            existing.expiresAt = new Date(Date.now() + 60 * 60 * 1000).toISOString()
          }

          // Delayed stale add lands in Bento.
          harness.applyBentoBatch(updates)
          expect(harness.tagsFor('b@example.com')).toEqual([AHA_EMAIL_ACTIVE_TAG])

          if (mode.endsWith('bento_returns_false'))
            return false

          releaseSweptUserAhaEmailSyncLeaseRunMock.mockImplementationOnce(async () => {
            throw new Error('stalled swept release failed')
          })
          return true
        }
        harness.applyBentoBatch(updates)
        return true
      })

      expect(await syncUserAhaEmailTags(
        ctx,
        OTHER_USER_ID,
        'other@example.com',
        { onboarding: { intent: 'ota' } },
        { onboarding: {} },
        'other@example.com',
      )).toBe(true)
      releaseSweptUserAhaEmailSyncLeaseRunMock.mockImplementation(origReleaseSwept)

      // Repair lease exists with sweepToken: null and backed-off expiresAt; new owner row (if present) was untouched.
      const repairLeases = [...harness.leases.values()].filter(l => l.leaseKey !== 'l_owner_exp')
      expect(repairLeases).toHaveLength(1)
      expect(repairLeases[0]!.sweepToken).toBeNull()
      expect(repairLeases[0]!.sweepAttempts).toBe(1)
      expect(repairLeases[0]!.aliases).toEqual(['b@example.com'])
      expect(Date.parse(repairLeases[0]!.expiresAt)).toBeGreaterThan(Date.now())
      if (mode.startsWith('taken_over_')) {
        expect(harness.leases.get('l_owner_exp')?.sweepToken).toBe('tok-new-owner')
        harness.leases.delete('l_owner_exp')
      }

      // Expire backoff and run another sync: repair lease strips b@example.com and cleans up completely.
      repairLeases[0]!.expiresAt = new Date(Date.now() - 1000).toISOString()
      expect(await syncUserAhaEmailTags(
        ctx,
        OTHER_USER_ID,
        'other@example.com',
        { onboarding: { intent: 'ota' } },
        { onboarding: {} },
        'other@example.com',
      )).toBe(true)
      expect(harness.tagsFor('b@example.com')).toEqual([])
      expect(harness.leases.size).toBe(0)
    },
  )

  it.each(['release_throws', 'bento_returns_false'] as const)(
    'allocates an independent foreground fallback lease on retry when a sweeper takes over its key (%s)',
    async (failureMode) => {
      const harness = createLeaseHarness(
        [
          { id: USER_ID, email: 'a@example.com', onboarding: { intent: 'ota' } },
          { id: OTHER_USER_ID, email: 'x@example.com', onboarding: { intent: 'ota' } },
        ],
        { 'x@example.com': [AHA_EMAIL_ACTIVE_TAG] },
      )
      // Source user discovers x@example.com solely from an expired own lease.
      harness.leases.set('l_own_exp', {
        leaseKey: 'l_own_exp',
        userId: USER_ID,
        aliases: ['x@example.com'],
        expiresAt: new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString(),
        sweepToken: null,
        sweepAttempts: 0,
      })

      const origRelease = releaseUserAhaEmailSyncLeaseRunMock.getMockImplementation()!
      const origClaim = claimUserAhaEmailSyncLeaseRunMock.getMockImplementation()!
      let originalKey = ''
      let step = 0

      claimUserAhaEmailSyncLeaseRunMock.mockImplementation(async (pg, params) => {
        if (!originalKey && params.userId === USER_ID)
          originalKey = params.leaseKey
        return origClaim(pg, params)
      })

      syncBentoSubscriberTagsMock.mockImplementation(async (_c, updates) => {
        if (step === 0 && updates.some(u => u.email === 'x@example.com')) {
          step = 1
          // Sibling removes expired row and changes USER_ID's eligibility so attempt 1's release returns false.
          harness.leases.delete('l_own_exp')
          harness.users.get(USER_ID)!.onboarding = { intent: 'unknown' }
          // Stall attempt 1 past expiry so a sweeper takes over originalKey.
          const firstLease = harness.leases.get(originalKey)!
          firstLease.sweepToken = 'tok-sweep-takeover'
          firstLease.expiresAt = new Date(Date.now() + 60 * 60 * 1000).toISOString()
          return true
        }
        if (step === 1 && updates.some(u => u.email === 'x@example.com')) {
          step = 2
          // On retry, attempt 2 MUST have allocated an independent fallback key with sweepToken: null.
          const fallbackKeys = [...harness.leases.values()].filter(l => l.userId === USER_ID && l.leaseKey !== originalKey && (l.sweepToken ?? null) === null)
          expect(fallbackKeys).toHaveLength(1)
          expect(fallbackKeys[0]!.aliases).toEqual(['a@example.com', 'x@example.com'])

          // Sweeper deletes originalKey; fallback lease MUST survive durably.
          harness.leases.delete(originalKey)
          expect(harness.leases.has(fallbackKeys[0]!.leaseKey)).toBe(true)

          // OTHER_USER_ID revokes intent and strips x@example.com.
          harness.users.get(OTHER_USER_ID)!.onboarding = { intent: 'unknown' }
          expect(await syncUserAhaEmailTags(
            ctx,
            OTHER_USER_ID,
            'x@example.com',
            { onboarding: { intent: 'unknown' } },
            { onboarding: { intent: 'ota' } },
            'x@example.com',
          )).toBe(true)
          expect(harness.tagsFor('x@example.com')).toEqual([])

          // Delayed foreground add restores x@example.com, then fails ambiguously or throws on release.
          harness.applyBentoBatch(updates)
          expect(harness.tagsFor('x@example.com')).toEqual([AHA_EMAIL_ACTIVE_TAG])
          if (failureMode === 'bento_returns_false')
            return false

          releaseUserAhaEmailSyncLeaseRunMock.mockImplementationOnce(async () => {
            throw new Error('foreground release failed after takeover')
          })
          return true
        }
        harness.applyBentoBatch(updates)
        return true
      })

      if (failureMode === 'release_throws') {
        await expect(syncUserAhaEmailTags(
          ctx,
          USER_ID,
          'a@example.com',
          { onboarding: { intent: 'ota' } },
          { onboarding: {} },
          'a@example.com',
        )).rejects.toThrow('foreground release failed after takeover')
      }
      else {
        expect(await syncUserAhaEmailTags(
          ctx,
          USER_ID,
          'a@example.com',
          { onboarding: { intent: 'ota' } },
          { onboarding: {} },
          'a@example.com',
        )).toBe(false)
      }
      releaseUserAhaEmailSyncLeaseRunMock.mockImplementation(origRelease)

      // Durable fallback lease MUST still hold x@example.com for replay from original A-only payload.
      const surviving = Object.values(harness.leasesFor(USER_ID))
      expect(surviving).toHaveLength(1)
      expect(surviving[0]!.sweepToken).toBeNull()
      expect(surviving[0]!.aliases).toContain('x@example.com')

      expect(await syncUserAhaEmailTags(
        ctx,
        USER_ID,
        'a@example.com',
        { onboarding: { intent: 'ota' } },
        { onboarding: {} },
        'a@example.com',
      )).toBe(true)
      expect(harness.tagsFor('x@example.com')).toEqual([])
      expect(harness.tagsFor('a@example.com')).toEqual([])
      // Only the failed attempt's unexpired fallback lease remains; after expiry a sweep clears it cleanly.
      expect(harness.leases.size).toBe(1)
      expect(harness.leases.has(surviving[0]!.leaseKey)).toBe(true)
      surviving[0]!.expiresAt = new Date(Date.now() - 1000).toISOString()
      expect(await syncUserAhaEmailTags(
        ctx,
        OTHER_USER_ID,
        'x@example.com',
        { onboarding: { intent: 'unknown' } },
        { onboarding: { intent: 'ota' } },
        'x@example.com',
      )).toBe(true)
      expect(harness.tagsFor('x@example.com')).toEqual([])
      expect(harness.leases.size).toBe(0)
    },
  )

  it.each([
    'sweep_release_disconnect',
    'sweep_bento_false_disconnect',
    'foreground_release_disconnect',
    'foreground_bento_false_disconnect',
  ] as const)(
    'recovers repair lease on a fresh primary client when the held handle drops (%s)',
    async (mode) => {
      const isSweep = mode.startsWith('sweep_')
      const returnsFalse = mode.includes('bento_false')
      const ownerId = '33333333-3333-4333-8333-333333333333'
      const deadHandle = { id: 'dead-pg' }
      const freshHandle = { id: 'fresh-pg' }
      const healthyHandle = { id: 'healthy-pg' }

      const harness = createLeaseHarness(
        isSweep
          ? [
              { id: ownerId, email: 'b@example.com', onboarding: { intent: 'ota' } },
              { id: OTHER_USER_ID, email: 'other@example.com', onboarding: { intent: 'ota' } },
            ]
          : [
              { id: USER_ID, email: 'a@example.com', onboarding: { intent: 'ota' } },
              { id: OTHER_USER_ID, email: 'x@example.com', onboarding: { intent: 'ota' } },
            ],
        isSweep ? { 'b@example.com': [AHA_EMAIL_ACTIVE_TAG] } : { 'x@example.com': [AHA_EMAIL_ACTIVE_TAG] },
      )

      if (isSweep) {
        harness.leases.set('l_owner_exp', {
          leaseKey: 'l_owner_exp',
          userId: ownerId,
          aliases: ['b@example.com'],
          expiresAt: new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString(),
          sweepToken: null,
          sweepAttempts: 0,
        })
      }
      else {
        harness.leases.set('l_own_exp', {
          leaseKey: 'l_own_exp',
          userId: USER_ID,
          aliases: ['x@example.com'],
          expiresAt: new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString(),
          sweepToken: null,
          sweepAttempts: 0,
        })
      }

      const closedHandles: unknown[] = []
      let clientSeq = 0
      const origGetPg = getPgClientMock.getMockImplementation()!
      const origClose = closeClientMock.getMockImplementation()!
      getPgClientMock.mockImplementation(async () => {
        clientSeq++
        if (clientSeq === 1)
          return deadHandle
        if (clientSeq === 2)
          return healthyHandle
        if (clientSeq === 3)
          return freshHandle
        return { id: `pg-${clientSeq}` }
      })
      // Hyperdrive's closeClient returns undefined synchronously; verify recovery works without .catch().
      closeClientMock.mockImplementation((_c, pg) => {
        closedHandles.push(pg)
      })

      try {
        let paused = false
        syncBentoSubscriberTagsMock.mockImplementation(async (_c, updates) => {
          const targetEmail = isSweep ? 'b@example.com' : 'x@example.com'
          const addingTarget = updates.some(u => u.email === targetEmail && u.segments.includes(AHA_EMAIL_ACTIVE_TAG))
          if (addingTarget && !paused) {
            paused = true
            if (isSweep) {
              harness.users.get(ownerId)!.onboarding = { intent: 'unknown' }
              expect(await syncUserAhaEmailTags(
                ctx,
                ownerId,
                'b@example.com',
                { onboarding: { intent: 'unknown' } },
                { onboarding: { intent: 'ota' } },
                'b@example.com',
              )).toBe(true)
              harness.leases.delete('l_owner_exp')
            }
            else {
              // Retire l_own_exp and simulate sweeper deleting USER_ID's first lease before delayed add lands.
              harness.leases.delete('l_own_exp')
              for (const key of Object.keys(harness.leasesFor(USER_ID)))
                harness.leases.delete(key)
              harness.users.get(OTHER_USER_ID)!.onboarding = { intent: 'unknown' }
              expect(await syncUserAhaEmailTags(
                ctx,
                OTHER_USER_ID,
                'x@example.com',
                { onboarding: { intent: 'unknown' } },
                { onboarding: { intent: 'ota' } },
                'x@example.com',
              )).toBe(true)
            }

            // Delayed stale add lands AND the original connection handle dies permanently.
            harness.applyBentoBatch(updates)
            expect(harness.tagsFor(targetEmail)).toEqual([AHA_EMAIL_ACTIVE_TAG])
            harness.deadHandles.add(deadHandle)
            return returnsFalse ? false : true
          }
          harness.applyBentoBatch(updates)
          return true
        })

        if (isSweep) {
          expect(await syncUserAhaEmailTags(
            ctx,
            OTHER_USER_ID,
            'other@example.com',
            { onboarding: { intent: 'ota' } },
            { onboarding: {} },
            'other@example.com',
          )).toBe(true)
          expect(closedHandles).toContain(deadHandle)
          expect(closedHandles).toContain(freshHandle)
          expect(harness.leases.size).toBe(1)
          const [repair] = [...harness.leases.values()]
          expect(repair!.sweepToken).toBeNull()
          expect(repair!.aliases).toEqual(['b@example.com'])
          repair!.expiresAt = new Date(Date.now() - 1000).toISOString()

          expect(await syncUserAhaEmailTags(
            ctx,
            OTHER_USER_ID,
            'other@example.com',
            { onboarding: { intent: 'ota' } },
            { onboarding: {} },
            'other@example.com',
          )).toBe(true)
          expect(harness.tagsFor('b@example.com')).toEqual([])
          expect(harness.leases.size).toBe(0)
        }
        else {
          if (returnsFalse) {
            expect(await syncUserAhaEmailTags(
              ctx,
              USER_ID,
              'a@example.com',
              { onboarding: { intent: 'ota' } },
              { onboarding: {} },
              'a@example.com',
            )).toBe(false)
          }
          else {
            await expect(syncUserAhaEmailTags(
              ctx,
              USER_ID,
              'a@example.com',
              { onboarding: { intent: 'ota' } },
              { onboarding: {} },
              'a@example.com',
            )).rejects.toThrow('connection closed')
          }
          expect(closedHandles).toContain(deadHandle)
          expect(closedHandles).toContain(freshHandle)
          const surviving = Object.values(harness.leasesFor(USER_ID))
          expect(surviving).toHaveLength(1)
          expect(surviving[0]!.sweepToken).toBeNull()
          expect(surviving[0]!.aliases).toContain('x@example.com')

          expect(await syncUserAhaEmailTags(
            ctx,
            USER_ID,
            'a@example.com',
            { onboarding: { intent: 'ota' } },
            { onboarding: {} },
            'a@example.com',
          )).toBe(true)
          expect(harness.tagsFor('x@example.com')).toEqual([])
          surviving[0]!.expiresAt = new Date(Date.now() - 1000).toISOString()
          expect(await syncUserAhaEmailTags(
            ctx,
            OTHER_USER_ID,
            'x@example.com',
            { onboarding: { intent: 'unknown' } },
            { onboarding: { intent: 'ota' } },
            'x@example.com',
          )).toBe(true)
          expect(harness.leases.size).toBe(0)
        }
      }
      finally {
        getPgClientMock.mockImplementation(origGetPg)
        closeClientMock.mockImplementation(origClose)
      }
    },
  )

  it.each(['backoff_lost_ack', 'foreground_lost_ack'] as const)(
    'does not duplicate repair leases when a connection drops after commit (%s)',
    async (mode) => {
      const deadHandle = { id: 'lost-ack-pg' }
      const freshHandle = { id: 'fresh-ack-pg' }
      const origGetPg = getPgClientMock.getMockImplementation()!
      const origClose = closeClientMock.getMockImplementation()!
      const closedHandles: unknown[] = []
      let clientSeq = 0
      getPgClientMock.mockImplementation(async () => {
        clientSeq++
        return clientSeq === 1 ? deadHandle : freshHandle
      })
      // Hyperdrive's closeClient returns undefined synchronously; verify recovery works without .catch().
      closeClientMock.mockImplementation((_c, pg) => {
        closedHandles.push(pg)
      })

      try {
        if (mode === 'backoff_lost_ack') {
          const harness = createLeaseHarness(
            [{ id: OTHER_USER_ID, email: 'other@example.com', onboarding: { intent: 'ota' } }],
            { 'b@example.com': [AHA_EMAIL_ACTIVE_TAG] },
          )
          const ownerId = '33333333-3333-4333-8333-333333333333'
          harness.leases.set('l_ack', {
            leaseKey: 'l_ack',
            userId: ownerId,
            aliases: ['b@example.com'],
            expiresAt: new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString(),
            sweepToken: null,
            sweepAttempts: 0,
          })
          syncBentoSubscriberTagsMock.mockImplementation(async (_c, updates) => {
            if (updates.some(u => u.email === 'b@example.com')) {
              harness.leases.delete('l_ack')
              harness.commitThenDropHandles.add(deadHandle)
              return false
            }
            harness.applyBentoBatch(updates)
            return true
          })

          expect(await syncUserAhaEmailTags(
            ctx,
            OTHER_USER_ID,
            'other@example.com',
            { onboarding: { intent: 'ota' } },
            { onboarding: {} },
            'other@example.com',
          )).toBe(true)
          expect(harness.leases.size).toBe(1)
          const [repair] = [...harness.leases.values()]
          expect(repair!.sweepAttempts).toBe(1)
          expect(repair!.aliases).toEqual(['b@example.com'])
          expect(closedHandles).toContain(deadHandle)
          expect(closedHandles).toContain(freshHandle)
        }
        else {
          const harness = createLeaseHarness(
            [{ id: USER_ID, email: 'a@example.com', onboarding: { intent: 'ota' } }],
          )
          syncBentoSubscriberTagsMock.mockImplementation(async (_c, updates) => {
            harness.applyBentoBatch(updates)
            harness.commitThenDropHandles.add(deadHandle)
            return false
          })

          expect(await syncUserAhaEmailTags(
            ctx,
            USER_ID,
            'a@example.com',
            { onboarding: { intent: 'ota' } },
            { onboarding: {} },
            'a@example.com',
          )).toBe(false)
          expect(harness.leases.size).toBe(1)
          expect(closedHandles).toContain(deadHandle)
          expect(closedHandles).toContain(freshHandle)
        }
      }
      finally {
        getPgClientMock.mockImplementation(origGetPg)
        closeClientMock.mockImplementation(origClose)
      }
    },
  )

  it('rethrows the original error and closes the stale handle once when replacement checkout fails', async () => {
    const deadHandle = { id: 'dead-checkout-pg' }
    const origGetPg = getPgClientMock.getMockImplementation()!
    const origClose = closeClientMock.getMockImplementation()!
    const closedHandles: unknown[] = []
    let checkoutCount = 0

    const harness = createLeaseHarness(
      [{ id: USER_ID, email: 'a@example.com', onboarding: { intent: 'ota' } }],
    )
    getPgClientMock.mockImplementation(async () => {
      checkoutCount++
      if (checkoutCount === 1)
        return deadHandle
      throw new Error('replacement pool exhausted')
    })
    closeClientMock.mockImplementation((_c, pg) => {
      closedHandles.push(pg)
    })
    syncBentoSubscriberTagsMock.mockImplementation(async (_c, updates) => {
      harness.applyBentoBatch(updates)
      harness.deadHandles.add(deadHandle)
      return true
    })

    try {
      await expect(syncUserAhaEmailTags(
        ctx,
        USER_ID,
        'a@example.com',
        { onboarding: { intent: 'ota' } },
        { onboarding: {} },
        'a@example.com',
      )).rejects.toThrow('connection closed')
      expect(closedHandles).toEqual([deadHandle])
    }
    finally {
      getPgClientMock.mockImplementation(origGetPg)
      closeClientMock.mockImplementation(origClose)
    }
  })

  it('converts an already-committed releaseSwept repair lease to backed-off in place after a lost ACK', async () => {
    const deadHandle = { id: 'rel-ack-dead-pg' }
    const freshHandle = { id: 'rel-ack-fresh-pg' }
    const origGetPg = getPgClientMock.getMockImplementation()!
    const origClose = closeClientMock.getMockImplementation()!
    const closedHandles: unknown[] = []
    let clientSeq = 0

    const ownerId = '33333333-3333-4333-8333-333333333333'
    const harness = createLeaseHarness(
      [
        { id: ownerId, email: 'b@example.com', onboarding: { intent: 'ota' } },
        { id: OTHER_USER_ID, email: 'other@example.com', onboarding: { intent: 'ota' } },
      ],
      { 'b@example.com': [AHA_EMAIL_ACTIVE_TAG] },
    )
    harness.leases.set('l_rel_ack', {
      leaseKey: 'l_rel_ack',
      userId: ownerId,
      aliases: ['b@example.com'],
      expiresAt: new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString(),
      sweepToken: null,
      sweepAttempts: 0,
    })

    getPgClientMock.mockImplementation(async () => {
      clientSeq++
      return clientSeq === 1 ? deadHandle : freshHandle
    })
    closeClientMock.mockImplementation((_c, pg) => {
      closedHandles.push(pg)
    })

    let paused = false
    syncBentoSubscriberTagsMock.mockImplementation(async (_c, updates) => {
      if (!paused && updates.some(u => u.email === 'b@example.com')) {
        paused = true
        // Owner revokes intent and lease row disappears before releaseSwept runs, so releaseSwept creates a reserved repair row and drops its ACK.
        harness.users.get(ownerId)!.onboarding = { intent: 'unknown' }
        harness.leases.delete('l_rel_ack')
        harness.applyBentoBatch(updates)
        harness.commitThenDropHandles.add(deadHandle)
        return true
      }
      harness.applyBentoBatch(updates)
      return true
    })

    try {
      expect(await syncUserAhaEmailTags(
        ctx,
        OTHER_USER_ID,
        'other@example.com',
        { onboarding: { intent: 'ota' } },
        { onboarding: {} },
        'other@example.com',
      )).toBe(true)

      // Exactly ONE repair row (converted in place from reserved to backed-off, no duplicate!).
      expect(harness.leases.size).toBe(1)
      const [repair] = [...harness.leases.values()]
      expect(repair!.sweepToken).toBeNull()
      expect(repair!.lastBackoffToken).toBe(repair!.leaseKey)
      expect(repair!.sweepAttempts).toBe(1)
      expect(closedHandles).toContain(deadHandle)
      expect(closedHandles).toContain(freshHandle)
    }
    finally {
      getPgClientMock.mockImplementation(origGetPg)
      closeClientMock.mockImplementation(origClose)
    }
  })

  it('keeps Sweep A repair alive when Sweep B previously backed off the row and foreground F releases it', async () => {
    const ownerId = '33333333-3333-4333-8333-333333333333'
    const harness = createLeaseHarness(
      [
        { id: ownerId, email: 'b@example.com', onboarding: { intent: 'ota' } },
        { id: OTHER_USER_ID, email: 'other@example.com', onboarding: { intent: 'ota' } },
      ],
      { 'b@example.com': [AHA_EMAIL_ACTIVE_TAG] },
    )
    const expiredAt = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString()
    harness.leases.set('l_shared_exp', {
      leaseKey: 'l_shared_exp',
      userId: ownerId,
      aliases: ['b@example.com'],
      expiresAt: expiredAt,
      sweepToken: null,
      lastBackoffToken: null,
      sweepAttempts: 0,
    })

    const origReleaseFg = releaseUserAhaEmailSyncLeaseRunMock.getMockImplementation()!
    let pausedSweepA = false
    let sweepBBackedOff = false

    syncBentoSubscriberTagsMock.mockImplementation(async (_c, updates) => {
      const addingB = updates.some(u => u.email === 'b@example.com' && u.segments.includes(AHA_EMAIL_ACTIVE_TAG))
      if (addingB && !pausedSweepA) {
        pausedSweepA = true
        // Sweep A stalls past expiry; owner revokes intent; Sweep B claims and backs off the row.
        harness.users.get(ownerId)!.onboarding = {}
        const row = harness.leases.get('l_shared_exp')!
        row.expiresAt = new Date(Date.now() - 60 * 60 * 1000).toISOString()
        const claimB = await claimExpiredUserAhaEmailSyncLeaseRunMock(
          { id: 'pg' },
          {
            sweepToken: 'tok-sweep-b',
            leaseExpiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
            nowIso: new Date().toISOString(),
          },
        )
        expect(claimB?.lease_key).toBe('l_shared_exp')
        await backoffSweptUserAhaEmailSyncLeaseRunMock(
          { id: 'pg' },
          {
            leaseKey: 'l_shared_exp',
            userId: ownerId,
            sweepToken: 'tok-sweep-b',
            repairLeaseKey: 'l_repair_b',
            aliases: ['b@example.com'],
            sweepAttempts: 0,
            preserveOnMissing: true,
            backoffUntil: new Date(Date.now() - 1000).toISOString(),
          },
        )
        sweepBBackedOff = true
        expect(harness.leases.get('l_shared_exp')?.lastBackoffToken).toBe('l_repair_b')

        // Foreground F claims the expired row and removes b@example.com; right before F releases,
        // Sweep A's delayed stale add lands and returns false.
        let sweepAFailedOnce = false
        releaseUserAhaEmailSyncLeaseRunMock.mockImplementationOnce(async (pg, params) => {
          if (!sweepAFailedOnce) {
            sweepAFailedOnce = true
            harness.applyBentoBatch(updates)
            expect(harness.tagsFor('b@example.com')).toEqual([AHA_EMAIL_ACTIVE_TAG])
          }
          return origReleaseFg(pg, params)
        })
        await syncUserAhaEmailTags(
          ctx,
          ownerId,
          'b@example.com',
          { onboarding: {} },
          { onboarding: { intent: 'ota' } },
          'b@example.com',
        )
        return false
      }
      harness.applyBentoBatch(updates)
      return true
    })

    try {
      expect(await syncUserAhaEmailTags(
        ctx,
        OTHER_USER_ID,
        'other@example.com',
        { onboarding: { intent: 'ota' } },
        { onboarding: {} },
        'other@example.com',
      )).toBe(true)
      expect(sweepBBackedOff).toBe(true)

      // Sweep A's repair lease MUST survive Foreground F's release even though Sweep B previously backed off l_shared_exp.
      const repairs = [...harness.leases.values()]
      expect(repairs).toHaveLength(1)
      expect(repairs[0]!.lastBackoffToken).toBe(repairs[0]!.leaseKey)
      expect(repairs[0]!.lastBackoffToken).not.toBe('l_repair_b')
      expect(repairs[0]!.sweepToken).toBeNull()

      repairs[0]!.expiresAt = new Date(Date.now() - 1000).toISOString()
      expect(await syncUserAhaEmailTags(
        ctx,
        OTHER_USER_ID,
        'other@example.com',
        { onboarding: { intent: 'ota' } },
        { onboarding: {} },
        'other@example.com',
      )).toBe(true)
      expect(harness.tagsFor('b@example.com')).toEqual([])
      expect(harness.leases.size).toBe(0)
    }
    finally {
      releaseUserAhaEmailSyncLeaseRunMock.mockImplementation(origReleaseFg)
    }
  })

  it('reuses an already-committed foreground fallback lease on lost-ACK retry even after the sweeper deletes the original key', async () => {
    const deadHandle = { id: 'fg-fb-dead-pg' }
    const freshHandle = { id: 'fg-fb-fresh-pg' }
    const origGetPg = getPgClientMock.getMockImplementation()!
    const origClose = closeClientMock.getMockImplementation()!
    const closedHandles: unknown[] = []
    let clientSeq = 0
    let originalKey = ''
    let deletedRetryKey = ''
    let step = 0

    const harness = createLeaseHarness(
      [
        { id: USER_ID, email: 'a@example.com', onboarding: { intent: 'ota' } },
        { id: OTHER_USER_ID, email: 'x@example.com', onboarding: { intent: 'ota' } },
      ],
      { 'x@example.com': [AHA_EMAIL_ACTIVE_TAG] },
    )
    const origClaim = claimUserAhaEmailSyncLeaseRunMock.getMockImplementation()!
    harness.leases.set('l_own_exp_fb', {
      leaseKey: 'l_own_exp_fb',
      userId: USER_ID,
      aliases: ['x@example.com'],
      expiresAt: new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString(),
      sweepToken: null,
      sweepAttempts: 0,
    })

    getPgClientMock.mockImplementation(async () => {
      clientSeq++
      return clientSeq === 1 ? deadHandle : freshHandle
    })
    closeClientMock.mockImplementation((_c, pg) => {
      closedHandles.push(pg)
    })
    claimUserAhaEmailSyncLeaseRunMock.mockImplementation(async (pg, params) => {
      if (!originalKey && params.userId === USER_ID)
        originalKey = params.leaseKey
      const row = await origClaim(pg, params)
      // Simulate preserveForegroundLease committing fallbackLeaseKey and dropping the ACK,
      // then the sweeper deleting originalKey before the fresh-client retry runs.
      if (step === 2) {
        step = 3
        deletedRetryKey = params.leaseKey
        harness.leases.delete(deletedRetryKey)
        harness.deadHandles.add(deadHandle)
        throw new Error('connection closed')
      }
      return row
    })

    syncBentoSubscriberTagsMock.mockImplementation(async (_c, updates) => {
      if (step === 0 && updates.some(u => u.email === 'x@example.com')) {
        step = 1
        harness.leases.delete('l_own_exp_fb')
        harness.users.get(USER_ID)!.onboarding = { intent: 'unknown' }
        const firstLease = harness.leases.get(originalKey)!
        firstLease.sweepToken = 'tok-sweep-del'
        firstLease.expiresAt = new Date(Date.now() + 60 * 60 * 1000).toISOString()
        return true
      }
      if (step === 1 && updates.some(u => u.email === 'x@example.com')) {
        step = 2
        // Take over the retry key right before preserveForegroundLease runs so it allocates a fallback key.
        for (const lease of harness.leases.values()) {
          if (lease.userId === USER_ID)
            lease.sweepToken = 'tok-sweep-takeover-2'
        }
        harness.applyBentoBatch(updates)
        return false
      }
      harness.applyBentoBatch(updates)
      return true
    })

    try {
      expect(await syncUserAhaEmailTags(
        ctx,
        USER_ID,
        'a@example.com',
        { onboarding: { intent: 'ota' } },
        { onboarding: {} },
        'a@example.com',
      )).toBe(false)
      expect(closedHandles).toContain(deadHandle)
      expect(closedHandles).toContain(freshHandle)
      // Exactly ONE unreserved fallback lease (the taken-over retry key was NOT re-inserted!).
      expect(deletedRetryKey).toBeTruthy()
      expect(harness.leases.has(deletedRetryKey)).toBe(false)
      const remaining = [...harness.leases.values()].filter(l => (l.sweepToken ?? null) === null)
      expect(remaining).toHaveLength(1)
      expect(remaining[0]!.aliases).toContain('x@example.com')
    }
    finally {
      claimUserAhaEmailSyncLeaseRunMock.mockImplementation(origClaim)
      getPgClientMock.mockImplementation(origGetPg)
      closeClientMock.mockImplementation(origClose)
    }
  })

  it.each(['active_key', 'expired_key'] as const)(
    'prevents an older foreground release from deleting a newer sweeper repair (%s)',
    async (variant) => {
      const harness = createLeaseHarness(
        [
          { id: USER_ID, email: 'a@example.com', onboarding: {} },
          { id: OTHER_USER_ID, email: 'other@example.com', onboarding: { intent: 'ota' } },
        ],
        { 'a@example.com': [AHA_EMAIL_ACTIVE_TAG] },
      )
      const origClaim = claimUserAhaEmailSyncLeaseRunMock.getMockImplementation()!
      const origRelease = releaseUserAhaEmailSyncLeaseRunMock.getMockImplementation()!
      let capturedKey = ''
      let paused = false
      let leaseAfterForegroundRelease: SimLease | undefined

      if (variant === 'expired_key') {
        harness.leases.set('l_var_exp', {
          leaseKey: 'l_var_exp',
          userId: USER_ID,
          aliases: ['a@example.com'],
          expiresAt: new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString(),
          sweepToken: null,
          lastBackoffToken: null,
          sweepAttempts: 0,
          revision: '1',
        })
      }

      let initialRevision = ''
      claimUserAhaEmailSyncLeaseRunMock.mockImplementation(async (pg, params) => {
        const row = await origClaim(pg, params)
        if (!capturedKey && params.userId === USER_ID) {
          capturedKey = row.active_lease_key
          initialRevision = variant === 'active_key'
            ? row.active_lease_revision
            : (row.expired_lease_revisions?.[0] ?? '0')
        }
        return row
      })

      releaseUserAhaEmailSyncLeaseRunMock.mockImplementation(async (pg, params) => {
        const res = await origRelease(pg, params)
        if (params.userId === USER_ID) {
          const targetKey = variant === 'active_key' ? capturedKey : 'l_var_exp'
          const current = harness.leases.get(targetKey)
          leaseAfterForegroundRelease = current ? { ...current, aliases: [...current.aliases] } : undefined
        }
        return res
      })

      syncBentoSubscriberTagsMock.mockImplementation(async (_c, updates) => {
        const removingA = updates.some(u => u.email === 'a@example.com' && u.deleteSegments.includes(AHA_EMAIL_ACTIVE_TAG))
        if (removingA && !paused) {
          paused = true
          harness.applyBentoBatch(updates)
          const targetKey = variant === 'active_key' ? capturedKey : 'l_var_exp'
          const targetRow = harness.leases.get(targetKey)!
          // Expire the target row, let a sweeper claim it and prepare a stale add,
          // then fail ambiguously and back off the row in place (advancing its revision).
          targetRow.expiresAt = new Date(Date.now() - 60 * 1000).toISOString()
          const claimed = await claimExpiredUserAhaEmailSyncLeaseRunMock(
            { id: 'pg' },
            {
              sweepToken: 'tok-var-sweep',
              leaseExpiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
              nowIso: new Date().toISOString(),
            },
          )
          expect(claimed?.lease_key).toBe(targetKey)
          harness.applyBentoBatch([{ email: 'a@example.com', segments: [AHA_EMAIL_ACTIVE_TAG], deleteSegments: [] }])
          await backoffSweptUserAhaEmailSyncLeaseRunMock(
            { id: 'pg' },
            {
              leaseKey: targetKey,
              userId: USER_ID,
              sweepToken: 'tok-var-sweep',
              repairLeaseKey: 'l_var_repair',
              aliases: ['a@example.com'],
              sweepAttempts: 0,
              preserveOnMissing: true,
              backoffUntil: variant === 'active_key'
                ? new Date(Date.now() + 5 * 60 * 1000).toISOString()
                : new Date(Date.now() - 1000).toISOString(),
            },
          )
          return true
        }
        harness.applyBentoBatch(updates)
        return true
      })

      try {
        expect(await syncUserAhaEmailTags(
          ctx,
          USER_ID,
          'a@example.com',
          { onboarding: {} },
          { onboarding: { intent: 'ota' } },
          'a@example.com',
        )).toBe(true)

        const targetKey = variant === 'active_key' ? capturedKey : 'l_var_exp'
        expect(leaseAfterForegroundRelease).toBeDefined()
        expect(leaseAfterForegroundRelease!.lastBackoffToken).toBe('l_var_repair')
        expect(BigInt(leaseAfterForegroundRelease!.revision!)).toBeGreaterThan(BigInt(initialRevision))

        if (variant === 'active_key') {
          expect(harness.leases.has(targetKey)).toBe(true)
          const surviving = harness.leases.get(targetKey)!
          expect(surviving.lastBackoffToken).toBe('l_var_repair')
          expect(surviving.revision).toBe(leaseAfterForegroundRelease!.revision)

          // After the repair expires, a later sweep removes the stale tag and clears the lease.
          surviving.expiresAt = new Date(Date.now() - 1000).toISOString()
          expect(await syncUserAhaEmailTags(
            ctx,
            OTHER_USER_ID,
            'other@example.com',
            { onboarding: { intent: 'ota' } },
            { onboarding: {} },
            'other@example.com',
          )).toBe(true)
        }
        // For expired_key, the post-foreground sweep immediately claims the already-expired repair.
        expect(harness.tagsFor('a@example.com')).toEqual([])
        expect(harness.leases.size).toBe(0)
      }
      finally {
        claimUserAhaEmailSyncLeaseRunMock.mockImplementation(origClaim)
        releaseUserAhaEmailSyncLeaseRunMock.mockImplementation(origRelease)
      }
    },
  )

  it('bounds expired-lease sweep Bento requests with a deadline so a stalled sweep backs off and lets foreground sync return', async () => {
    vi.useFakeTimers()
    try {
      const thirdUserId = '00000000-0000-4000-8000-000000000003'
      const now = Date.now()
      const expiredOne = new Date(now - 2 * 60 * 60 * 1000).toISOString()
      const expiredTwo = new Date(now - 60 * 60 * 1000).toISOString()
      const harness = createLeaseHarness(
        [
          { id: USER_ID, email: 'stall-1@example.com', onboarding: {} },
          { id: thirdUserId, email: 'stall-2@example.com', onboarding: {} },
          { id: OTHER_USER_ID, email: 'other@example.com', onboarding: { intent: 'ota' } },
        ],
        {
          'stall-1@example.com': [AHA_EMAIL_ACTIVE_TAG],
          'stall-2@example.com': [AHA_EMAIL_ACTIVE_TAG],
        },
      )
      harness.leases.set('l_stall_1', {
        leaseKey: 'l_stall_1',
        userId: USER_ID,
        aliases: ['stall-1@example.com'],
        expiresAt: expiredOne,
        sweepToken: null,
        lastBackoffToken: null,
        sweepAttempts: 0,
        revision: '1',
      })
      harness.leases.set('l_stall_2', {
        leaseKey: 'l_stall_2',
        userId: thirdUserId,
        aliases: ['stall-2@example.com'],
        expiresAt: expiredTwo,
        sweepToken: null,
        lastBackoffToken: null,
        sweepAttempts: 0,
        revision: '1',
      })

      let sweepSignal: AbortSignal | undefined
      syncBentoSubscriberTagsMock.mockImplementation(async (_c, updates, signal) => {
        if (updates.some(u => u.email === 'stall-1@example.com')) {
          expect(signal).toBeInstanceOf(AbortSignal)
          expect(signal!.aborted).toBe(false)
          sweepSignal = signal
          return await new Promise<boolean>((resolve) => {
            signal!.addEventListener('abort', () => resolve(false), { once: true })
          })
        }
        harness.applyBentoBatch(updates)
        return true
      })

      const syncPromise = syncUserAhaEmailTags(
        ctx,
        OTHER_USER_ID,
        'other@example.com',
        { onboarding: { intent: 'ota' } },
        { onboarding: {} },
        'other@example.com',
      )

      await vi.advanceTimersByTimeAsync(2_000)
      expect(await syncPromise).toBe(true)
      expect(sweepSignal?.aborted).toBe(true)

      const firstLease = harness.leases.get('l_stall_1')!
      expect(firstLease.sweepToken).toBeNull()
      expect(firstLease.sweepAttempts).toBe(1)
      expect(firstLease.lastBackoffToken).not.toBeNull()
      expect(new Date(firstLease.expiresAt).getTime()).toBeGreaterThan(Date.now())

      const secondLease = harness.leases.get('l_stall_2')!
      expect(secondLease.sweepToken).toBeNull()
      expect(secondLease.sweepAttempts).toBe(0)
      expect(secondLease.expiresAt).toBe(expiredTwo)
    }
    finally {
      vi.useRealTimers()
    }
  })

  it('preserves a deleted-and-reinserted lease repair when an older foreground release presents the old revision', async () => {
    const harness = createLeaseHarness(
      [
        { id: USER_ID, email: 'a@example.com', onboarding: {} },
        { id: OTHER_USER_ID, email: 'other@example.com', onboarding: { intent: 'ota' } },
      ],
      { 'a@example.com': [AHA_EMAIL_ACTIVE_TAG] },
    )
    const origClaim = claimUserAhaEmailSyncLeaseRunMock.getMockImplementation()!
    const origRelease = releaseUserAhaEmailSyncLeaseRunMock.getMockImplementation()!
    harness.leases.set('l_reinsert_e', {
      leaseKey: 'l_reinsert_e',
      userId: USER_ID,
      aliases: ['a@example.com'],
      expiresAt: new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString(),
      sweepToken: null,
      lastBackoffToken: null,
      sweepAttempts: 0,
      revision: '1',
    })

    let paused = false
    let recreatedRevision = ''
    let leaseAfterRelease: SimLease | undefined
    syncBentoSubscriberTagsMock.mockImplementation(async (_c, updates) => {
      const removingA = updates.some(u => u.email === 'a@example.com' && u.deleteSegments.includes(AHA_EMAIL_ACTIVE_TAG))
      if (removingA && !paused) {
        paused = true
        harness.applyBentoBatch(updates)
        // Sweeper claims and removes l_reinsert_e while F is paused.
        const swept = await claimExpiredUserAhaEmailSyncLeaseRunMock(
          { id: 'pg' },
          {
            sweepToken: 'tok-reinsert',
            leaseExpiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
            nowIso: new Date().toISOString(),
          },
        )
        expect(swept?.lease_key).toBe('l_reinsert_e')
        await releaseSweptUserAhaEmailSyncLeaseRunMock(
          { id: 'pg' },
          {
            leaseKey: 'l_reinsert_e',
            userId: USER_ID,
            sweepToken: 'tok-reinsert',
            repairLeaseKey: 'l_reinsert_rep',
            aliases: ['a@example.com'],
            expectedAliases: ['a@example.com'],
            expectedEligibleEmails: [],
            leaseExpiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
            sweepAttempts: 0,
          },
        )
        expect(harness.leases.has('l_reinsert_e')).toBe(false)
        // Late ambiguous add recreates l_reinsert_e with the same key -> must receive a strictly greater revision.
        harness.applyBentoBatch([{ email: 'a@example.com', segments: [AHA_EMAIL_ACTIVE_TAG], deleteSegments: [] }])
        const recreated = await origClaim(
          { id: 'pg' },
          {
            userId: USER_ID,
            leaseKey: 'l_reinsert_e',
            fallbackLeaseKey: 'l_reinsert_e_fb',
            aliases: ['a@example.com'],
            leaseExpiresAt: new Date(Date.now() - 1000).toISOString(),
            nowIso: new Date().toISOString(),
          },
        )
        recreatedRevision = recreated.active_lease_revision
        expect(BigInt(recreatedRevision)).toBeGreaterThan(1n)
        return true
      }
      harness.applyBentoBatch(updates)
      return true
    })

    releaseUserAhaEmailSyncLeaseRunMock.mockImplementation(async (pg, params) => {
      const res = await origRelease(pg, params)
      if (params.userId === USER_ID) {
        const current = harness.leases.get('l_reinsert_e')
        leaseAfterRelease = current ? { ...current, aliases: [...current.aliases] } : undefined
      }
      return res
    })

    try {
      expect(await syncUserAhaEmailTags(
        ctx,
        USER_ID,
        'a@example.com',
        { onboarding: {} },
        { onboarding: { intent: 'ota' } },
        'a@example.com',
      )).toBe(true)

      expect(leaseAfterRelease).toBeDefined()
      expect(leaseAfterRelease!.revision).toBe(recreatedRevision)
      // The immediate post-foreground sweep repairs the recreated expired lease.
      expect(harness.tagsFor('a@example.com')).toEqual([])
      expect(harness.leases.size).toBe(0)
    }
    finally {
      claimUserAhaEmailSyncLeaseRunMock.mockImplementation(origClaim)
      releaseUserAhaEmailSyncLeaseRunMock.mockImplementation(origRelease)
    }
  })
})
