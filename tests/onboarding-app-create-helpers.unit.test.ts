import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createOnboardingAppFromDraft, OnboardingAppIdConflictError } from '../src/services/onboardingAppCreate'
import { buildAlternativeAppIds, createOnboardingAppWithFallbackIds } from '../src/utils/onboardingAppCreateHelpers'

const mocks = vi.hoisted(() => ({
  invokeCapgoApi: vi.fn(),
}))

vi.mock('~/services/capgoApi', () => ({
  invokeCapgoApi: mocks.invokeCapgoApi,
}))

vi.mock('~/services/consoleClient', () => {
  class FunctionsHttpError extends Error {
    context: unknown
    constructor(context: unknown) {
      super('Edge Function returned a non-2xx status code')
      this.context = context
    }
  }
  return { FunctionsHttpError }
})

const capgoStub = {
  from: () => ({
    select: () => ({
      eq: () => ({
        single: async () => ({ data: null, error: null }),
      }),
    }),
  }),
  storage: {
    from: () => ({
      upload: async () => ({ error: null }),
    }),
  },
} as any

beforeEach(() => {
  mocks.invokeCapgoApi.mockReset()
})

describe('buildAlternativeAppIds', () => {
  it('never repeats an existing terminal segment such as .app or .mobile', () => {
    const forAppSuffix = buildAlternativeAppIds('com.example.app', { orgName: 'Example' })
    expect(forAppSuffix).not.toContain('com.example.app.app')
    expect(forAppSuffix).toContain('com.example.app.mobile')
    expect(forAppSuffix).toContain('com.example.app.capgo')
    expect(forAppSuffix).toContain('com.example.app.example')

    const forOrgSuffix = buildAlternativeAppIds('com.example.acme', { orgName: 'Acme' })
    expect(forOrgSuffix).not.toContain('com.example.acme.acme')
    expect(forOrgSuffix).toContain('com.example.acme.app')
  })
})

describe('createOnboardingAppWithFallbackIds', () => {
  const input = {
    ownerOrgId: 'org-1',
    baseAppId: 'com.example.app',
    appName: 'Example App',
    existingApp: true,
    iosStoreUrl: null,
    androidStoreUrl: null,
    orgName: 'Example',
  }

  it('stops after a single attempt on conflict and returns explicit alternatives without mutating app_id', async () => {
    mocks.invokeCapgoApi.mockResolvedValue({
      data: null,
      error: { status: 409, message: 'app_id_already_exists' },
    })

    const result = await createOnboardingAppWithFallbackIds(capgoStub, input)

    expect(mocks.invokeCapgoApi).toHaveBeenCalledTimes(1)
    expect(mocks.invokeCapgoApi).toHaveBeenCalledWith('app', expect.objectContaining({
      method: 'POST',
      body: expect.objectContaining({ app_id: 'com.example.app' }),
    }))
    expect(result).toMatchObject({
      ok: false,
      reason: 'conflict',
      originalAppId: 'com.example.app',
    })
    if (!result.ok && result.reason === 'conflict') {
      expect(result.suggestions).not.toContain('com.example.app.app')
      expect(result.suggestions.length).toBeGreaterThanOrEqual(3)
    }
  })

  it('returns error on non-conflict failures', async () => {
    mocks.invokeCapgoApi.mockResolvedValue({
      data: null,
      error: { status: 500, message: 'Internal failure' },
    })

    const result = await createOnboardingAppWithFallbackIds(capgoStub, input, {
      defaultMessage: 'Custom fallback error',
    })

    expect(mocks.invokeCapgoApi).toHaveBeenCalledTimes(1)
    expect(result).toMatchObject({
      ok: false,
      reason: 'error',
      message: 'Custom fallback error',
    })
  })

  it('returns the created app with wasRetried = false on success', async () => {
    const createdRow = { app_id: 'com.example.app', name: 'Example App', owner_org: 'org-1' }
    mocks.invokeCapgoApi.mockResolvedValue({ data: createdRow, error: null })

    const result = await createOnboardingAppWithFallbackIds(capgoStub, input)

    expect(mocks.invokeCapgoApi).toHaveBeenCalledTimes(1)
    expect(result).toEqual({
      ok: true,
      app: createdRow,
      usedAppId: 'com.example.app',
      originalAppId: 'com.example.app',
      wasRetried: false,
    })
  })
})

describe('createOnboardingAppFromDraft', () => {
  it('throws OnboardingAppIdConflictError on duplicate app ID without silently retrying', async () => {
    mocks.invokeCapgoApi.mockResolvedValue({
      data: null,
      error: { status: 409, message: 'app_id_already_exists' },
    })

    await expect(createOnboardingAppFromDraft(capgoStub, 'org-1', {
      appId: 'com.example.taken',
      appName: 'Taken App',
      existingApp: true,
      iosStoreUrl: null,
      androidStoreUrl: null,
      existingAppSetup: 'manual',
      storeUrl: '',
      importedStoreAppId: '',
      iconDataUrl: null,
      storeIconDataUrl: null,
      storeScreenshotUrl: null,
    }, 'Example')).rejects.toBeInstanceOf(OnboardingAppIdConflictError)

    expect(mocks.invokeCapgoApi).toHaveBeenCalledTimes(1)
  })
})
