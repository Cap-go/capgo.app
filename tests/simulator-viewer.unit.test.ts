// @vitest-environment happy-dom
import { Capacitor } from '@capacitor/core'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createApp, defineComponent, nextTick } from 'vue'
import SimulatorLayer from '../src/components/dashboard/SimulatorLayer.vue'
import { useSimulatorViewerStatus } from '../src/composables/useSimulatorViewerStatus'
import { clearSimulatorSessions, forgetSimulator, rememberSimulator, runningSimulators } from '../src/services/simulatorSessions'
import { openNativeSimulator, openSimulator, simulatorViewer, simulatorVisible, toggleSimulatorViewer } from '../src/services/simulatorViewer'

const getSession = vi.hoisted(() => vi.fn(async () => ({ data: { session: null as { access_token: string } | null } })))
vi.mock('~/services/consoleApiHost', () => ({ getConsoleApiHost: () => 'https://api.example.com' }))
vi.mock('~/services/console', () => ({
  useConsole: () => ({ auth: { getSession } }),
}))
vi.mock('vue-i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }))
vi.mock('@capacitor/core', () => ({ Capacitor: { isNativePlatform: vi.fn(() => true) } }))

const url = 'https://ios-emulator.capgo.app/s/example/?platform=android'

afterEach(() => {
  clearSimulatorSessions()
  getSession.mockReset()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('simulator viewer', () => {
  it('keeps a single frame across hide and reopen, then dismisses without stopping', async () => {
    const external = vi.spyOn(window, 'open').mockReturnValue(null)
    openSimulator('app', 'test', url)
    expect(external).not.toHaveBeenCalled()
    const host = document.createElement('div')
    host.id = 'app'
    const opener = document.createElement('button')
    document.body.appendChild(opener)
    document.body.appendChild(host)
    opener.focus()
    const app = createApp(SimulatorLayer, { url })
    app.mount(host)
    try {
      await nextTick()
      const dialog = document.querySelector('dialog')!
      expect(host.inert).toBe(true)
      expect(dialog.contains(document.activeElement)).toBe(true)
      const frame = dialog.querySelector('iframe')
      expect(frame?.src).toBe(url)
      const resize = dialog.querySelector<HTMLButtonElement>('[aria-label="simulator-shrink"]')!
      resize.focus()
      resize.click()
      await nextTick()
      expect(document.activeElement).toBe(resize)
      expect(dialog.getAttribute('aria-modal')).toBe('false')
      expect(host.inert).toBe(false)
      expect(dialog.open).toBe(true)
      expect(dialog.querySelector('iframe')).toBe(frame)
      dialog.querySelector<HTMLButtonElement>('[aria-label="simulator-expand"]')!.click()
      await nextTick()
      await nextTick()
      expect(document.activeElement).toBe(resize)
      expect(host.inert).toBe(true)
      expect(dialog.querySelector('iframe')).toBe(frame)
      expect(simulatorViewer.value?.url).toBe(url)
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
      await nextTick()
      expect(simulatorVisible.value).toBe(false)
      expect(dialog.open).toBe(false)
      expect(host.inert).toBe(false)
      expect(document.activeElement).toBe(opener)
      const toggle = host.querySelector('button')!
      toggle.focus()
      toggle.click()
      await nextTick()
      expect(simulatorVisible.value).toBe(true)
      expect(dialog.querySelector('iframe')).toBe(frame)
      dialog.querySelector<HTMLButtonElement>('[aria-label="simulator-hide"]')!.click()
      await nextTick()
      expect(document.activeElement).toBe(toggle)
      toggle.click()
      await nextTick()
      dialog.querySelector<HTMLButtonElement>('[aria-label="simulator-shrink"]')!.click()
      await nextTick()
      toggle.blur()
      const hide = dialog.querySelector<HTMLButtonElement>('[aria-label="simulator-hide"]')!
      hide.focus()
      hide.click()
      await nextTick()
      await nextTick()
      expect(document.activeElement).toBe(toggle)
      toggle.click()
      await nextTick()
      await nextTick()
      expect(document.activeElement).toBe(dialog.querySelector('[aria-label="simulator-expand"]'))
      expect(dialog.querySelector('iframe')).toBe(frame)
      dialog.querySelector<HTMLButtonElement>('[aria-label="simulator-dismiss"]')!.click()
      expect(simulatorViewer.value).toBeUndefined()
    }
    finally {
      app.unmount()
      host.remove()
      opener.remove()
    }
  })

  it('clears only the stopped session and resets with the account', () => {
    openSimulator('app', 'a', url)
    openSimulator('app', 'b', url)
    forgetSimulator('app', 'a')
    expect(simulatorViewer.value?.id).toBe('b')
    forgetSimulator('app', 'b')
    expect(simulatorVisible.value).toBe(false)
    openSimulator('app', 'b', url)
    clearSimulatorSessions()
    expect(simulatorViewer.value).toBeUndefined()
  })

  it.each([
    { trigger: 'timer', status: 200, tracked: false },
    { trigger: 'reopen', status: 200, tracked: false },
    { trigger: 'reopen', status: 402, tracked: true },
  ])('dismisses the viewer on $trigger with HTTP $status and preserves stoppable sessions', async ({ trigger, status, tracked }) => {
    vi.useFakeTimers()
    getSession.mockResolvedValue({ data: { session: { access_token: 'fixture' } } })
    const lookup = vi.fn().mockRejectedValue(new TypeError('offline'))
    vi.stubGlobal('fetch', lookup)
    rememberSimulator('app', { id: 'expired', url })
    openNativeSimulator('app', 'expired', url)
    toggleSimulatorViewer()
    const app = createApp(defineComponent({
      setup() {
        useSimulatorViewerStatus()
        return () => null
      },
    }))
    app.mount(document.createElement('div'))
    try {
      await vi.advanceTimersByTimeAsync(1000)
      expect(lookup).toHaveBeenCalledWith('https://api.example.com/private/simulator/expired?app_id=app', expect.any(Object))
      expect(simulatorViewer.value?.id).toBe('expired')
      lookup.mockResolvedValueOnce(Response.json(status === 402 ? { error: 'payment_required' } : { data: { status: 'stopped' } }, { status }))
      if (trigger === 'reopen')
        toggleSimulatorViewer()
      await vi.advanceTimersByTimeAsync(trigger === 'timer' ? 30_000 : 0)
      expect(simulatorViewer.value).toBeUndefined()
      expect(runningSimulators('app')).toEqual(tracked ? [{ id: 'expired', url }] : [])
    }
    finally {
      app.unmount()
    }
  })

  it('accepts a slow stopped response without overlapping the next poll', async () => {
    vi.useFakeTimers()
    getSession.mockResolvedValue({ data: { session: { access_token: 'fixture' } } })
    const lookup = vi.fn(() => new Promise<Response>((resolve) => {
      setTimeout(() => resolve(Response.json({ data: { status: 'stopped' } })), 32_000)
    }))
    vi.stubGlobal('fetch', lookup)
    rememberSimulator('app', { id: 'slow', url })
    openNativeSimulator('app', 'slow', url)
    const app = createApp(defineComponent({
      setup() {
        useSimulatorViewerStatus()
        return () => null
      },
    }))
    app.mount(document.createElement('div'))
    try {
      await vi.advanceTimersByTimeAsync(30_000)
      expect(lookup).toHaveBeenCalledOnce()
      expect(simulatorVisible.value).toBe(true)
      await vi.advanceTimersByTimeAsync(2000)
      expect(simulatorViewer.value).toBeUndefined()
      expect(runningSimulators('app')).toEqual([])
    }
    finally {
      app.unmount()
    }
  })

  it('tolerates replica lag but closes a persistently missing session', async () => {
    vi.useFakeTimers()
    getSession.mockResolvedValue({ data: { session: { access_token: 'fixture' } } })
    const lookup = vi.fn()
      .mockResolvedValueOnce(Response.json({ error: 'not_found' }, { status: 400 }))
      .mockResolvedValueOnce(Response.json({ data: { status: 'starting' } }))
      .mockResolvedValueOnce(Response.json({ data: { status: 'in-progress' } }))
      .mockResolvedValueOnce(Response.json({ error: 'not_found' }, { status: 404 }))
    vi.stubGlobal('fetch', lookup)
    openNativeSimulator('app', 'fresh', url)
    const app = createApp(defineComponent({
      setup() {
        useSimulatorViewerStatus()
        return () => null
      },
    }))
    app.mount(document.createElement('div'))
    try {
      await vi.advanceTimersByTimeAsync(60_000)
      expect(lookup).toHaveBeenCalledTimes(3)
      expect(simulatorVisible.value).toBe(true)
      await vi.advanceTimersByTimeAsync(30_000)
      expect(simulatorViewer.value).toBeUndefined()
    }
    finally {
      app.unmount()
    }
  })

  it('keeps web launches explicit', () => {
    vi.mocked(Capacitor.isNativePlatform).mockReturnValue(false)
    const external = vi.spyOn(window, 'open').mockReturnValue(null)
    expect(openNativeSimulator('app', 'a', url)).toBe(false)
    expect(external).not.toHaveBeenCalled()
    openSimulator('app', 'a', url)
    expect(external).toHaveBeenCalledWith(url, '_blank', 'noopener,noreferrer')
  })
})
