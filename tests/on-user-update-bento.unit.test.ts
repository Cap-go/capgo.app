import { beforeEach, describe, expect, it, vi } from 'vitest'

const {
  cleanStoredImageMetadataMock,
  createApiKeyMock,
  syncBentoFirstOrgOnEmailChangeMock,
  syncUserAhaEmailTagsMock,
  syncUserDisplayNameIntegrationsMock,
  syncUserPreferenceTagsMock,
} = vi.hoisted(() => ({
  cleanStoredImageMetadataMock: vi.fn(async () => undefined),
  createApiKeyMock: vi.fn(async () => undefined),
  syncBentoFirstOrgOnEmailChangeMock: vi.fn(async () => true as boolean | undefined),
  syncUserAhaEmailTagsMock: vi.fn(async () => undefined as boolean | undefined),
  syncUserDisplayNameIntegrationsMock: vi.fn(async () => true),
  syncUserPreferenceTagsMock: vi.fn(async () => undefined),
}))

vi.mock('../supabase/functions/_backend/utils/bento_first_org.ts', () => ({
  normalizeBentoEmail: (email: string) => email.trim().toLowerCase(),
  syncBentoFirstOrgOnEmailChange: syncBentoFirstOrgOnEmailChangeMock,
}))

vi.mock('../supabase/functions/_backend/utils/hono.ts', async () => {
  const actual = await vi.importActual('../supabase/functions/_backend/utils/hono.ts')
  return {
    ...actual,
    middlewareAPISecret: async (_c: unknown, next: () => Promise<void>) => await next(),
  }
})

vi.mock('../supabase/functions/_backend/utils/image.ts', () => ({
  cleanStoredImageMetadata: cleanStoredImageMetadataMock,
}))

vi.mock('../supabase/functions/_backend/utils/supabase.ts', () => ({
  createApiKey: createApiKeyMock,
}))

vi.mock('../supabase/functions/_backend/utils/user_aha_email_tags.ts', async () => {
  const actual = await vi.importActual<typeof import('../supabase/functions/_backend/utils/user_aha_email_tags.ts')>(
    '../supabase/functions/_backend/utils/user_aha_email_tags.ts',
  )
  return {
    ...actual,
    syncUserAhaEmailTags: syncUserAhaEmailTagsMock,
  }
})

vi.mock('../supabase/functions/_backend/utils/user_preferences.ts', () => ({
  syncUserPreferenceTags: syncUserPreferenceTagsMock,
}))

vi.mock('../supabase/functions/_backend/utils/user_display_name_sync.ts', () => ({
  userDisplayNameChanged: (oldRecord: { first_name: string, last_name: string } | undefined, record: { first_name: string, last_name: string }) => {
    if (!oldRecord)
      return false
    return oldRecord.first_name !== record.first_name || oldRecord.last_name !== record.last_name
  },
  syncUserDisplayNameIntegrations: syncUserDisplayNameIntegrationsMock,
}))

const { app } = await import('../supabase/functions/_backend/triggers/on_user_update.ts')

const USER_ID = '11111111-1111-4111-8111-111111111111'

function userRecord(email: string, overrides: Record<string, unknown> = {}) {
  return {
    ban_time: null,
    country: null,
    created_at: '2026-08-03T08:30:00.000Z',
    created_via_invite: false,
    discord_username: null,
    email,
    email_preferences: {},
    enable_notifications: false,
    first_name: 'User',
    format_locale: null,
    github_id: null,
    github_username: null,
    id: USER_ID,
    image_url: null,
    last_name: 'Example',
    onboarding: {},
    opt_for_newsletters: false,
    updated_at: '2026-08-03T09:00:00.000Z',
    ...overrides,
  }
}

