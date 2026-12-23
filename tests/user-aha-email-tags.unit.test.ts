import { beforeEach, describe, expect, it, vi } from 'vitest'

const {
  bentoState,
  closeClientMock,
  getPgClientMock,
  getUserBentoEventsStateRunMock,
  syncBentoSubscriberTagsMock,
} = vi.hoisted(() => ({
  bentoState: { configured: true },
  closeClientMock: vi.fn(async () => undefined),
  getPgClientMock: vi.fn(async () => ({ id: 'pg' })),
  getUserBentoEventsStateRunMock: vi.fn(async (): Promise<{ email: string | null, onboarding: unknown } | null> => null),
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
}))

const {
  AHA_EMAIL_ACTIVE_TAG,
  AHA_EMAIL_REMOVED_TAG,
  hasAhaEmailEligibleIntent,
  syncUserAhaEmailTags,
} = await import('../supabase/functions/_backend/utils/user_aha_email_tags.ts')

const ctx = { get: () => 'req-1' } as any
const USER_ID = '11111111-1111-4111-8111-111111111111'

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
  })

  it('skips DB and Bento calls when Bento is not configured', async () => {
    bentoState.configured = false
    const result = await syncUserAhaEmailTags(ctx, USER_ID, 'user@example.com', { onboarding: { intent: 'ota' } })

    expect(result).toBeUndefined()
    expect(getPgClientMock).not.toHaveBeenCalled()
    expect(syncBentoSubscriberTagsMock).not.toHaveBeenCalled()
  })

  it('adds ab:new_emails and removes ab:no_new_emails on user create with known intent', async () => {
    getUserBentoEventsStateRunMock.mockResolvedValue({ email: 'User@Example.com', onboarding: { intent: 'ota' } })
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
  })

  it('does nothing on user create with unknown intent without querying Postgres', async () => {
    const result = await syncUserAhaEmailTags(ctx, USER_ID, 'user@example.com', { onboarding: {} })

    expect(result).toBeUndefined()
    expect(getPgClientMock).not.toHaveBeenCalled()
    expect(syncBentoSubscriberTagsMock).not.toHaveBeenCalled()
  })

  it('adds ab:new_emails when intent transitions from unknown to known', async () => {
    getUserBentoEventsStateRunMock.mockResolvedValue({ email: 'user@example.com', onboarding: { intent: 'both' } })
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
    getUserBentoEventsStateRunMock.mockResolvedValue({ email: 'c@example.com', onboarding: { intent: 'ota' } })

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
    getUserBentoEventsStateRunMock.mockResolvedValue({ email: 'user@example.com', onboarding: { intent: 'unknown' } })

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
    getUserBentoEventsStateRunMock.mockResolvedValue(null)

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

  it.each([
    ['legacy non-A new_emails branch', { intent: 'ota', abtests: { new_emails: { branch: 'C' } } }],
    ['pending legacy Bento sync', { intent: 'ota', abtests_bento_sync: { pending: true } }],
  ])('reconciles known-intent users on unrelated updates when %s is present', async (_label, onboarding) => {
    getUserBentoEventsStateRunMock.mockResolvedValue({ email: 'user@example.com', onboarding })

    const result = await syncUserAhaEmailTags(
      ctx,
      USER_ID,
      'user@example.com',
      { onboarding },
      { onboarding },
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

  it('propagates false when Bento rejects the tag batch so PGMQ retries', async () => {
    getUserBentoEventsStateRunMock.mockResolvedValue({ email: 'user@example.com', onboarding: { intent: 'publish' } })
    syncBentoSubscriberTagsMock.mockResolvedValueOnce(false)

    const result = await syncUserAhaEmailTags(
      ctx,
      USER_ID,
      'user@example.com',
      { onboarding: { intent: 'publish' } },
      { onboarding: {} },
      'user@example.com',
    )

    expect(result).toBe(false)
    expect(closeClientMock).toHaveBeenCalledTimes(1)
  })
})
