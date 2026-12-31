// @vitest-environment happy-dom

import type { App } from 'vue'
import { createPinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, nextTick } from 'vue'
import { createI18n } from 'vue-i18n'
import { createMemoryHistory, createRouter } from 'vue-router'
import { toast } from 'vue-sonner'
import ConsoleUpdatePrompt from '~/components/changelog/ConsoleUpdatePrompt.vue'
import { setLastSeenConsoleVersion } from '~/services/changelog'
import { useDialogV2Store } from '~/stores/dialogv2'

vi.mock('vue-sonner', () => ({ toast: vi.fn() }))
vi.mock('~/services/capgoApi', () => ({ invokeCapgoApi: vi.fn() }))
vi.mock('~/components/changelog/ChangelogDigestCard.vue', () => ({ default: { render: () => null } }))

const interval = 10 * 60_000
const fetchVersion = vi.fn(async () => Response.json({ version: '1.0.0' }))
let app: App | undefined
let visibility: DocumentVisibilityState

function delayNextVersion(version: string) {
  fetchVersion.mockImplementationOnce(async () => {
    await new Promise(resolve => setTimeout(resolve, 5_000))
    return Response.json({ version })
  })
}

async function setVisibility(state: DocumentVisibilityState) {
  visibility = state
  document.dispatchEvent(new Event('visibilitychange'))
  await nextTick()
}

async function checkOnReturn(version: string | null) {
  await setVisibility('hidden')
  if (version)
    fetchVersion.mockResolvedValueOnce(Response.json({ version }))
  else
    fetchVersion.mockRejectedValueOnce(new TypeError('Offline'))
  await setVisibility('visible')
  await vi.advanceTimersByTimeAsync(0)
}

async function mountPrompt(path = '/apps') {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/:pathMatch(.*)*', component: {} }],
  })
  await router.push(path)
  const pinia = createPinia()
  app = createApp(ConsoleUpdatePrompt)
    .use(pinia)
    .use(router)
    .use(createI18n({
      legacy: false,
      locale: 'en',
      missingWarn: false,
      messages: { en: { 'console-update-title': '{version}' } },
    }))
  app.mount('#app')
  await vi.advanceTimersByTimeAsync(0)
  return { dialog: useDialogV2Store(pinia), router }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubEnv('VITE_APP_VERSION', '1.0.0')
  vi.stubGlobal('fetch', fetchVersion)
  visibility = 'visible'
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility)
  document.body.innerHTML = '<div id="app"></div><div id="dialog-v2-content"></div>'
})