async function postUpdate(record: ReturnType<typeof userRecord>, oldRecord: ReturnType<typeof userRecord>) {
  return await app.request('http://local/', {
    body: JSON.stringify({
      old_record: oldRecord,
      record,
      schema: 'public',
      table: 'users',
      type: 'UPDATE',
    }),
    headers: { 'content-type': 'application/json' },
    method: 'POST',
  })
}

describe('user update Bento subscriber identity', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    syncBentoFirstOrgOnEmailChangeMock.mockResolvedValue(true)
  })

  it('suppresses both aliases before applying a simultaneous preference change', async () => {
    const lifecycleTrace: string[] = []
    syncBentoFirstOrgOnEmailChangeMock.mockImplementation(async () => {
      lifecycleTrace.push('aliases:suppressed')
    })
    syncUserPreferenceTagsMock.mockImplementation(async () => {
      lifecycleTrace.push('preferences:synced')
    })
    const oldRecord = userRecord(' Old.User@Example.COM ', { enable_notifications: false })
    const record = userRecord(' New.User@Example.COM ', { enable_notifications: true })

    const response = await postUpdate(record, oldRecord)

    expect(response.status).toBe(200)
    expect(lifecycleTrace).toEqual(['aliases:suppressed', 'preferences:synced'])
    expect(syncBentoFirstOrgOnEmailChangeMock).toHaveBeenCalledWith(
      expect.anything(),
      'old.user@example.com',
      'new.user@example.com',
    )
    expect(syncUserPreferenceTagsMock).toHaveBeenCalledWith(
      expect.anything(),
      'new.user@example.com',
      record,
      oldRecord,
      'old.user@example.com',
    )
    expect(syncUserAhaEmailTagsMock).toHaveBeenCalledWith(
      expect.anything(),
      USER_ID,
      'new.user@example.com',
      record,
      oldRecord,
      'old.user@example.com',
    )
  })

  it('returns 5xx before display name sync and API key creation when Aha email tag sync fails', async () => {
    syncUserAhaEmailTagsMock.mockResolvedValueOnce(false)
    const oldRecord = userRecord('same@example.com', { onboarding: {} })
    const record = userRecord('same@example.com', { first_name: 'New', onboarding: { intent: 'ota' } })

    const response = await postUpdate(record, oldRecord)

    expect(response.status).toBe(500)
    expect(syncUserDisplayNameIntegrationsMock).not.toHaveBeenCalled()
    expect(createApiKeyMock).not.toHaveBeenCalled()
  })

  it('syncs display names after preferences when first or last name changes', async () => {
    const lifecycleTrace: string[] = []
    syncUserPreferenceTagsMock.mockImplementationOnce(async () => {
      lifecycleTrace.push('preferences:synced')
    })
    syncUserDisplayNameIntegrationsMock.mockImplementationOnce(async () => {
      lifecycleTrace.push('display-name:synced')
      return true
    })
    const oldRecord = userRecord('same@example.com', { first_name: 'Old', last_name: 'Name' })
    const record = userRecord('same@example.com', { first_name: 'New', last_name: 'Name' })

    const response = await postUpdate(record, oldRecord)

    expect(response.status).toBe(200)
    expect(lifecycleTrace).toEqual(['preferences:synced', 'display-name:synced'])
    expect(syncUserDisplayNameIntegrationsMock).toHaveBeenCalledWith(expect.anything(), record)
  })

  it('returns 5xx before API key creation when display name sync fails', async () => {
    syncUserDisplayNameIntegrationsMock.mockResolvedValueOnce(false)
    const oldRecord = userRecord('same@example.com', { first_name: 'Old', last_name: 'Name' })
    const record = userRecord('same@example.com', { first_name: 'New', last_name: 'Name' })

    const response = await postUpdate(record, oldRecord)

    expect(response.status).toBe(500)
    expect(createApiKeyMock).not.toHaveBeenCalled()
  })

  it('keeps the existing preference sync and sends no command when the email is unchanged', async () => {
    const oldRecord = userRecord('same@example.com', { enable_notifications: false })
    const record = userRecord('same@example.com', { enable_notifications: true })

    const response = await postUpdate(record, oldRecord)

    expect(response.status).toBe(200)
    expect(syncBentoFirstOrgOnEmailChangeMock).not.toHaveBeenCalled()
    expect(syncUserPreferenceTagsMock).toHaveBeenCalledWith(
      expect.anything(),
      'same@example.com',
      record,
      oldRecord,
      'same@example.com',
    )
  })

  it('sends no command when old and new emails differ only by normalization', async () => {
    const oldRecord = userRecord(' Same.User@Example.COM ')
    const record = userRecord('same.user@example.com')

    const response = await postUpdate(record, oldRecord)

    expect(response.status).toBe(200)
    expect(syncBentoFirstOrgOnEmailChangeMock).not.toHaveBeenCalled()
    expect(syncUserPreferenceTagsMock).toHaveBeenCalledWith(
      expect.anything(),
      'same.user@example.com',
      record,
      oldRecord,
      'same.user@example.com',
    )
  })

  it.each([
    ['returns false', () => syncBentoFirstOrgOnEmailChangeMock.mockResolvedValueOnce(false)],
    ['throws', () => syncBentoFirstOrgOnEmailChangeMock.mockRejectedValueOnce(new Error('Bento unavailable'))],
  ])('returns 5xx before preference sync when suppression delivery %s', async (_label, configureFailure) => {
    configureFailure()

    const response = await postUpdate(userRecord('new@example.com'), userRecord('old@example.com'))

    expect(response.status).toBe(500)
    expect(syncUserPreferenceTagsMock).not.toHaveBeenCalled()
  })

  it('syncs preferences with canonical aliases before image cleanup even when cleanup fails', async () => {
    const lifecycleTrace: string[] = []
    syncBentoFirstOrgOnEmailChangeMock.mockImplementationOnce(async () => {
      lifecycleTrace.push('aliases:suppressed')
      return true
    })
    syncUserPreferenceTagsMock.mockImplementationOnce(async () => {
      lifecycleTrace.push('preferences:synced')
    })
    createApiKeyMock.mockImplementationOnce(async () => {
      lifecycleTrace.push('api-key:created')
    })
    cleanStoredImageMetadataMock.mockImplementationOnce(async () => {
      lifecycleTrace.push('image:cleanup')
      throw new Error('Storage unavailable')
    })
    const oldRecord = userRecord('old@example.com', { image_url: 'old/avatar.png' })
    const record = userRecord('new@example.com', { image_url: 'new/avatar.png' })

    const response = await postUpdate(record, oldRecord)

    expect(response.status).toBe(500)
    expect(lifecycleTrace).toEqual(['aliases:suppressed', 'preferences:synced', 'api-key:created', 'image:cleanup'])
    expect(syncBentoFirstOrgOnEmailChangeMock).toHaveBeenCalledWith(
      expect.anything(),
      'old@example.com',
      'new@example.com',
    )
    expect(syncUserPreferenceTagsMock).toHaveBeenCalledWith(
      expect.anything(),
      'new@example.com',
      record,
      oldRecord,
      'old@example.com',
    )
  })

  it('syncs preferences before API key creation even when API key creation fails', async () => {
    const lifecycleTrace: string[] = []
    syncBentoFirstOrgOnEmailChangeMock.mockImplementationOnce(async () => {
      lifecycleTrace.push('aliases:suppressed')
      return true
    })
    syncUserPreferenceTagsMock.mockImplementationOnce(async () => {
      lifecycleTrace.push('preferences:synced')
    })
    createApiKeyMock.mockImplementationOnce(async () => {
      lifecycleTrace.push('api-key:create')
      throw new Error('Database unavailable')
    })

    const response = await postUpdate(userRecord('new@example.com'), userRecord('old@example.com'))

    expect(response.status).toBe(500)
    expect(lifecycleTrace).toEqual(['aliases:suppressed', 'preferences:synced', 'api-key:create'])
    expect(cleanStoredImageMetadataMock).not.toHaveBeenCalled()
    expect(syncUserPreferenceTagsMock).toHaveBeenCalledWith(
      expect.anything(),
      'new@example.com',
      expect.anything(),
      expect.anything(),
      'old@example.com',
    )
  })

  it('continues preference sync when suppression is an unconfigured no-op', async () => {
    syncBentoFirstOrgOnEmailChangeMock.mockResolvedValue(undefined)
    const record = userRecord('new@example.com')
    const oldRecord = userRecord('old@example.com')

    const response = await postUpdate(record, oldRecord)

    expect(response.status).toBe(200)
    expect(syncUserPreferenceTagsMock).toHaveBeenCalledWith(
      expect.anything(),
      'new@example.com',
      record,
      oldRecord,
      'old@example.com',
    )
  })

  it('short-circuits internal abtests_bento_sync-only updates before Bento, Aha, display-name, API key, and image work', async () => {
    const oldRecord = userRecord('same@example.com', {
      onboarding: { intent: 'ota', abtests_bento_sync: { pending: true } },
      updated_at: '2026-08-03T09:00:00.000Z',
    })
    const record = userRecord('same@example.com', {
      onboarding: { intent: 'ota' },
      updated_at: '2026-08-03T09:01:00.000Z',
    })

    const response = await postUpdate(record, oldRecord)

    expect(response.status).toBe(200)
    expect(syncBentoFirstOrgOnEmailChangeMock).not.toHaveBeenCalled()
    expect(syncUserPreferenceTagsMock).not.toHaveBeenCalled()
    expect(syncUserAhaEmailTagsMock).not.toHaveBeenCalled()
    expect(syncUserDisplayNameIntegrationsMock).not.toHaveBeenCalled()
    expect(createApiKeyMock).not.toHaveBeenCalled()
    expect(cleanStoredImageMetadataMock).not.toHaveBeenCalled()
  })

  it('short-circuits removing an explicit JSON null abtests_bento_sync key', async () => {
    const oldRecord = userRecord('same@example.com', {
      onboarding: { intent: 'ota', abtests_bento_sync: null },
      updated_at: '2026-08-03T09:00:00.000Z',
    })
    const record = userRecord('same@example.com', {
      onboarding: { intent: 'ota' },
      updated_at: '2026-08-03T09:01:00.000Z',
    })

    const response = await postUpdate(record, oldRecord)

    expect(response.status).toBe(200)
    expect(syncBentoFirstOrgOnEmailChangeMock).not.toHaveBeenCalled()
    expect(syncUserPreferenceTagsMock).not.toHaveBeenCalled()
    expect(syncUserAhaEmailTagsMock).not.toHaveBeenCalled()
    expect(syncUserDisplayNameIntegrationsMock).not.toHaveBeenCalled()
    expect(createApiKeyMock).not.toHaveBeenCalled()
    expect(cleanStoredImageMetadataMock).not.toHaveBeenCalled()
  })

  it('still processes profile updates on legacy rows when abtests_bento_sync is unchanged', async () => {
    const oldRecord = userRecord('same@example.com', {
      first_name: 'Old',
      onboarding: { intent: 'ota', abtests_bento_sync: { pending: true } },
    })
    const record = userRecord('same@example.com', {
      first_name: 'New',
      onboarding: { intent: 'ota', abtests_bento_sync: { pending: true } },
    })

    const response = await postUpdate(record, oldRecord)

    expect(response.status).toBe(200)
    expect(syncUserPreferenceTagsMock).toHaveBeenCalledTimes(1)
    expect(syncUserAhaEmailTagsMock).toHaveBeenCalledTimes(1)
    expect(syncUserDisplayNameIntegrationsMock).toHaveBeenCalledTimes(1)
    expect(createApiKeyMock).toHaveBeenCalledTimes(1)
  })
})
