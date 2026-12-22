// @vitest-environment happy-dom
import type { App } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, nextTick, reactive } from 'vue'
import { createI18n } from 'vue-i18n'
import messages from '../messages/en.json'

interface Deferred<T> {
  promise: Promise<T>
  resolve: (value: T) => void
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((r) => {
    resolve = r
  })
  return { promise, resolve }
}

const camera = vi.hoisted(() => ({
  addListener: vi.fn(),
  start: vi.fn(),
  stop: vi.fn(),
  startBarcodeScanner: vi.fn(),
  stopBarcodeScanner: vi.fn(),
  getPreviewSize: vi.fn(),
}))
const session = vi.hoisted(() => ({ getSession: vi.fn() }))
const updater = vi.hoisted(() => ({
  listPreviews: vi.fn(async () => ({ previews: [] })),
  addListener: vi.fn(async () => ({ remove: vi.fn() })),
  getLatest: vi.fn(),
  download: vi.fn(),
  set: vi.fn(),
  startPreviewSession: vi.fn(),
}))

const route = reactive<{ path: string, query: Record<string, string | undefined> }>({ path: '/scan', query: {} })

vi.mock('vue-router', () => ({
  useRoute: () => route,
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
}))
vi.mock('vue-sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }))
vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => true, getPlatform: () => 'ios' },
  CapacitorHttp: { get: vi.fn() },
}))
vi.mock('@capacitor/app', () => ({ App: { addListener: vi.fn(async () => ({ remove: vi.fn() })) } }))
vi.mock('@capacitor/clipboard', () => ({ Clipboard: { write: vi.fn() } }))
vi.mock('@capgo/camera-preview', () => ({ CameraPreview: camera }))
vi.mock('@capgo/capacitor-updater', () => ({ CapacitorUpdater: updater }))
vi.mock('~/composables/useNativeChrome', () => ({ useNativeChrome: vi.fn() }))
vi.mock('~/services/console', () => ({
  useConsole: () => ({ auth: { getSession: session.getSession } }),
}))
vi.mock('~/stores/display', () => ({ useDisplayStore: () => ({ NavTitle: '', defaultBack: '' }) }))
vi.mock('~/stores/main', () => ({ useMainStore: () => ({ auth: undefined, user: undefined }) }))

const { default: ScanPage } = await import('../src/pages/scan.vue')

// The camera preview is placed at the scanner frame's on-screen rect.
let frameTop = 100
const apps: App[] = []

async function settle() {
  for (let i = 0; i < 20; i++) {
    await new Promise(resolve => setTimeout(resolve, 0))
    await nextTick()
  }
}

function mountScan() {
  const el = document.createElement('div')
  document.body.appendChild(el)
  const app = createApp(ScanPage)
  app.use(createI18n({ legacy: false, locale: 'en', messages: { en: messages } }))
  app.mount(el)
  apps.push(app)
  return app
}

