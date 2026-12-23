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
  aliases: string[]
  leaseExpiresAt: string
  nowIso: string
}

interface ReleaseParams {
  userId: string
  leaseKey: string
  aliases: string[]
  expiredLeaseKeys: string[]
  expectedUserExists: boolean
  expectedEmail: string
  expectedEligible: boolean
  expectedAliases: string[]
  expectedEligibleEmails: string[]
  nowIso: string
}

interface LeaseRow {
  user_exists: boolean
  user_email: string
  user_eligible: boolean
  all_aliases: string[]
  eligible_emails: string[]
  expired_lease_keys?: string[]
}

const {
  bentoState,
  claimUserAhaEmailSyncLeaseRunMock,
  closeClientMock,
  getPgClientMock,
  releaseUserAhaEmailSyncLeaseRunMock,
  syncBentoSubscriberTagsMock,
} = vi.hoisted(() => ({
  bentoState: { configured: true },
  claimUserAhaEmailSyncLeaseRunMock: vi.fn(async (_pg: unknown, _params: ClaimParams): Promise<LeaseRow> => ({
    user_exists: false,
    user_email: '',
    user_eligible: false,
    all_aliases: [],
    eligible_emails: [],
  })),
  closeClientMock: vi.fn(async () => undefined),
  getPgClientMock: vi.fn(async () => ({ id: 'pg' })),
  releaseUserAhaEmailSyncLeaseRunMock: vi.fn(async (_pg: unknown, _params: ReleaseParams): Promise<LeaseRow & { released: boolean }> => ({
    released: true,
    user_exists: false,
    user_email: '',
    user_eligible: false,
    all_aliases: [],
    eligible_emails: [],
  })),
  syncBentoSubscriberTagsMock: vi.fn(async (_c: unknown, _updates: SimUpdate[]) => true as boolean | undefined),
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
  claimUserAhaEmailSyncLease: {
    run: claimUserAhaEmailSyncLeaseRunMock,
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
}

function createLeaseHarness(initialUsers: SimUser[], initialTags: Record<string, string[]> = {}) {
  const users = new Map<string, SimUser>(initialUsers.map(u => [u.id, { ...u, onboarding: structuredClone(u.onboarding) }]))
  const leases = new Map<string, SimLease>()
  const bentoTags = new Map<string, Set<string>>(Object.entries(initialTags).map(([email, tags]) => [normalize(email), new Set(tags)]))

  const collectExpiredLeases = (userId: string, excludeLeaseKey: string, nowMs: number): SimLease[] =>
    [...leases.values()]
      .filter(lease => lease.leaseKey !== excludeLeaseKey && Date.parse(lease.expiresAt) <= nowMs)
      .sort((a, b) => {
        const aOwn = a.userId === userId ? 1 : 0
        const bOwn = b.userId === userId ? 1 : 0
        if (aOwn !== bOwn)
          return bOwn - aOwn
        return Date.parse(a.expiresAt) - Date.parse(b.expiresAt)
      })
      .slice(0, 10)

  const collectRowAliasesForUser = (
    userId: string,
    leaseKey: string,
    seedAliases: string[],
    nowMs: number,
    expiredLeaseKeys: Set<string>,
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
      const includeLease = lease.leaseKey === leaseKey
        || (lease.userId === userId && Date.parse(lease.expiresAt) > nowMs)
        || expiredLeaseKeys.has(lease.leaseKey)
      if (includeLease) {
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

  claimUserAhaEmailSyncLeaseRunMock.mockImplementation(async (_pg, params) => {
    const nowMs = Date.parse(params.nowIso)
    const user = users.get(params.userId)
    const activeAliases = collectRowAliasesForUser(params.userId, params.leaseKey, params.aliases, nowMs, new Set())
    const expiredLeases = collectExpiredLeases(params.userId, params.leaseKey, nowMs)
    const expiredLeaseKeySet = new Set(expiredLeases.map(lease => lease.leaseKey))
    const existing = leases.get(params.leaseKey)
    const storedAliases = [...new Set([...(existing?.aliases ?? []), ...activeAliases].map(normalize).filter(Boolean))].sort(compareStrings)
    leases.set(params.leaseKey, {
      leaseKey: params.leaseKey,
      userId: params.userId,
      aliases: storedAliases,
      expiresAt: params.leaseExpiresAt,
    })
    const allAliases = collectRowAliasesForUser(params.userId, params.leaseKey, storedAliases, nowMs, expiredLeaseKeySet)
    return {
      user_exists: Boolean(user),
      user_email: user?.email ? normalize(user.email) : '',
      user_eligible: Boolean(user && hasAhaEmailEligibleIntent(user.onboarding)),
      all_aliases: allAliases,
      eligible_emails: computeEligibleEmails(users, allAliases),
      expired_lease_keys: [...expiredLeaseKeySet].sort(compareStrings),
    }
  })

  releaseUserAhaEmailSyncLeaseRunMock.mockImplementation(async (_pg, params) => {
    const nowMs = Date.parse(params.nowIso)
    const user = users.get(params.userId)
    const userExists = Boolean(user)
    const userEmail = user?.email ? normalize(user.email) : ''
    const userEligible = Boolean(user && hasAhaEmailEligibleIntent(user.onboarding))
    const expiredLeaseKeySet = new Set(params.expiredLeaseKeys)
    const allAliases = collectRowAliasesForUser(params.userId, params.leaseKey, params.aliases, nowMs, expiredLeaseKeySet)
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
      leases.delete(params.leaseKey)
      for (const expiredKey of expiredLeaseKeySet) {
        const lease = leases.get(expiredKey)
        if (lease && Date.parse(lease.expiresAt) <= nowMs)
          leases.delete(expiredKey)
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

  return {
    users,
    leases,
    bentoTags,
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
        syncBentoSubscriberTagsMock.mockResolvedValueOnce(false)
        expect(await syncUserAhaEmailTags(ctx, OTHER_USER_ID, 'other@example.com', { onboarding: { intent: 'ota' } }, { onboarding: {} }, 'other@example.com')).toBe(false)
        // Failed Bento reconciliation MUST NOT delete USER_ID's expired lease.
        expect(harness.tagsFor('b@example.com')).toEqual([AHA_EMAIL_ACTIVE_TAG])
        expect(Object.keys(harness.leasesFor(USER_ID))).toHaveLength(1)
        expect(harness.leases.has('l_renewed')).toBe(true)

        // Late retry for USER_ID still recovers B, strips B, and deletes the expired lease.
        expect(await syncUserAhaEmailTags(ctx, USER_ID, 'a@example.com', w1Record, w1OldRecord, 'a@example.com')).toBe(true)
        expect(harness.tagsFor('b@example.com')).toEqual([])
        expect(harness.tagsFor('c@example.com')).toEqual([AHA_EMAIL_ACTIVE_TAG])
        expect(Object.keys(harness.leasesFor(USER_ID))).toHaveLength(0)
        expect(harness.leases.has('l_renewed')).toBe(true)
        return
      }

      // Intervening sync for OTHER_USER_ID succeeds: reconciles B (stripping its tag) BEFORE deleting USER_ID's expired lease.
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
})
