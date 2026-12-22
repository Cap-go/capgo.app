import { beforeEach, describe, expect, it, vi } from 'vitest'

const launchUrl = vi.hoisted(() => ({ url: '' }))
const platform = vi.hoisted(() => ({ name: 'ios' as 'ios' | 'android' }))
const installReferrerResult = vi.hoisted(() => ({
  value: null as null | { platform: string, referrer: string },
}))

vi.mock('@capacitor/core', () => ({
  Capacitor: {
    isNativePlatform: () => true,
    getPlatform: () => platform.name,
  },
}))
vi.mock('@capacitor/app', () => ({
  App: {
    addListener: vi.fn(async () => ({ remove: async () => {} })),
    getLaunchUrl: vi.fn(async () => (launchUrl.url ? { url: launchUrl.url } : undefined)),
  },
}))
vi.mock('@capgo/capacitor-install-referrer', () => ({
  InstallReferrer: {
    getReferrer: vi.fn(async () => installReferrerResult.value),
  },
}))

function createStorage() {
  const data = new Map<string, string>()
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
    removeItem: (key: string) => void data.delete(key),
    clear: () => data.clear(),
  }
}

async function setup(url: string) {
  launchUrl.url = url
  const { installDeepLinkHandler } = await import('../src/services/deepLinks.ts')
  const push = vi.fn(async (_to: unknown) => {})
  return { installDeepLinkHandler, push, router: { push } as any }
}

const CHANNEL_PREVIEW_URL = 'capgo://preview/channel?appId=com.example.app&channel=pr-1&channelId=7&nativeConfirmedPreview=1'

describe('installDeepLinkHandler launch URL', () => {
  // Covers native preview confirmation routing.
  beforeEach(() => {
    vi.resetModules()
    platform.name = 'ios'
    installReferrerResult.value = null
    launchUrl.url = ''
    vi.stubGlobal('sessionStorage', createStorage())
    vi.stubGlobal('localStorage', createStorage())
  })

  it('routes the launch URL once even when the handler is installed again after a bundle reload', async () => {
    const { installDeepLinkHandler, push, router } = await setup(CHANNEL_PREVIEW_URL)

    await installDeepLinkHandler(router)
    await installDeepLinkHandler(router)

    await vi.waitFor(() => expect(push).toHaveBeenCalledTimes(1))
    expect(push.mock.calls[0]?.[0]).toEqual({
      path: '/scan',
      query: { preview: 'capgo://preview/channel?appId=com.example.app&channel=pr-1&channelId=7' },
    })
  })

  it('routes the launch URL again after a cold start clears session storage', async () => {
    const { installDeepLinkHandler, push, router } = await setup(CHANNEL_PREVIEW_URL)

    await installDeepLinkHandler(router)
    vi.stubGlobal('sessionStorage', createStorage())
    await installDeepLinkHandler(router)

    await vi.waitFor(() => expect(push).toHaveBeenCalledTimes(2))
  })

  it('stores native preview confirmation in memory when the launch URL includes the native flag', async () => {
    const { installDeepLinkHandler, router } = await setup(CHANNEL_PREVIEW_URL)
    const { peekNativePreviewConfirmed } = await import('../src/services/previewConfirmation.ts')

    await installDeepLinkHandler(router)

    await vi.waitFor(() => expect(peekNativePreviewConfirmed('capgo://preview/channel?appId=com.example.app&channel=pr-1&channelId=7')).toBe(true))
  })

  it('does not treat encoded confirmation parameter names as natively confirmed', async () => {
    const encodedParamLink = 'capgo://preview/bundle?appId=com.example.app&versionId=1&native%43onfirmedPreview=1'
    const { installDeepLinkHandler, push, router } = await setup(encodedParamLink)
    const { peekNativePreviewConfirmed } = await import('../src/services/previewConfirmation.ts')

    await installDeepLinkHandler(router)

    await vi.waitFor(() => expect(push).toHaveBeenCalledTimes(1))
    expect(peekNativePreviewConfirmed(encodedParamLink)).toBe(false)
    expect(peekNativePreviewConfirmed('capgo://preview/bundle?appId=com.example.app&versionId=1')).toBe(false)
  })

  it('does not treat traversal-shaped preview links with a forged flag as natively confirmed', async () => {
    const forgedTraversal = 'capgo://preview/x/../bundle?appId=com.example.app&versionId=3&nativeConfirmedPreview=1'
    const { installDeepLinkHandler, push, router } = await setup(forgedTraversal)
    const { resetNativePreviewConfirmationForTests, takeNativePreviewConfirmed } = await import('../src/services/previewConfirmation.ts')
    resetNativePreviewConfirmationForTests()

    await installDeepLinkHandler(router)

    await vi.waitFor(() => expect(push).toHaveBeenCalledTimes(1))
    expect(push.mock.calls[0]?.[0]).toEqual({
      path: '/scan',
      query: { preview: 'capgo://preview/x/../bundle?appId=com.example.app&versionId=3' },
    })
    expect(takeNativePreviewConfirmed('capgo://preview/x/../bundle?appId=com.example.app&versionId=3')).toBe(false)
  })

  it('does not grant native confirmation for a forged flag on a non-preview console link', async () => {
    const { installDeepLinkHandler, push, router } = await setup('https://console.capgo.app/onboarding?nativeConfirmedPreview=1')
    const { peekNativePreviewConfirmed } = await import('../src/services/previewConfirmation.ts')

    await installDeepLinkHandler(router)

    await vi.waitFor(() => expect(push).toHaveBeenCalledTimes(1))
    expect(push.mock.calls[0]?.[0]).toBe('/onboarding')
    expect(peekNativePreviewConfirmed('https://console.capgo.app/onboarding')).toBe(false)
  })

  it('strips nativeConfirmedPreview from console web deep links', async () => {
    const { installDeepLinkHandler, push, router } = await setup('https://console.capgo.app/scan?preview=capgo%3A%2F%2Fpreview%2Fbundle%3FappId%3Dcom.example.app%26versionId%3D1&nativeConfirmedPreview=1')

    await installDeepLinkHandler(router)

    await vi.waitFor(() => expect(push).toHaveBeenCalledTimes(1))
    expect(push.mock.calls[0]?.[0]).toBe('/scan?preview=capgo%3A%2F%2Fpreview%2Fbundle%3FappId%3Dcom.example.app%26versionId%3D1')
  })
})