afterEach(() => {
  app?.unmount()
  app = undefined
  document.body.replaceChildren()
  sessionStorage.clear()
  localStorage.clear()
  vi.restoreAllMocks()
  vi.resetAllMocks()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('console update checks', () => {
  it('checks on mount and every ten visible minutes, pausing until each return', async () => {
    await mountPrompt()
    expect(fetchVersion).toHaveBeenCalledTimes(1)
    expect(fetchVersion).toHaveBeenCalledWith(expect.stringMatching(/^\/version\.json\?ts=/), { cache: 'no-store' })
    await vi.advanceTimersByTimeAsync(interval)
    expect(fetchVersion).toHaveBeenCalledTimes(2)
    for (const count of [2, 4]) {
      await setVisibility('hidden')
      await vi.advanceTimersByTimeAsync(48 * interval)
      expect(fetchVersion).toHaveBeenCalledTimes(count)
      await setVisibility('visible')
      expect(fetchVersion).toHaveBeenCalledTimes(count + 1)
      await vi.advanceTimersByTimeAsync(interval)
      expect(fetchVersion).toHaveBeenCalledTimes(count + 2)
    }
    app?.unmount()
    app = undefined
    await setVisibility('hidden')
    await setVisibility('visible')
    await vi.advanceTimersByTimeAsync(interval)
    expect(fetchVersion).toHaveBeenCalledTimes(6)
  })

  it('keeps the what’s new toast on a hidden mount and waits for visibility to check', async () => {
    setLastSeenConsoleVersion('0.9.0')
    visibility = 'hidden'
    await mountPrompt()
    await vi.advanceTimersByTimeAsync(2 * interval)
    expect(fetchVersion).not.toHaveBeenCalled()
    await setVisibility('visible')
    expect(fetchVersion).toHaveBeenCalledTimes(1)
    expect(toast).toHaveBeenCalledTimes(1)
  })

  it('checks again on return even if a slow request is still in flight', async () => {
    delayNextVersion('1.0.0')
    const { dialog } = await mountPrompt()
    await checkOnReturn('1.1.0')
    expect(dialog.dialogOptions.id).toBe('console-update-available')
    await vi.advanceTimersByTimeAsync(5_000)
    expect(dialog.showDialog).toBe(true)
    expect(fetchVersion).toHaveBeenCalledTimes(2)
  })

  it('ignores a version that arrives after unmount', async () => {
    delayNextVersion('1.1.0')
    const { dialog } = await mountPrompt()
    app?.unmount()
    app = undefined
    await vi.advanceTimersByTimeAsync(5_000)
    expect(dialog.showDialog).toBe(false)
  })

  it('ignores an older response after Later but still offers a subsequent rollback', async () => {
    delayNextVersion('1.1.0')
    const { dialog } = await mountPrompt()
    await checkOnReturn('1.2.0')
    expect(dialog.showDialog).toBe(true)
    await dialog.closeDialog(dialog.dialogOptions.buttons?.find(button => button.role === 'cancel'))
    await vi.advanceTimersByTimeAsync(5_000)
    expect(dialog.showDialog).toBe(false)

    fetchVersion.mockResolvedValueOnce(Response.json({ version: '1.1.0' }))
    await vi.advanceTimersByTimeAsync(interval)
    expect(dialog.showDialog).toBe(true)
  })

  it('ignores an older response when the latest check found the running version', async () => {
    delayNextVersion('1.1.0')
    const { dialog } = await mountPrompt()
    await setVisibility('hidden')
    await setVisibility('visible')
    await vi.advanceTimersByTimeAsync(5_000)
    expect(dialog.showDialog).toBe(false)
  })

  it.each(['fails', 'stalls'])('accepts a slow success when the return check %s', async (outcome) => {
    delayNextVersion('1.1.0')
    const { dialog } = await mountPrompt()
    await setVisibility('hidden')
    if (outcome === 'fails')
      fetchVersion.mockRejectedValueOnce(new TypeError('Offline'))
    else
      fetchVersion.mockImplementationOnce(() => new Promise<Response>(() => {}))
    await setVisibility('visible')
    await vi.advanceTimersByTimeAsync(5_000)
    expect(fetchVersion).toHaveBeenCalledTimes(2)
    expect(dialog.showDialog).toBe(true)
  })

  it('retries an offline return on the next visible poll and respects Later', async () => {
    const { dialog } = await mountPrompt()
    await setVisibility('hidden')
    fetchVersion.mockRejectedValueOnce(new TypeError('Offline'))
    fetchVersion.mockImplementation(async () => Response.json({ version: '1.1.0' }))
    await setVisibility('visible')
    await vi.advanceTimersByTimeAsync(interval - 1)
    expect(dialog.showDialog).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(dialog.dialogOptions.id).toBe('console-update-available')
    await dialog.closeDialog(dialog.dialogOptions.buttons?.find(button => button.role === 'cancel'))
    await setVisibility('hidden')
    await setVisibility('visible')
    await vi.advanceTimersByTimeAsync(0)
    expect(dialog.showDialog).toBe(false)
  })

  it('defers a release found on return through sign-in and an existing dialog', async () => {
    const { dialog, router } = await mountPrompt('/login')
    await checkOnReturn('1.2.0')
    expect(dialog.showDialog).toBe(false)
    dialog.openDialog({ id: 'existing' })
    await router.push('/apps')
    expect(dialog.dialogOptions.id).toBe('existing')
    await dialog.closeDialog()
    await vi.advanceTimersByTimeAsync(400)
    expect(dialog.dialogOptions.id).toBe('console-update-available')
  })

  it('drops a release withdrawn during sign-in', async () => {
    const { dialog, router } = await mountPrompt('/login')
    await checkOnReturn('1.1.0')
    await checkOnReturn('1.0.0')
    await router.push('/apps')
    expect(dialog.showDialog).toBe(false)
  })

  it.each(['before', 'after'])('drops a release withdrawn %s the other dialog closes', async (when) => {
    const { dialog } = await mountPrompt()
    dialog.openDialog({ id: 'existing' })
    await checkOnReturn('1.1.0')
    if (when === 'before')
      await checkOnReturn('1.0.0')
    expect(dialog.dialogOptions.id).toBe('existing')
    await dialog.closeDialog()
    if (when === 'after') {
      await vi.advanceTimersByTimeAsync(200)
      await checkOnReturn('1.0.0')
    }
    await vi.advanceTimersByTimeAsync(400)
    expect(dialog.showDialog).toBe(false)
  })

  it.each([null, '1.2.0'])('keeps the latest confirmed release queued after a check returns %s', async (version) => {
    const { dialog } = await mountPrompt()
    dialog.openDialog({ id: 'existing' })
    await checkOnReturn('1.1.0')
    await checkOnReturn(version)
    await dialog.closeDialog()
    await vi.advanceTimersByTimeAsync(400)
    expect(dialog.dialogOptions.title).toBe(version ?? '1.1.0')
  })

  it.each([
    { check: '1.0.0', expected: null },
    { check: '1.2.0', expected: '1.2.0' },
    { check: '1.3.0', expected: '1.3.0' },
    { check: '1.1.0', expected: '1.1.0' },
    { check: null, expected: '1.2.0' },
  ])('keeps the active dialog but resumes only the eligible release after /mcp (check $check)', async ({ check, expected }) => {
    const { dialog, router } = await mountPrompt()
    await checkOnReturn('1.2.0')
    await checkOnReturn(check)
    expect(dialog.showDialog).toBe(true)
    expect(dialog.dialogOptions.title).toBe('1.2.0')

    await router.push('/mcp')
    await dialog.closeDialog() // App.vue closes the shared dialog on auth routes.
    await vi.advanceTimersByTimeAsync(400)
    expect(dialog.showDialog).toBe(false)
    await router.push('/apps')
    expect(dialog.showDialog).toBe(expected !== null)
    if (expected)
      expect(dialog.dialogOptions.title).toBe(expected)
  })

  it('does not resume a previously dismissed replacement after /mcp', async () => {
    const { dialog, router } = await mountPrompt()
    await checkOnReturn('1.1.0')
    await dialog.closeDialog(dialog.dialogOptions.buttons?.find(button => button.role === 'cancel'))
    await checkOnReturn('1.2.0')
    expect(dialog.dialogOptions.title).toBe('1.2.0')
    await checkOnReturn('1.1.0')
    await router.push('/mcp')
    await dialog.closeDialog()
    await router.push('/apps')
    expect(dialog.showDialog).toBe(false)
  })
})