describe('scan page scanner lifecycle', () => {
  beforeEach(async () => {
    vi.clearAllMocks()
    const { resetNativePreviewConfirmationForTests } = await import('../src/services/previewConfirmation.ts')
    resetNativePreviewConfirmationForTests()
    frameTop = 100
    route.query = {}
    session.getSession.mockResolvedValue({ data: { session: null } })
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => setTimeout(() => cb(0), 0))
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(() => ({
      x: 0,
      y: frameTop,
      left: 0,
      top: frameTop,
      width: 300,
      height: 300,
      right: 300,
      bottom: frameTop + 300,
      toJSON: () => ({}),
    }))
    camera.addListener.mockImplementation(async () => ({ remove: vi.fn() }))
    camera.start.mockResolvedValue({})
    camera.stop.mockResolvedValue(undefined)
    camera.startBarcodeScanner.mockResolvedValue(undefined)
    camera.stopBarcodeScanner.mockResolvedValue(undefined)
    camera.getPreviewSize.mockResolvedValue({ width: 300, height: 300 })
  })

  afterEach(() => {
    while (apps.length)
      apps.pop()?.unmount()
    document.body.innerHTML = ''
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('never lets a page left mid-startup stop the camera of the page that replaced it', async () => {
    const firstListener = deferred<{ remove: () => void }>()
    camera.addListener.mockImplementationOnce(() => firstListener.promise)

    const first = mountScan()
    await settle()
    expect(camera.addListener).toHaveBeenCalledTimes(1)

    first.unmount()
    apps.splice(apps.indexOf(first), 1)
    await settle()

    mountScan()
    await settle()
    expect(camera.start).toHaveBeenCalledTimes(1)
    const stopsAfterNewStart = camera.stop.mock.calls.length

    // The old page's listener registration finally resolves.
    firstListener.resolve({ remove: vi.fn() })
    await settle()

    expect(camera.stop).toHaveBeenCalledTimes(stopsAfterNewStart)
    expect(camera.start).toHaveBeenCalledTimes(1)
  })

  it('starts a new page\'s camera only after the old page has finished stopping it', async () => {
    const first = mountScan()
    await settle()
    expect(camera.start).toHaveBeenCalledTimes(1)

    // The old page's cleanup hangs on stopping the barcode scanner.
    const slowBarcodeStop = deferred<undefined>()
    camera.stopBarcodeScanner.mockImplementationOnce(() => slowBarcodeStop.promise)
    first.unmount()
    apps.splice(apps.indexOf(first), 1)

    mountScan()
    await settle()
    expect(camera.start).toHaveBeenCalledTimes(1)

    slowBarcodeStop.resolve(undefined)
    await settle()

    expect(camera.start).toHaveBeenCalledTimes(2)
    const lastStop = Math.max(...camera.stop.mock.invocationCallOrder)
    const lastStart = Math.max(...camera.start.mock.invocationCallOrder)
    expect(lastStop).toBeLessThan(lastStart)
    // The old page's cleanup must not hide the new page's preview.
    expect(document.documentElement.classList.contains('camera-preview-active')).toBe(true)
    expect(document.body.classList.contains('camera-preview-active')).toBe(true)
  })

  it('does nothing once left while the session lookup is still pending', async () => {
    const lookup = deferred<{ data: { session: null } }>()
    session.getSession.mockImplementationOnce(() => lookup.promise)
    const { markNativePreviewConfirmed } = await import('../src/services/previewConfirmation.ts')
    markNativePreviewConfirmed('capgo://preview/channel?appId=com.example.app&channel=beta')
    route.query = { preview: 'capgo://preview/channel?appId=com.example.app&channel=beta' }

    const page = mountScan()
    await settle()
    page.unmount()
    apps.splice(apps.indexOf(page), 1)

    lookup.resolve({ data: { session: null } })
    await settle()

    expect(camera.start).not.toHaveBeenCalled()
    expect(updater.getLatest).not.toHaveBeenCalled()
    expect(updater.download).not.toHaveBeenCalled()
    expect(updater.startPreviewSession).not.toHaveBeenCalled()
  })

  it('waits for a pending start, then re-places the preview where the frame moved', async () => {
    const firstStart = deferred<object>()
    camera.start.mockImplementationOnce(() => firstStart.promise)

    mountScan()
    await settle()
    expect(camera.start).toHaveBeenCalledTimes(1)
    expect(camera.start.mock.calls[0][0]).toMatchObject({ y: 100 })

    // The native tabbar inset lands while the camera is still starting.
    frameTop = 160
    window.dispatchEvent(new Event('resize'))
    await new Promise(resolve => setTimeout(resolve, 200))
    await settle()
    expect(camera.stop).not.toHaveBeenCalled()

    firstStart.resolve({})
    await settle()
    await new Promise(resolve => setTimeout(resolve, 200))
    await settle()

    expect(camera.stop).toHaveBeenCalledTimes(1)
    expect(camera.start).toHaveBeenCalledTimes(2)
    expect(camera.start.mock.calls[1][0]).toMatchObject({ y: 160 })
  })

  it('preserves an unsubmitted manual URL draft when a frame relayout restarts the preview', async () => {
    mountScan()
    await settle()
    expect(camera.start).toHaveBeenCalledTimes(1)

    const input = document.querySelector<HTMLInputElement>('#manual-url')
    expect(input).not.toBeNull()
    input!.value = 'capgo://preview/channel?appId=com.example.app&channel=beta'
    input!.dispatchEvent(new Event('input', { bubbles: true }))
    await settle()

    frameTop = 180
    window.dispatchEvent(new Event('resize'))
    await new Promise(resolve => setTimeout(resolve, 200))
    await settle()

    expect(camera.start).toHaveBeenCalledTimes(2)
    expect(input!.value).toBe('capgo://preview/channel?appId=com.example.app&channel=beta')
  })

  it.each([
    {
      detail: 'Bundle 12345',
      label: 'bundle',
      url: 'capacitor://localhost/preview/bundle?appId=com.example.app&versionId=12345',
    },
    {
      detail: 'Channel beta',
      label: 'channel',
      url: 'capacitor://localhost/preview/channel?appId=com.example.app&channel=beta&channelId=7',
    },
  ])('accepts a Capacitor localhost $label preview query link and opens confirmation', async ({ detail, url }) => {
    route.query = { preview: url }

    mountScan()
    await settle()

    expect(document.querySelector('[role="alert"]')).toBeNull()
    const dialog = document.querySelector('[role="dialog"]')
    expect(dialog).not.toBeNull()
    expect(dialog?.textContent).toContain('com.example.app')
    expect(dialog?.textContent).toContain(detail)
  })
})