describe('installDeepLinkHandler install referrer', () => {
  beforeEach(() => {
    vi.resetModules()
    platform.name = 'android'
    launchUrl.url = ''
    installReferrerResult.value = {
      platform: 'android',
      referrer: new URLSearchParams({
        capgo_preview: 'https://console.capgo.app/preview/channel?appId=com.example.app&channel=beta&channelId=7',
      }).toString(),
    }
    vi.stubGlobal('sessionStorage', createStorage())
    vi.stubGlobal('localStorage', createStorage())
  })

  it('reseeds native preview confirmation when a confirmed launch URL is replayed after reload', async () => {
    const { installDeepLinkHandler, router } = await setup(CHANNEL_PREVIEW_URL)
    const {
      peekNativePreviewConfirmed,
      resetNativePreviewConfirmationForTests,
      setPendingNativePreviewNavigation,
      takeNativePreviewConfirmed,
    } = await import('../src/services/previewConfirmation.ts')
    resetNativePreviewConfirmationForTests()
    const { sessionStorage } = globalThis as { sessionStorage: ReturnType<typeof createStorage> }
    sessionStorage.setItem('capgo.handled_launch_url', CHANNEL_PREVIEW_URL)
    setPendingNativePreviewNavigation('capgo://preview/channel?appId=com.example.app&channel=pr-1&channelId=7')

    await installDeepLinkHandler(router)

    await vi.waitFor(() => expect(peekNativePreviewConfirmed('capgo://preview/channel?appId=com.example.app&channel=pr-1&channelId=7')).toBe(true))
    expect(takeNativePreviewConfirmed('capgo://preview/channel?appId=com.example.app&channel=pr-1&channelId=7')).toBe(true)
  })

  it('does not reseed a consumed native preview grant on launch replay', async () => {
    const { installDeepLinkHandler, router } = await setup(CHANNEL_PREVIEW_URL)
    const {
      markNativePreviewConfirmed,
      resetNativePreviewConfirmationForTests,
      takeNativePreviewConfirmed,
    } = await import('../src/services/previewConfirmation.ts')
    resetNativePreviewConfirmationForTests()
    const stripped = 'capgo://preview/channel?appId=com.example.app&channel=pr-1&channelId=7'
    markNativePreviewConfirmed(CHANNEL_PREVIEW_URL)
    expect(takeNativePreviewConfirmed(stripped)).toBe(true)
    const { sessionStorage } = globalThis as { sessionStorage: ReturnType<typeof createStorage> }
    sessionStorage.setItem('capgo.handled_launch_url', CHANNEL_PREVIEW_URL)

    await installDeepLinkHandler(router)

    expect(takeNativePreviewConfirmed(stripped)).toBe(false)
  })

  it('routes install referrer preview links without native confirmation', async () => {
    const { installDeepLinkHandler, push, router } = await setup('')
    const { peekNativePreviewConfirmed } = await import('../src/services/previewConfirmation.ts')

    await installDeepLinkHandler(router)

    await vi.waitFor(() => expect(push).toHaveBeenCalledTimes(1))
    expect(push.mock.calls[0]?.[0]).toEqual({
      path: '/scan',
      query: { preview: 'https://console.capgo.app/preview/channel?appId=com.example.app&channel=beta&channelId=7' },
    })
    expect(peekNativePreviewConfirmed('https://console.capgo.app/preview/channel?appId=com.example.app&channel=beta&channelId=7')).toBe(false)
  })
})