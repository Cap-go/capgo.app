import { beforeEach, describe, expect, it, vi } from 'vitest'

const { syncBentoSubscriberTagsMock } = vi.hoisted(() => ({
  syncBentoSubscriberTagsMock: vi.fn(async () => true as boolean | undefined),
}))

vi.mock('../supabase/functions/_backend/utils/bento.ts', () => ({
  syncBentoSubscriberTags: syncBentoSubscriberTagsMock,
}))

const {
  AHA_EMAIL_ACTIVE_TAG,
  AHA_EMAIL_REMOVED_TAG,
  hasAhaEmailEligibleIntent,
  syncUserAhaEmailTags,
} = await import('../supabase/functions/_backend/utils/user_aha_email_tags.ts')

const ctx = { get: () => 'req-1' } as any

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
    syncBentoSubscriberTagsMock.mockResolvedValue(true)
  })

  it('adds ab:new_emails and removes ab:no_new_emails on user create with known intent', async () => {
    const result = await syncUserAhaEmailTags(ctx, 'User@Example.com', { onboarding: { intent: 'ota' } })

    expect(result).toBe(true)
    expect(syncBentoSubscriberTagsMock).toHaveBeenCalledWith(ctx, {
      email: 'user@example.com',
      segments: [AHA_EMAIL_ACTIVE_TAG],
      deleteSegments: [AHA_EMAIL_REMOVED_TAG],
    })
  })

  it('does nothing on user create with unknown intent', async () => {
    const result = await syncUserAhaEmailTags(ctx, 'user@example.com', { onboarding: {} })

    expect(result).toBeUndefined()
    expect(syncBentoSubscriberTagsMock).not.toHaveBeenCalled()
  })

  it('adds ab:new_emails when intent transitions from unknown to known', async () => {
    const result = await syncUserAhaEmailTags(
      ctx,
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
      'user@example.com',
      { onboarding: { intent: 'builder' } },
      { onboarding: { intent: 'ota' } },
      'user@example.com',
    )

    expect(result).toBeUndefined()
    expect(syncBentoSubscriberTagsMock).not.toHaveBeenCalled()
  })

  it('tags the new email and removes both legacy tags from the old email when email changes while eligible', async () => {
    const result = await syncUserAhaEmailTags(
      ctx,
      'new@example.com',
      { onboarding: { intent: 'ota' } },
      { onboarding: { intent: 'ota' } },
      'old@example.com',
    )

    expect(result).toBe(true)
    expect(syncBentoSubscriberTagsMock).toHaveBeenCalledWith(ctx, [
      {
        email: 'new@example.com',
        segments: [AHA_EMAIL_ACTIVE_TAG],
        deleteSegments: [AHA_EMAIL_REMOVED_TAG],
      },
      {
        email: 'old@example.com',
        segments: [],
        deleteSegments: [AHA_EMAIL_ACTIVE_TAG, AHA_EMAIL_REMOVED_TAG],
      },
    ])
  })

  it('removes both legacy tags from old and current emails when intent becomes unknown', async () => {
    const result = await syncUserAhaEmailTags(
      ctx,
      'new@example.com',
      { onboarding: { intent: 'unknown' } },
      { onboarding: { intent: 'builder' } },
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
      'new@example.com',
      { onboarding: {} },
      { onboarding: {} },
      'old@example.com',
    )

    expect(result).toBeUndefined()
    expect(syncBentoSubscriberTagsMock).not.toHaveBeenCalled()
  })

  it('propagates false when Bento rejects the tag batch so PGMQ retries', async () => {
    syncBentoSubscriberTagsMock.mockResolvedValueOnce(false)

    const result = await syncUserAhaEmailTags(
      ctx,
      'user@example.com',
      { onboarding: { intent: 'publish' } },
      { onboarding: {} },
      'user@example.com',
    )

    expect(result).toBe(false)
  })
})
