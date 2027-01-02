// @vitest-environment happy-dom
import { Capacitor } from '@capacitor/core'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createApp, nextTick } from 'vue'
import SimulatorLayer from '../src/components/dashboard/SimulatorLayer.vue'
import { clearSimulatorSessions, forgetSimulator } from '../src/services/simulatorSessions'
import { openNativeSimulator, openSimulator, simulatorViewer, simulatorVisible } from '../src/services/simulatorViewer'

vi.mock('vue-i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }))
vi.mock('@capacitor/core', () => ({ Capacitor: { isNativePlatform: vi.fn(() => true) } }))

const url = 'https://ios-emulator.capgo.app/s/example/?platform=android'

afterEach(() => {
  clearSimulatorSessions()
  vi.restoreAllMocks()
})

describe('simulator viewer', () => {
  it('keeps a single frame across hide and reopen, then dismisses without stopping', async () => {
    const external = vi.spyOn(window, 'open').mockReturnValue(null)
    openSimulator('test', url)
    expect(external).not.toHaveBeenCalled()
    const host = document.createElement('div')
    const app = createApp(SimulatorLayer, { url })
    app.mount(host)
    try {
      const frame = host.querySelector('iframe')
      expect(frame?.src).toBe(url)
      const toggle = host.querySelector('button')!
      toggle.click()
      await nextTick()
      expect(simulatorVisible.value).toBe(false)
      expect(host.querySelector('section')?.style.display).toBe('none')
      toggle.click()
      await nextTick()
      expect(simulatorVisible.value).toBe(true)
      expect(host.querySelector('iframe')).toBe(frame)
      host.querySelector<HTMLButtonElement>('[aria-label="simulator-dismiss"]')!.click()
      expect(simulatorViewer.value).toBeUndefined()
    }
    finally {
      app.unmount()
    }
  })

  it('clears only the stopped session and resets with the account', () => {
    openSimulator('a', url)
    openSimulator('b', url)
    forgetSimulator('app', 'a')
    expect(simulatorViewer.value?.id).toBe('b')
    forgetSimulator('app', 'b')
    expect(simulatorVisible.value).toBe(false)
    openSimulator('b', url)
    clearSimulatorSessions()
    expect(simulatorViewer.value).toBeUndefined()
  })

  it('keeps web launches explicit', () => {
    vi.mocked(Capacitor.isNativePlatform).mockReturnValue(false)
    const external = vi.spyOn(window, 'open').mockReturnValue(null)
    expect(openNativeSimulator('a', url)).toBe(false)
    expect(external).not.toHaveBeenCalled()
    openSimulator('a', url)
    expect(external).toHaveBeenCalledWith(url, '_blank', 'noopener,noreferrer')
  })
})
