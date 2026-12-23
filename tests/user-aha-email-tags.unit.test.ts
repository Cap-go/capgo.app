import { beforeEach, describe, expect, it, vi } from 'vitest'

const {
  bentoState,
  closeClientMock,
  getPgClientMock,
  getUserBentoEventsStateRunMock,
  listUsersByNormalizedEmailsRunMock,
  recordUserAhaEmailPendingAliasesRunMock,
  retireUserLegacyAhaEmailSyncRunMock,
  syncBentoSubscriberTagsMock,
} = vi.hoisted(() => ({
  bentoState: { configured: true },
  closeClientMock: vi.fn(async () => undefined),
  getPgClientMock: vi.fn(async () => ({ id: 'pg' })),
  getUserBentoEventsStateRunMock: vi.fn(async (): Promise<{ email: string | null, onboarding: unknown } | null> => null),
  listUsersByNormalizedEmailsRunMock: vi.fn(async (_pg: unknown, _params: { emails: string[] }): Promise<Array<{ id: string, normalized_email: string, onboarding: unknown }>> => []),
  recordUserAhaEmailPendingAliasesRunMock: vi.fn(async (_pg: unknown, params: { aliases: string[] }): Promise<{ bento_sync: unknown } | null> => ({
    bento_sync: { pending: true, cleanup_emails: params.aliases },
  })),
  retireUserLegacyAhaEmailSyncRunMock: vi.fn(async (_pg: unknown, _params: Record<string, unknown>): Promise<{ id: string } | null> => ({ id: '11111111-1111-4111-8111-111111111111' })),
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
  getUserBentoEventsState: {
    run: getUserBentoEventsStateRunMock,
  },
  listUsersByNormalizedEmails: {
    run: listUsersByNormalizedEmailsRunMock,
  },
  recordUserAhaEmailPendingAliases: {
    run: recordUserAhaEmailPendingAliasesRunMock,
  },
  retireUserLegacyAhaEmailSync: {
    run: retireUserLegacyAhaEmailSyncRunMock,
  },
}))

const {
  AHA_EMAIL_ACTIVE_TAG,
  AHA_EMAIL_REMOVED_TAG,
  hasAhaEmailEligibleIntent,
  syncUserAhaEmailTags,
} = await import('../supabase/functions/_backend/utils/user_aha_email_tags.ts')

const ctx = { get: () => 'req-1' } as any
const USER_ID = '11111111-1111-4111-8111-111111111111'
const OTHER_USER_ID = '22222222-2222-4222-8222-222222222222'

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

function normalize(email: string) {
  return email.trim().toLowerCase()
}

function mockOwnersFromRows(rows: Array<{ id: string, email: string | null, onboarding: unknown }>) {
  listUsersByNormalizedEmailsRunMock.mockImplementation(async (_pg, params) => {
    const wanted = new Set(params.emails)
    return rows
      .filter(row => row.email !== null && wanted.has(normalize(row.email)))
      .map(row => ({
        id: row.id,
        normalized_email: normalize(row.email!),
        onboarding: row.onboarding,
      }))
  })
}

function mockSingleOwner(row: { email: string | null, onboarding: unknown } | null) {
  getUserBentoEventsStateRunMock.mockResolvedValue(row)
  mockOwnersFromRows(row ? [{ id: USER_ID, ...row }] : [])
}

