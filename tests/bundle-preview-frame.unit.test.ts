// @vitest-environment happy-dom
import type { App } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, nextTick } from 'vue'
import { createI18n } from 'vue-i18n'
import messages from '../messages/en.json'
import { buildPreviewSubdomain } from '../shared/preview-subdomain.ts'

const routerPush = vi.hoisted(() => vi.fn(async (_to: unknown) => {}))
const qrEncodedUrls = vi.hoisted(() => [] as string[])
const runtimeConfig = vi.hoisted(() => ({ appUrl: 'https://console.capgo.app' as string | undefined }))

vi.mock('@capacitor/core', () => ({
  Capacitor: {
    isNativePlatform: () => true,
    getPlatform: () => 'ios',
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

  it('includes the self-hosted payload URL on self-hosted native builds instead of targeting production', async () => {
    runtimeConfig.appUrl = 'https://console.selfhost.example'
    setLocationOrigin('capacitor://localhost')
    const el = await mountFrame({
      appId: 'com.example.app',
      versionId: 12345,
    })

    const subdomain = buildPreviewSubdomain('com.example.app', 12345)
    const expectedPayload = encodeURIComponent(`https://${subdomain}.preview.selfhost.example/.capgo/preview.json`)
    const expectedUrl = `capgo://preview/bundle?url=${expectedPayload}&appId=com.example.app&versionId=12345`
    expect(qrEncodedUrls).toContain(expectedUrl)

    el.querySelector<HTMLButtonElement>('button')?.click()
    await nextTick()

    expect(routerPush).toHaveBeenCalledWith({
      path: '/scan',
      query: { preview: expectedUrl },
    })
  })

  it('disables Start preview and QR generation when a self-hosted appUrl has no resolvable preview domain', async () => {
    runtimeConfig.appUrl = 'https://intranet'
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
})
