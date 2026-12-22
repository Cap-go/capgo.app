// @vitest-environment happy-dom
import type { App } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, nextTick } from 'vue'
import { createI18n } from 'vue-i18n'
import messages from '../messages/en.json'

const routerPush = vi.hoisted(() => vi.fn(async (_to: unknown) => {}))
const qrEncodedUrls = vi.hoisted(() => [] as string[])
const runtimeConfig = vi.hoisted(() => ({
  appUrl: 'https://console.capgo.app' as string | undefined,
  isNativePlatform: true,
}))

vi.mock('@capacitor/core', () => ({
  Capacitor: {
    isNativePlatform: () => runtimeConfig.isNativePlatform,
    getPlatform: () => (runtimeConfig.isNativePlatform ? 'ios' : 'web'),
  },
}))
vi.mock('vue-router', () => ({
  useRouter: () => ({ push: routerPush }),
}))
vi.mock('~/services/previewQrCode', () => ({
  buildPreviewQrCodeDataUrl: (url: string) => {
    qrEncodedUrls.push(url)
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(url)}`
  },
}))
vi.mock('~/services/runtimeConfig', () => ({
  getRuntimeConfig: () => ({
    apiHost: 'https://api.capgo.app',
    appUrl: runtimeConfig.appUrl,
    captchaKey: undefined,
    servingPolicyUrl: undefined,
  }),
}))

const { default: BundlePreviewFrame } = await import('../src/components/BundlePreviewFrame.vue')

const apps: App[] = []

function setLocationOrigin(origin: string) {
  const parsed = new URL(origin)
  vi.stubGlobal('location', {
    ...window.location,
    hostname: parsed.hostname,
    href: `${origin}/app/com.example.app/bundle/12345/preview`,
    origin,
    protocol: parsed.protocol,
  })
}

async function mountFrame(props: Record<string, unknown>) {
  const el = document.createElement('div')
  document.body.appendChild(el)
  const app = createApp(BundlePreviewFrame, props)
  app.use(createI18n({ legacy: false, locale: 'en', messages: { en: messages } }))
  app.mount(el)
  apps.push(app)
  await nextTick()
  return el
}

describe('BundlePreviewFrame on Capacitor native', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    qrEncodedUrls.length = 0
    runtimeConfig.appUrl = 'https://console.capgo.app'
    runtimeConfig.isNativePlatform = true
  })

  afterEach(() => {
    while (apps.length)
      apps.pop()?.unmount()
    document.body.innerHTML = ''
    vi.unstubAllGlobals()
  })

  it.each([
    { label: 'iOS capacitor://localhost', origin: 'capacitor://localhost' },
    { label: 'Android https://localhost', origin: 'https://localhost' },
    { label: 'Android http://localhost', origin: 'http://localhost' },
  ])('routes canonical bundle preview link from Start preview on $label', async ({ origin }) => {
    setLocationOrigin(origin)
    const el = await mountFrame({
      appId: 'com.example.app',
      versionId: 12345,
    })

    const expectedUrl = 'https://console.capgo.app/preview/bundle?appId=com.example.app&versionId=12345'
    expect(qrEncodedUrls).toContain(expectedUrl)

    const startButton = el.querySelector<HTMLButtonElement>('button')
    expect(startButton).not.toBeNull()
    expect(startButton?.disabled).toBe(false)
    startButton?.click()
    await nextTick()

    expect(routerPush).toHaveBeenCalledWith({
      path: '/scan',
      query: { preview: expectedUrl },
    })
  })

  it.each([
    { label: 'iOS capacitor://localhost', origin: 'capacitor://localhost' },
    { label: 'Android https://localhost', origin: 'https://localhost' },
  ])('routes canonical channel preview link from Start preview on $label', async ({ origin }) => {
    setLocationOrigin(origin)
    const el = await mountFrame({
      appId: 'com.example.app',
      channelId: 7,
      channelName: 'beta',
    })

    const expectedUrl = 'https://console.capgo.app/preview/channel?appId=com.example.app&channel=beta&channelId=7'
    expect(qrEncodedUrls).toContain(expectedUrl)

    const startButton = el.querySelector<HTMLButtonElement>('button')
    expect(startButton).not.toBeNull()
    expect(startButton?.disabled).toBe(false)
    startButton?.click()
    await nextTick()

    expect(routerPush).toHaveBeenCalledWith({
      path: '/scan',
      query: { preview: expectedUrl },
    })
  })

  it.each([
    'https://console.selfhost.example',
    'https://console.customer.example.co.uk',
    'https://intranet',
  ])('disables Start preview and QR generation on self-hosted native build %s', async (appUrl) => {
    runtimeConfig.appUrl = appUrl
    setLocationOrigin('capacitor://localhost')
    const el = await mountFrame({
      appId: 'com.example.app',
      versionId: 12345,
    })

    expect(qrEncodedUrls).toEqual([])
    const startButton = el.querySelector<HTMLButtonElement>('button')
    expect(startButton?.disabled).toBe(true)
  })

  it('uses the preprod preview origin on iOS preprod builds', async () => {
    runtimeConfig.appUrl = 'https://console.preprod.capgo.app'
    setLocationOrigin('capacitor://localhost')
    const el = await mountFrame({
      appId: 'com.example.app',
      versionId: 12345,
    })

    const expectedUrl = 'https://console.preprod.capgo.app/preview/bundle?appId=com.example.app&versionId=12345'
    expect(qrEncodedUrls).toContain(expectedUrl)

    el.querySelector<HTMLButtonElement>('button')?.click()
    await nextTick()

    expect(routerPush).toHaveBeenCalledWith({
      path: '/scan',
      query: { preview: expectedUrl },
    })
  })

  it('disables QR generation on self-hosted web while preserving browser preview', async () => {
    runtimeConfig.isNativePlatform = false
    runtimeConfig.appUrl = 'https://console.selfhost.example'
    setLocationOrigin('https://console.selfhost.example')
    const el = await mountFrame({
      appId: 'com.example.app',
      versionId: 12345,
    })

    expect(qrEncodedUrls).toEqual([])
    const startButton = el.querySelector<HTMLButtonElement>('button')
    expect(startButton?.disabled).toBe(false)
  })
})

describe('BundlePreviewFrame browser device picker', () => {
  let store: Record<string, string>

  beforeEach(() => {
    vi.clearAllMocks()
    store = {}
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => store[key] ?? null,
      setItem: (key: string, value: string) => {
        store[key] = value
      },
    })
    runtimeConfig.isNativePlatform = false
    runtimeConfig.appUrl = 'https://console.capgo.app'
    setLocationOrigin('https://console.capgo.app')
  })

  afterEach(() => {
    while (apps.length)
      apps.pop()?.unmount()
    document.body.innerHTML = ''
    vi.unstubAllGlobals()
  })

  const iframeSize = (el: HTMLElement) => {
    const iframe = el.querySelector<HTMLIFrameElement>('iframe')
    return [iframe?.style.width, iframe?.style.height]
  }
  const deviceButton = (el: HTMLElement, label: string) =>
    [...el.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.trim() === label)

  it('lists phone and tablet groups', async () => {
    const el = await mountFrame({ appId: 'com.example.app', versionId: 12345 })

    expect(el.textContent).toContain('Phone')
    expect(el.textContent).toContain('Tablet')
    for (const label of ['iPhone', 'Pixel', 'iPad', 'iPad Pro 11"', 'iPad Pro 13"', 'Android tablet'])
      expect(deviceButton(el, label), label).toBeTruthy()
  })

  it('rotates the frame by swapping the iframe width and height', async () => {
    const el = await mountFrame({ appId: 'com.example.app', versionId: 12345 })
    expect(iframeSize(el)).toEqual(['375px', '812px'])

    el.querySelector<HTMLButtonElement>('[data-test="rotate-device"]')?.click()
    await nextTick()
    expect(iframeSize(el)).toEqual(['812px', '375px'])

    el.querySelector<HTMLButtonElement>('[data-test="rotate-device"]')?.click()
    await nextTick()
    expect(iframeSize(el)).toEqual(['375px', '812px'])
  })

  it('renders tablet frames and rotates them', async () => {
    const el = await mountFrame({ appId: 'com.example.app', versionId: 12345 })

    deviceButton(el, 'iPad Pro 13"')?.click()
    await nextTick()
    expect(iframeSize(el)).toEqual(['1032px', '1376px'])

    el.querySelector<HTMLButtonElement>('[data-test="rotate-device"]')?.click()
    await nextTick()
    expect(iframeSize(el)).toEqual(['1376px', '1032px'])
  })

  it('saves the selection per app and restores it on the next mount', async () => {
    const first = await mountFrame({ appId: 'com.example.one', versionId: 1 })
    deviceButton(first, 'iPad')?.click()
    await nextTick()
    first.querySelector<HTMLButtonElement>('[data-test="rotate-device"]')?.click()
    await nextTick()
    apps.pop()?.unmount()

    expect(JSON.parse(store['capgo-bundle-preview-device:com.example.one'])).toEqual({ device: 'ipad', orientation: 'landscape' })

    const restored = await mountFrame({ appId: 'com.example.one', versionId: 1 })
    expect(iframeSize(restored)).toEqual(['1180px', '820px'])

    const other = await mountFrame({ appId: 'com.example.two', versionId: 2 })
    expect(iframeSize(other)).toEqual(['375px', '812px'])
  })
})