function createStatefulHarness(initialUsers: SimUser[], initialTags: Record<string, string[]> = {}) {
  const users = new Map<string, SimUser>(initialUsers.map(u => [u.id, { ...u, onboarding: structuredClone(u.onboarding) }]))
  const bentoTags = new Map<string, Set<string>>(Object.entries(initialTags).map(([email, tags]) => [normalize(email), new Set(tags)]))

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

  getUserBentoEventsStateRunMock.mockImplementation(async () => {
    const user = users.get(USER_ID)
    if (!user)
      return null
    return { email: user.email, onboarding: structuredClone(user.onboarding) }
  })

  listUsersByNormalizedEmailsRunMock.mockImplementation(async (_pg, params) => {
    const wanted = new Set(params.emails)
    return [...users.values()]
      .filter(u => u.email !== null && wanted.has(normalize(u.email)))
      .map(u => ({
        id: u.id,
        normalized_email: normalize(u.email!),
        onboarding: structuredClone(u.onboarding),
      }))
  })

  recordUserAhaEmailPendingAliasesRunMock.mockImplementation(async (_pg, params: Record<string, unknown>) => {
    const user = users.get(String(params.userId))
    if (!user)
      return null
    const email = normalize(user.email ?? '')
    const eligible = hasAhaEmailEligibleIntent(user.onboarding)
    if (email !== params.expectedEmail || eligible !== params.expectedEligible)
      return null
    const existing = user.onboarding.abtests_bento_sync
    const base: Record<string, unknown> = existing && typeof existing === 'object' && !Array.isArray(existing)
      ? { ...(existing as Record<string, unknown>) }
      : {}
    delete base.retired
    const existingCleanup = Array.isArray(base.cleanup_emails) ? base.cleanup_emails as string[] : []
    const merged = [...new Set([...existingCleanup, ...(params.aliases as string[])].map(normalize))].sort((a, b) => a.localeCompare(b))
    const next = { ...base, pending: true, cleanup_emails: merged }
    user.onboarding = { ...user.onboarding, abtests_bento_sync: next }
    return { bento_sync: structuredClone(next) }
  })

  retireUserLegacyAhaEmailSyncRunMock.mockImplementation(async (_pg, params: Record<string, unknown>) => {
    const user = users.get(String(params.userId))
    if (!user)
      return null
    const email = normalize(user.email ?? '')
    const eligible = hasAhaEmailEligibleIntent(user.onboarding)
    if (email !== params.expectedEmail || eligible !== params.expectedEligible)
      return null
    const nextOnboarding = { ...user.onboarding }
    delete nextOnboarding.abtests_bento_sync
    user.onboarding = nextOnboarding
    return { id: user.id }
  })

  return {
    users,
    bentoTags,
    applyBentoBatch,
    tagsFor: (email: string) => [...(bentoTags.get(normalize(email)) ?? [])].sort((a, b) => a.localeCompare(b)),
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
    getUserBentoEventsStateRunMock.mockResolvedValue(null)
    listUsersByNormalizedEmailsRunMock.mockResolvedValue([])
    recordUserAhaEmailPendingAliasesRunMock.mockImplementation(async (_pg, params) => ({
      bento_sync: { pending: true, cleanup_emails: params.aliases },
    }))
    retireUserLegacyAhaEmailSyncRunMock.mockResolvedValue({ id: USER_ID })
  })

  it('skips DB and Bento calls when Bento is not configured', async () => {
    bentoState.configured = false
    const result = await syncUserAhaEmailTags(ctx, USER_ID, 'user@example.com', { onboarding: { intent: 'ota' } })

    expect(result).toBeUndefined()
    expect(getPgClientMock).not.toHaveBeenCalled()
    expect(syncBentoSubscriberTagsMock).not.toHaveBeenCalled()
  })

  it('adds ab:new_emails and removes ab:no_new_emails on user create with known intent without recording pending aliases', async () => {
    mockSingleOwner({ email: 'User@Example.com', onboarding: { intent: 'ota' } })
    const result = await syncUserAhaEmailTags(ctx, USER_ID, 'User@Example.com', { onboarding: { intent: 'ota' } })

    expect(result).toBe(true)
    expect(getPgClientMock).toHaveBeenCalledWith(ctx, false)
    expect(closeClientMock).toHaveBeenCalledTimes(1)
    expect(recordUserAhaEmailPendingAliasesRunMock).not.toHaveBeenCalled()
    expect(syncBentoSubscriberTagsMock).toHaveBeenCalledWith(ctx, [
      {
        email: 'user@example.com',
        segments: [AHA_EMAIL_ACTIVE_TAG],
        deleteSegments: [AHA_EMAIL_REMOVED_TAG],
      },
    ])
    expect(retireUserLegacyAhaEmailSyncRunMock).not.toHaveBeenCalled()
  })

  it('does nothing on user create with unknown intent without querying Postgres', async () => {
    const result = await syncUserAhaEmailTags(ctx, USER_ID, 'user@example.com', { onboarding: {} })

    expect(result).toBeUndefined()
    expect(getPgClientMock).not.toHaveBeenCalled()
    expect(syncBentoSubscriberTagsMock).not.toHaveBeenCalled()
  })

  it('adds ab:new_emails when intent transitions from unknown to known without recording pending aliases', async () => {
    mockSingleOwner({ email: 'user@example.com', onboarding: { intent: 'both' } })
    const result = await syncUserAhaEmailTags(
      ctx,
      USER_ID,
      'user@example.com',
      { onboarding: { intent: 'both' } },
      { onboarding: {} },
      'user@example.com',
    )

    expect(result).toBe(true)
    expect(recordUserAhaEmailPendingAliasesRunMock).not.toHaveBeenCalled()
    expect(syncBentoSubscriberTagsMock).toHaveBeenCalledWith(ctx, [
      {
        email: 'user@example.com',
        segments: [AHA_EMAIL_ACTIVE_TAG],
        deleteSegments: [AHA_EMAIL_REMOVED_TAG],
      },
    ])
  })

  it('does nothing when intent changes between two known values without email change', async () => {
    const result = await syncUserAhaEmailTags(
      ctx,
      USER_ID,
      'user@example.com',
      { onboarding: { intent: 'builder' } },
      { onboarding: { intent: 'ota' } },
      'user@example.com',
    )

    expect(result).toBeUndefined()
    expect(getPgClientMock).not.toHaveBeenCalled()
    expect(syncBentoSubscriberTagsMock).not.toHaveBeenCalled()
  })

  it('durably records out-of-payload current email, reconciles A->B after B->C, and retires state', async () => {
    const persisted = { pending: true, cleanup_emails: ['c@example.com'] }
    getUserBentoEventsStateRunMock
      .mockResolvedValueOnce({ email: 'c@example.com', onboarding: { intent: 'ota' } })
      .mockResolvedValueOnce({ email: 'c@example.com', onboarding: { intent: 'ota', abtests_bento_sync: persisted } })
    listUsersByNormalizedEmailsRunMock.mockResolvedValue([
      { id: USER_ID, normalized_email: 'c@example.com', onboarding: { intent: 'ota' } },
    ])
    recordUserAhaEmailPendingAliasesRunMock.mockResolvedValueOnce({ bento_sync: persisted })

    const result = await syncUserAhaEmailTags(
      ctx,
      USER_ID,
      'b@example.com',
      { onboarding: { intent: 'ota' } },
      { onboarding: { intent: 'ota' } },
      'a@example.com',
    )

    expect(result).toBe(true)
    expect(recordUserAhaEmailPendingAliasesRunMock).toHaveBeenCalledWith(expect.anything(), {
      userId: USER_ID,
      expectedEmail: 'c@example.com',
      expectedEligible: true,
      aliases: ['c@example.com'],
    })
    expect(syncBentoSubscriberTagsMock).toHaveBeenCalledWith(ctx, [
      {
        email: 'c@example.com',
        segments: [AHA_EMAIL_ACTIVE_TAG],
        deleteSegments: [AHA_EMAIL_REMOVED_TAG],
      },
      {
        email: 'a@example.com',
        segments: [],
        deleteSegments: [AHA_EMAIL_ACTIVE_TAG, AHA_EMAIL_REMOVED_TAG],
      },
      {
        email: 'b@example.com',
        segments: [],
        deleteSegments: [AHA_EMAIL_ACTIVE_TAG, AHA_EMAIL_REMOVED_TAG],
      },
    ])
    expect(retireUserLegacyAhaEmailSyncRunMock).toHaveBeenCalledWith(expect.anything(), {
      userId: USER_ID,
      expectedEmail: 'c@example.com',
      expectedEligible: true,
      hasExpectedBentoSync: true,
      expectedBentoSync: persisted,
    })
  })

  it('does not restore ab:new_emails when a delayed unknown->ota retry runs after revocation', async () => {
    mockSingleOwner({ email: 'user@example.com', onboarding: { intent: 'unknown' } })

    const result = await syncUserAhaEmailTags(
      ctx,
      USER_ID,
      'user@example.com',
      { onboarding: { intent: 'ota' } },
      { onboarding: {} },
      'user@example.com',
    )

    expect(result).toBe(true)
    expect(recordUserAhaEmailPendingAliasesRunMock).not.toHaveBeenCalled()
    expect(syncBentoSubscriberTagsMock).toHaveBeenCalledWith(ctx, [
      {
        email: 'user@example.com',
        segments: [],
        deleteSegments: [AHA_EMAIL_ACTIVE_TAG, AHA_EMAIL_REMOVED_TAG],
      },
    ])
  })

  it('reconciles again when intent is revoked while the Bento request is in flight', async () => {
    getUserBentoEventsStateRunMock
      .mockResolvedValueOnce({ email: 'user@example.com', onboarding: { intent: 'ota' } })
      .mockResolvedValueOnce({ email: 'user@example.com', onboarding: { intent: 'unknown' } })
      .mockResolvedValueOnce({ email: 'user@example.com', onboarding: { intent: 'unknown' } })
    listUsersByNormalizedEmailsRunMock
      .mockResolvedValueOnce([{ id: USER_ID, normalized_email: 'user@example.com', onboarding: { intent: 'ota' } }])
      .mockResolvedValueOnce([{ id: USER_ID, normalized_email: 'user@example.com', onboarding: { intent: 'unknown' } }])
      .mockResolvedValueOnce([{ id: USER_ID, normalized_email: 'user@example.com', onboarding: { intent: 'unknown' } }])

    const result = await syncUserAhaEmailTags(
      ctx,
      USER_ID,
      'user@example.com',
      { onboarding: { intent: 'ota' } },
      { onboarding: {} },
      'user@example.com',
    )

    expect(result).toBe(true)
    expect(syncBentoSubscriberTagsMock).toHaveBeenCalledTimes(2)
    expect(syncBentoSubscriberTagsMock).toHaveBeenNthCalledWith(1, ctx, [
      {
        email: 'user@example.com',
        segments: [AHA_EMAIL_ACTIVE_TAG],
        deleteSegments: [AHA_EMAIL_REMOVED_TAG],
      },
    ])
    expect(syncBentoSubscriberTagsMock).toHaveBeenNthCalledWith(2, ctx, [
      {
        email: 'user@example.com',
        segments: [],
        deleteSegments: [AHA_EMAIL_ACTIVE_TAG, AHA_EMAIL_REMOVED_TAG],
      },
    ])
  })

  it('reconciles again, records out-of-payload email c, and retires state when email changes in flight', async () => {
    const persisted = { pending: true, cleanup_emails: ['c@example.com'] }
    getUserBentoEventsStateRunMock
      .mockResolvedValueOnce({ email: 'b@example.com', onboarding: { intent: 'ota' } })
      .mockResolvedValueOnce({ email: 'c@example.com', onboarding: { intent: 'ota' } })
      .mockResolvedValueOnce({ email: 'c@example.com', onboarding: { intent: 'ota', abtests_bento_sync: persisted } })
    listUsersByNormalizedEmailsRunMock
      .mockResolvedValueOnce([{ id: USER_ID, normalized_email: 'b@example.com', onboarding: { intent: 'ota' } }])
      .mockResolvedValueOnce([{ id: USER_ID, normalized_email: 'c@example.com', onboarding: { intent: 'ota' } }])
      .mockResolvedValueOnce([{ id: USER_ID, normalized_email: 'c@example.com', onboarding: { intent: 'ota', abtests_bento_sync: persisted } }])
    recordUserAhaEmailPendingAliasesRunMock.mockResolvedValueOnce({ bento_sync: persisted })

    const result = await syncUserAhaEmailTags(
      ctx,
      USER_ID,
      'b@example.com',
      { onboarding: { intent: 'ota' } },
      { onboarding: { intent: 'ota' } },
      'a@example.com',
    )

    expect(result).toBe(true)
    expect(recordUserAhaEmailPendingAliasesRunMock).toHaveBeenCalledTimes(1)
    expect(syncBentoSubscriberTagsMock).toHaveBeenCalledTimes(2)
    expect(syncBentoSubscriberTagsMock).toHaveBeenNthCalledWith(2, ctx, [
      {
        email: 'c@example.com',
        segments: [AHA_EMAIL_ACTIVE_TAG],
        deleteSegments: [AHA_EMAIL_REMOVED_TAG],
      },
      {
        email: 'a@example.com',
        segments: [],
        deleteSegments: [AHA_EMAIL_ACTIVE_TAG, AHA_EMAIL_REMOVED_TAG],
      },
      {
        email: 'b@example.com',
        segments: [],
        deleteSegments: [AHA_EMAIL_ACTIVE_TAG, AHA_EMAIL_REMOVED_TAG],
      },
    ])
    expect(retireUserLegacyAhaEmailSyncRunMock).toHaveBeenCalledTimes(1)
  })

  it('strips both legacy tags from snapshot emails when the user row has been deleted', async () => {
    mockSingleOwner(null)

    const result = await syncUserAhaEmailTags(
      ctx,
      USER_ID,
      'new@example.com',
      { onboarding: { intent: 'ota' } },
      { onboarding: { intent: 'ota' } },
      'old@example.com',
    )

    expect(result).toBe(true)
    expect(recordUserAhaEmailPendingAliasesRunMock).not.toHaveBeenCalled()
    expect(syncBentoSubscriberTagsMock).toHaveBeenCalledWith(ctx, [
      {
        email: 'old@example.com',
        segments: [],
        deleteSegments: [AHA_EMAIL_ACTIVE_TAG, AHA_EMAIL_REMOVED_TAG],
      },
      {
        email: 'new@example.com',
        segments: [],
        deleteSegments: [AHA_EMAIL_ACTIVE_TAG, AHA_EMAIL_REMOVED_TAG],
      },
    ])
  })

  it('does nothing for unrelated updates with unknown intent', async () => {
    const result = await syncUserAhaEmailTags(
      ctx,
      USER_ID,
      'new@example.com',
      { onboarding: {} },
      { onboarding: {} },
      'old@example.com',
    )

    expect(result).toBeUndefined()
    expect(getPgClientMock).not.toHaveBeenCalled()
    expect(syncBentoSubscriberTagsMock).not.toHaveBeenCalled()
  })

  it('tags current email, cleans pending legacy cleanup_emails, and retires abtests_bento_sync on unrelated update', async () => {
    const legacySync = {
      pending: true,
      email: 'b@example.com',
      cleanup_emails: ['A@Example.com'],
    }
    const onboarding = { intent: 'ota', abtests_bento_sync: legacySync }
    mockSingleOwner({ email: 'b@example.com', onboarding })

    const result = await syncUserAhaEmailTags(
      ctx,
      USER_ID,
      'b@example.com',
      { onboarding },
      { onboarding },
      'b@example.com',
    )

    expect(result).toBe(true)
    expect(recordUserAhaEmailPendingAliasesRunMock).not.toHaveBeenCalled()
    expect(syncBentoSubscriberTagsMock).toHaveBeenCalledWith(ctx, [
      {
        email: 'b@example.com',
        segments: [AHA_EMAIL_ACTIVE_TAG],
        deleteSegments: [AHA_EMAIL_REMOVED_TAG],
      },
      {
        email: 'a@example.com',
        segments: [],
        deleteSegments: [AHA_EMAIL_ACTIVE_TAG, AHA_EMAIL_REMOVED_TAG],
      },
    ])
    expect(retireUserLegacyAhaEmailSyncRunMock).toHaveBeenCalledWith(expect.anything(), {
      userId: USER_ID,
      expectedEmail: 'b@example.com',
      expectedEligible: true,
      hasExpectedBentoSync: true,
      expectedBentoSync: legacySync,
    })
  })

  it('detects saved-email drift even when pending is false, cleans the old address, and retires abtests_bento_sync', async () => {
    const legacySync = {
      pending: false,
      email: 'a@example.com',
      cleanup_emails: [],
    }
    const onboarding = { intent: 'ota', abtests_bento_sync: legacySync }
    mockSingleOwner({ email: 'b@example.com', onboarding })

    const result = await syncUserAhaEmailTags(
      ctx,
      USER_ID,
      'b@example.com',
      { onboarding },
      { onboarding },
      'b@example.com',
    )

    expect(result).toBe(true)
    expect(recordUserAhaEmailPendingAliasesRunMock).not.toHaveBeenCalled()
    expect(syncBentoSubscriberTagsMock).toHaveBeenCalledWith(ctx, [
      {
        email: 'b@example.com',
        segments: [AHA_EMAIL_ACTIVE_TAG],
        deleteSegments: [AHA_EMAIL_REMOVED_TAG],
      },
      {
        email: 'a@example.com',
        segments: [],
        deleteSegments: [AHA_EMAIL_ACTIVE_TAG, AHA_EMAIL_REMOVED_TAG],
      },
    ])
    expect(retireUserLegacyAhaEmailSyncRunMock).toHaveBeenCalledWith(expect.anything(), {
      userId: USER_ID,
      expectedEmail: 'b@example.com',
      expectedEligible: true,
      hasExpectedBentoSync: true,
      expectedBentoSync: legacySync,
    })
  })

  it('reconciles and retires legacy non-A new_emails branch, and skips subsequent updates after retirement', async () => {
    const onboarding = { intent: 'ota', abtests: { new_emails: { branch: 'C' } } }
    mockSingleOwner({ email: 'user@example.com', onboarding })

    const firstResult = await syncUserAhaEmailTags(
      ctx,
      USER_ID,
      'user@example.com',
      { onboarding },
      { onboarding },
      'user@example.com',
    )

    expect(firstResult).toBe(true)
    expect(syncBentoSubscriberTagsMock).toHaveBeenCalledWith(ctx, [
      {
        email: 'user@example.com',
        segments: [AHA_EMAIL_ACTIVE_TAG],
        deleteSegments: [AHA_EMAIL_REMOVED_TAG],
      },
    ])
    expect(retireUserLegacyAhaEmailSyncRunMock).toHaveBeenCalledWith(expect.anything(), {
      userId: USER_ID,
      expectedEmail: 'user@example.com',
      expectedEligible: true,
      hasExpectedBentoSync: false,
      expectedBentoSync: undefined,
    })

    vi.clearAllMocks()
    const retiredOnboarding = {
      intent: 'ota',
      abtests: { new_emails: { branch: 'C' } },
      abtests_bento_sync: { retired: true },
    }
    const secondResult = await syncUserAhaEmailTags(
      ctx,
      USER_ID,
      'user@example.com',
      { onboarding: retiredOnboarding },
      { onboarding },
      'user@example.com',
    )

    expect(secondResult).toBeUndefined()
    expect(getPgClientMock).not.toHaveBeenCalled()
    expect(syncBentoSubscriberTagsMock).not.toHaveBeenCalled()
    expect(retireUserLegacyAhaEmailSyncRunMock).not.toHaveBeenCalled()
  })

  it('does not retire legacy sync state when Bento rejects the tag batch', async () => {
    const legacySync = { pending: true, email: 'user@example.com', cleanup_emails: ['old@example.com'] }
    const onboarding = { intent: 'publish', abtests_bento_sync: legacySync }
    mockSingleOwner({ email: 'user@example.com', onboarding })
    syncBentoSubscriberTagsMock.mockResolvedValueOnce(false)

    const result = await syncUserAhaEmailTags(
      ctx,
      USER_ID,
      'user@example.com',
      { onboarding },
      { onboarding: {} },
      'user@example.com',
    )

    expect(result).toBe(false)
    expect(retireUserLegacyAhaEmailSyncRunMock).not.toHaveBeenCalled()
    expect(closeClientMock).toHaveBeenCalledTimes(1)
  })

  it('idempotently keeps ab:new_emails on an old address acquired by another eligible user before a stale retry', async () => {
    getUserBentoEventsStateRunMock.mockResolvedValue({ email: 'b@example.com', onboarding: { intent: 'ota' } })
    mockOwnersFromRows([
      { id: USER_ID, email: 'b@example.com', onboarding: { intent: 'ota' } },
      { id: OTHER_USER_ID, email: 'a@example.com', onboarding: { intent: 'builder' } },
    ])

    const result = await syncUserAhaEmailTags(
      ctx,
      USER_ID,
      'b@example.com',
      { onboarding: { intent: 'ota' } },
      { onboarding: { intent: 'ota' } },
      'a@example.com',
    )

    expect(result).toBe(true)
    expect(syncBentoSubscriberTagsMock).toHaveBeenCalledWith(ctx, [
      {
        email: 'b@example.com',
        segments: [AHA_EMAIL_ACTIVE_TAG],
        deleteSegments: [AHA_EMAIL_REMOVED_TAG],
      },
      {
        email: 'a@example.com',
        segments: [AHA_EMAIL_ACTIVE_TAG],
        deleteSegments: [AHA_EMAIL_REMOVED_TAG],
      },
    ])
  })

  it('idempotently keeps ab:new_emails owned by another eligible user when the original user row is deleted', async () => {
    getUserBentoEventsStateRunMock.mockResolvedValue(null)
    mockOwnersFromRows([
      { id: OTHER_USER_ID, email: 'old@example.com', onboarding: { intent: 'both' } },
    ])

    const result = await syncUserAhaEmailTags(
      ctx,
      USER_ID,
      'new@example.com',
      { onboarding: { intent: 'ota' } },
      { onboarding: { intent: 'ota' } },
      'old@example.com',
    )

    expect(result).toBe(true)
    expect(syncBentoSubscriberTagsMock).toHaveBeenCalledWith(ctx, [
      {
        email: 'old@example.com',
        segments: [AHA_EMAIL_ACTIVE_TAG],
        deleteSegments: [AHA_EMAIL_REMOVED_TAG],
      },
      {
        email: 'new@example.com',
        segments: [],
        deleteSegments: [AHA_EMAIL_ACTIVE_TAG, AHA_EMAIL_REMOVED_TAG],
      },
    ])
  })

  it('restores ab:new_emails on a fresh webhook replay after a failed in-flight restore batch', async () => {
    getUserBentoEventsStateRunMock.mockResolvedValue({ email: 'b@example.com', onboarding: { intent: 'ota' } })
    listUsersByNormalizedEmailsRunMock
      .mockResolvedValueOnce([{ id: USER_ID, normalized_email: 'b@example.com', onboarding: { intent: 'ota' } }])
      .mockResolvedValueOnce([
        { id: USER_ID, normalized_email: 'b@example.com', onboarding: { intent: 'ota' } },
        { id: OTHER_USER_ID, normalized_email: 'a@example.com', onboarding: { intent: 'ota' } },
      ])
      .mockResolvedValueOnce([
        { id: USER_ID, normalized_email: 'b@example.com', onboarding: { intent: 'ota' } },
        { id: OTHER_USER_ID, normalized_email: 'a@example.com', onboarding: { intent: 'ota' } },
      ])
      .mockResolvedValueOnce([
        { id: USER_ID, normalized_email: 'b@example.com', onboarding: { intent: 'ota' } },
        { id: OTHER_USER_ID, normalized_email: 'a@example.com', onboarding: { intent: 'ota' } },
      ])
    syncBentoSubscriberTagsMock
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true)

    const firstAttempt = await syncUserAhaEmailTags(
      ctx,
      USER_ID,
      'b@example.com',
      { onboarding: { intent: 'ota' } },
      { onboarding: { intent: 'ota' } },
      'a@example.com',
    )
    expect(firstAttempt).toBe(false)
    expect(syncBentoSubscriberTagsMock).toHaveBeenCalledTimes(2)

    const replayAttempt = await syncUserAhaEmailTags(
      ctx,
      USER_ID,
      'b@example.com',
      { onboarding: { intent: 'ota' } },
      { onboarding: { intent: 'ota' } },
      'a@example.com',
    )
    expect(replayAttempt).toBe(true)
    expect(syncBentoSubscriberTagsMock).toHaveBeenCalledTimes(3)
    expect(syncBentoSubscriberTagsMock).toHaveBeenNthCalledWith(3, ctx, [
      {
        email: 'b@example.com',
        segments: [AHA_EMAIL_ACTIVE_TAG],
        deleteSegments: [AHA_EMAIL_REMOVED_TAG],
      },
      {
        email: 'a@example.com',
        segments: [AHA_EMAIL_ACTIVE_TAG],
        deleteSegments: [AHA_EMAIL_REMOVED_TAG],
      },
    ])
  })

  it('restores ab:new_emails on a fresh webhook replay after a post-delivery DB read failure', async () => {
    getUserBentoEventsStateRunMock
      .mockResolvedValueOnce({ email: 'b@example.com', onboarding: { intent: 'ota' } })
      .mockRejectedValueOnce(new Error('transient primary DB read failure'))
      .mockResolvedValueOnce({ email: 'b@example.com', onboarding: { intent: 'ota' } })
      .mockResolvedValueOnce({ email: 'b@example.com', onboarding: { intent: 'ota' } })
    listUsersByNormalizedEmailsRunMock
      .mockResolvedValueOnce([{ id: USER_ID, normalized_email: 'b@example.com', onboarding: { intent: 'ota' } }])
      .mockResolvedValueOnce([
        { id: USER_ID, normalized_email: 'b@example.com', onboarding: { intent: 'ota' } },
        { id: OTHER_USER_ID, normalized_email: 'a@example.com', onboarding: { intent: 'ota' } },
      ])
      .mockResolvedValueOnce([
        { id: USER_ID, normalized_email: 'b@example.com', onboarding: { intent: 'ota' } },
        { id: OTHER_USER_ID, normalized_email: 'a@example.com', onboarding: { intent: 'ota' } },
      ])

    await expect(syncUserAhaEmailTags(
      ctx,
      USER_ID,
      'b@example.com',
      { onboarding: { intent: 'ota' } },
      { onboarding: { intent: 'ota' } },
      'a@example.com',
    )).rejects.toThrow('transient primary DB read failure')
    expect(syncBentoSubscriberTagsMock).toHaveBeenCalledTimes(1)

    const replayAttempt = await syncUserAhaEmailTags(
      ctx,
      USER_ID,
      'b@example.com',
      { onboarding: { intent: 'ota' } },
      { onboarding: { intent: 'ota' } },
      'a@example.com',
    )
    expect(replayAttempt).toBe(true)
    expect(syncBentoSubscriberTagsMock).toHaveBeenCalledTimes(2)
    expect(syncBentoSubscriberTagsMock).toHaveBeenNthCalledWith(2, ctx, [
      {
        email: 'b@example.com',
        segments: [AHA_EMAIL_ACTIVE_TAG],
        deleteSegments: [AHA_EMAIL_REMOVED_TAG],
      },
      {
        email: 'a@example.com',
        segments: [AHA_EMAIL_ACTIVE_TAG],
        deleteSegments: [AHA_EMAIL_REMOVED_TAG],
      },
    ])
  })

  it.each(['post_read_throws', 'restore_rejected'] as const)(
    'recovers an out-of-payload alias B across replay on delayed revocation (%s)',
    async (failureMode) => {
      const harness = createStatefulHarness(
        [{ id: USER_ID, email: 'b@example.com', onboarding: { intent: 'unknown' } }],
        { 'b@example.com': [AHA_EMAIL_ACTIVE_TAG] },
      )
      let deliveryCount = 0
      syncBentoSubscriberTagsMock.mockImplementation(async (_c, updates) => {
        deliveryCount += 1
        if (deliveryCount === 1) {
          // While pass 1 deletes B, user 1 moves B -> C and eligible user 2 claims B (tagged by its own sync).
          harness.users.get(USER_ID)!.email = 'c@example.com'
          harness.users.set(OTHER_USER_ID, { id: OTHER_USER_ID, email: 'b@example.com', onboarding: { intent: 'ota' } })
          harness.bentoTags.set('b@example.com', new Set([AHA_EMAIL_ACTIVE_TAG]))
          harness.applyBentoBatch(updates as SimUpdate[])
          expect(harness.tagsFor('b@example.com')).toEqual([])
          if (failureMode === 'post_read_throws') {
            getUserBentoEventsStateRunMock.mockRejectedValueOnce(new Error('primary read failed after delivery'))
          }
          return true
        }
        if (failureMode === 'restore_rejected' && deliveryCount === 2)
          return false
        harness.applyBentoBatch(updates as SimUpdate[])
        return true
      })

      if (failureMode === 'post_read_throws') {
        await expect(syncUserAhaEmailTags(
          ctx,
          USER_ID,
          'a@example.com',
          { onboarding: { intent: 'unknown' } },
          { onboarding: { intent: 'ota' } },
          'a@example.com',
        )).rejects.toThrow('primary read failed after delivery')
      }
      else {
        const firstAttempt = await syncUserAhaEmailTags(
          ctx,
          USER_ID,
          'a@example.com',
          { onboarding: { intent: 'unknown' } },
          { onboarding: { intent: 'ota' } },
          'a@example.com',
        )
        expect(firstAttempt).toBe(false)
      }

      // Replay the original webhook containing only A: B must be recovered from abtests_bento_sync.
      expect(harness.users.get(USER_ID)?.onboarding.abtests_bento_sync).toEqual({
        pending: true,
        cleanup_emails: failureMode === 'post_read_throws'
          ? ['b@example.com']
          : ['b@example.com', 'c@example.com'],
      })

      const replay = await syncUserAhaEmailTags(
        ctx,
        USER_ID,
        'a@example.com',
        { onboarding: { intent: 'unknown' } },
        { onboarding: { intent: 'ota' } },
        'a@example.com',
      )
      expect(replay).toBe(true)
      expect(harness.tagsFor('b@example.com')).toEqual([AHA_EMAIL_ACTIVE_TAG])
      expect(harness.tagsFor('a@example.com')).toEqual([])
      expect(harness.tagsFor('c@example.com')).toEqual([])
      expect(harness.users.get(USER_ID)?.onboarding.abtests_bento_sync).toBeUndefined()
    },
  )

  it.each(['post_read_throws', 'cleanup_rejected'] as const)(
    'recovers an out-of-payload alias B across replay on delayed enrollment (%s)',
    async (failureMode) => {
      const harness = createStatefulHarness(
        [{ id: USER_ID, email: 'b@example.com', onboarding: { intent: 'ota' } }],
        { 'b@example.com': [] },
      )
      let deliveryCount = 0
      syncBentoSubscriberTagsMock.mockImplementation(async (_c, updates) => {
        deliveryCount += 1
        if (deliveryCount === 1) {
          // While delayed enrollment adds B, user 1 moves B -> C and newer B->C sync already stripped B.
          harness.users.get(USER_ID)!.email = 'c@example.com'
          harness.bentoTags.set('b@example.com', new Set())
          harness.bentoTags.set('c@example.com', new Set([AHA_EMAIL_ACTIVE_TAG]))
          harness.applyBentoBatch(updates as SimUpdate[])
          expect(harness.tagsFor('b@example.com')).toEqual([AHA_EMAIL_ACTIVE_TAG])
          if (failureMode === 'post_read_throws') {
            getUserBentoEventsStateRunMock.mockRejectedValueOnce(new Error('primary read failed after delivery'))
          }
          return true
        }
        if (failureMode === 'cleanup_rejected' && deliveryCount === 2)
          return false
        harness.applyBentoBatch(updates as SimUpdate[])
        return true
      })

      if (failureMode === 'post_read_throws') {
        await expect(syncUserAhaEmailTags(
          ctx,
          USER_ID,
          'a@example.com',
          { onboarding: { intent: 'ota' } },
          { onboarding: {} },
          'a@example.com',
        )).rejects.toThrow('primary read failed after delivery')
      }
      else {
        const firstAttempt = await syncUserAhaEmailTags(
          ctx,
          USER_ID,
          'a@example.com',
          { onboarding: { intent: 'ota' } },
          { onboarding: {} },
          'a@example.com',
        )
        expect(firstAttempt).toBe(false)
      }

      const replay = await syncUserAhaEmailTags(
        ctx,
        USER_ID,
        'a@example.com',
        { onboarding: { intent: 'ota' } },
        { onboarding: {} },
        'a@example.com',
      )
      expect(replay).toBe(true)
      expect(harness.tagsFor('b@example.com')).toEqual([])
      expect(harness.tagsFor('a@example.com')).toEqual([])
      expect(harness.tagsFor('c@example.com')).toEqual([AHA_EMAIL_ACTIVE_TAG])
      expect(harness.users.get(USER_ID)?.onboarding.abtests_bento_sync).toBeUndefined()
    },
  )

  it('skips Bento delivery when recording out-of-payload alias hits a CAS miss, then persists and reconciles the newer email', async () => {
    const harness = createStatefulHarness([{ id: USER_ID, email: 'b@example.com', onboarding: { intent: 'ota' } }])
    let recordCalls = 0
    const origRecord = recordUserAhaEmailPendingAliasesRunMock.getMockImplementation()!
    recordUserAhaEmailPendingAliasesRunMock.mockImplementation(async (pg, params) => {
      recordCalls += 1
      if (recordCalls === 1) {
        // User moves B -> C right before recording B.
        harness.users.get(USER_ID)!.email = 'c@example.com'
      }
      return origRecord(pg, params)
    })
    syncBentoSubscriberTagsMock.mockImplementation(async (_c, updates) => {
      harness.applyBentoBatch(updates as SimUpdate[])
      return true
    })

    const result = await syncUserAhaEmailTags(
      ctx,
      USER_ID,
      'a@example.com',
      { onboarding: { intent: 'ota' } },
      { onboarding: {} },
      'a@example.com',
    )

    expect(result).toBe(true)
    expect(recordCalls).toBe(2)
    expect(syncBentoSubscriberTagsMock).toHaveBeenCalledTimes(1)
    expect(harness.tagsFor('c@example.com')).toEqual([AHA_EMAIL_ACTIVE_TAG])
    expect(harness.tagsFor('a@example.com')).toEqual([])
    expect(harness.tagsFor('b@example.com')).toEqual([])
    expect(harness.users.get(USER_ID)?.onboarding.abtests_bento_sync).toBeUndefined()
  })

  it('returns true without re-sending when a concurrent worker already retired identical legacy state', async () => {
    const legacySync = { pending: true, email: 'user@example.com', cleanup_emails: [] }
    const before = { intent: 'ota', abtests_bento_sync: legacySync }
    const retired = { intent: 'ota' }
    getUserBentoEventsStateRunMock
      .mockResolvedValueOnce({ email: 'user@example.com', onboarding: before })
      .mockResolvedValueOnce({ email: 'user@example.com', onboarding: before })
      .mockResolvedValueOnce({ email: 'user@example.com', onboarding: retired })
    listUsersByNormalizedEmailsRunMock
      .mockResolvedValueOnce([{ id: USER_ID, normalized_email: 'user@example.com', onboarding: before }])
      .mockResolvedValueOnce([{ id: USER_ID, normalized_email: 'user@example.com', onboarding: before }])
      .mockResolvedValueOnce([{ id: USER_ID, normalized_email: 'user@example.com', onboarding: retired }])
    retireUserLegacyAhaEmailSyncRunMock.mockResolvedValueOnce(null)

    const result = await syncUserAhaEmailTags(
      ctx,
      USER_ID,
      'user@example.com',
      { onboarding: before },
      { onboarding: before },
      'user@example.com',
    )

    expect(result).toBe(true)
    expect(syncBentoSubscriberTagsMock).toHaveBeenCalledTimes(1)
    expect(retireUserLegacyAhaEmailSyncRunMock).toHaveBeenCalledTimes(1)
  })

  it('runs another reconciliation pass when email or intent changes before retirement succeeds', async () => {
    const legacySync = { pending: true, email: 'a@example.com', cleanup_emails: [] }
    const before = { intent: 'ota', abtests_bento_sync: legacySync }
    const changed = { intent: 'unknown', abtests_bento_sync: legacySync }
    getUserBentoEventsStateRunMock
      .mockResolvedValueOnce({ email: 'a@example.com', onboarding: before })
      .mockResolvedValueOnce({ email: 'a@example.com', onboarding: before })
      .mockResolvedValueOnce({ email: 'a@example.com', onboarding: changed })
      .mockResolvedValueOnce({ email: 'a@example.com', onboarding: changed })
    listUsersByNormalizedEmailsRunMock
      .mockResolvedValueOnce([{ id: USER_ID, normalized_email: 'a@example.com', onboarding: before }])
      .mockResolvedValueOnce([{ id: USER_ID, normalized_email: 'a@example.com', onboarding: before }])
      .mockResolvedValueOnce([{ id: USER_ID, normalized_email: 'a@example.com', onboarding: changed }])
      .mockResolvedValueOnce([{ id: USER_ID, normalized_email: 'a@example.com', onboarding: changed }])
    retireUserLegacyAhaEmailSyncRunMock
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id: USER_ID })

    const result = await syncUserAhaEmailTags(
      ctx,
      USER_ID,
      'a@example.com',
      { onboarding: before },
      { onboarding: before },
      'a@example.com',
    )

    expect(result).toBe(true)
    expect(syncBentoSubscriberTagsMock).toHaveBeenCalledTimes(2)
    expect(syncBentoSubscriberTagsMock).toHaveBeenNthCalledWith(2, ctx, [
      {
        email: 'a@example.com',
        segments: [],
        deleteSegments: [AHA_EMAIL_ACTIVE_TAG, AHA_EMAIL_REMOVED_TAG],
      },
    ])
    expect(retireUserLegacyAhaEmailSyncRunMock).toHaveBeenCalledTimes(2)
  })
})
