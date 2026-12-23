import { beforeEach, describe, expect, it, vi } from 'vitest'

const {
  bentoState,
  closeClientMock,
  getPgClientMock,
  getUserBentoEventsStateRunMock,
  listUsersByNormalizedEmailsRunMock,
  retireUserLegacyAhaEmailSyncRunMock,
  syncBentoSubscriberTagsMock,
} = vi.hoisted(() => ({
  bentoState: { configured: true },
  closeClientMock: vi.fn(async () => undefined),
  getPgClientMock: vi.fn(async () => ({ id: 'pg' })),
  getUserBentoEventsStateRunMock: vi.fn(async (): Promise<{ email: string | null, onboarding: unknown } | null> => null),
  listUsersByNormalizedEmailsRunMock: vi.fn(async (_pg: unknown, _params: { emails: string[] }): Promise<Array<{ id: string, normalized_email: string, onboarding: unknown }>> => []),
  retireUserLegacyAhaEmailSyncRunMock: vi.fn(async (_pg: unknown, _params: Record<string, unknown>): Promise<{ id: string } | null> => ({ id: '11111111-1111-4111-8111-111111111111' })),
  syncBentoSubscriberTagsMock: vi.fn(async () => true as boolean | undefined),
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

function mockOwnersFromRows(rows: Array<{ id: string, email: string | null, onboarding: unknown }>) {
  listUsersByNormalizedEmailsRunMock.mockImplementation(async (_pg, params) => {
    const wanted = new Set(params.emails)
    return rows
      .filter(row => row.email !== null && wanted.has(row.email.trim().toLowerCase()))
      .map(row => ({
        id: row.id,
        normalized_email: row.email!.trim().toLowerCase(),
        onboarding: row.onboarding,
      }))
  })
}

function mockSingleOwner(row: { email: string | null, onboarding: unknown } | null) {
  getUserBentoEventsStateRunMock.mockResolvedValue(row)
  mockOwnersFromRows(row ? [{ id: USER_ID, ...row }] : [])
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
    retireUserLegacyAhaEmailSyncRunMock.mockResolvedValue({ id: USER_ID })
  })

  it('skips DB and Bento calls when Bento is not configured', async () => {
    bentoState.configured = false
    const result = await syncUserAhaEmailTags(ctx, USER_ID, 'user@example.com', { onboarding: { intent: 'ota' } })

    expect(result).toBeUndefined()
    expect(getPgClientMock).not.toHaveBeenCalled()
    expect(syncBentoSubscriberTagsMock).not.toHaveBeenCalled()
  })

  it('adds ab:new_emails and removes ab:no_new_emails on user create with known intent', async () => {
    mockSingleOwner({ email: 'User@Example.com', onboarding: { intent: 'ota' } })
    const result = await syncUserAhaEmailTags(ctx, USER_ID, 'User@Example.com', { onboarding: { intent: 'ota' } })

    expect(result).toBe(true)
    expect(getPgClientMock).toHaveBeenCalledWith(ctx, false)
    expect(closeClientMock).toHaveBeenCalledTimes(1)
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

  it('adds ab:new_emails when intent transitions from unknown to known', async () => {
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

  it('tags the current email and strips both legacy tags from obsolete emails on out-of-order retry (A->B after B->C)', async () => {
    mockSingleOwner({ email: 'c@example.com', onboarding: { intent: 'ota' } })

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

  it('reconciles again and cleans up the previous address when email changes in flight', async () => {
    getUserBentoEventsStateRunMock
      .mockResolvedValueOnce({ email: 'b@example.com', onboarding: { intent: 'ota' } })
      .mockResolvedValueOnce({ email: 'c@example.com', onboarding: { intent: 'ota' } })
      .mockResolvedValueOnce({ email: 'c@example.com', onboarding: { intent: 'ota' } })
    listUsersByNormalizedEmailsRunMock
      .mockResolvedValueOnce([{ id: USER_ID, normalized_email: 'b@example.com', onboarding: { intent: 'ota' } }])
      .mockResolvedValueOnce([{ id: USER_ID, normalized_email: 'c@example.com', onboarding: { intent: 'ota' } }])
      .mockResolvedValueOnce([{ id: USER_ID, normalized_email: 'c@example.com', onboarding: { intent: 'ota' } }])

    const result = await syncUserAhaEmailTags(
      ctx,
      USER_ID,
      'b@example.com',
      { onboarding: { intent: 'ota' } },
      { onboarding: { intent: 'ota' } },
      'a@example.com',
    )

    expect(result).toBe(true)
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

  it('restores ab:new_emails if another eligible user acquires the old address while Bento deletion is in flight', async () => {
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

    const result = await syncUserAhaEmailTags(
      ctx,
      USER_ID,
      'b@example.com',
      { onboarding: { intent: 'ota' } },
      { onboarding: { intent: 'ota' } },
      'a@example.com',
    )

    expect(result).toBe(true)
    expect(syncBentoSubscriberTagsMock).toHaveBeenCalledTimes(2)
    expect(syncBentoSubscriberTagsMock).toHaveBeenNthCalledWith(1, ctx, [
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
