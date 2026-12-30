// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { hideLoader, showLoader } from '../src/services/loader'

const native = vi.hoisted(() => ({ isNativePlatform: vi.fn(() => false), hide: vi.fn(), show: vi.fn() }))

vi.mock('@capacitor/core', () => ({ Capacitor: { isNativePlatform: native.isNativePlatform } }))
vi.mock('@capacitor/splash-screen', () => ({ SplashScreen: { hide: native.hide, show: native.show } }))

const loader = () => document.querySelector('#app-loader')!
const computed = () => {
  const { display, visibility } = getComputedStyle(loader())
  return { display, visibility }
}
const hidden = { display: 'none', visibility: 'hidden' }
const shown = { display: 'flex', visibility: 'visible' }

describe('startup loader', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    native.isNativePlatform.mockReturnValue(false)
    const html = new DOMParser().parseFromString(readFileSync('index.html', 'utf8'), 'text/html')
    document.head.innerHTML = html.querySelector('style')!.outerHTML
    document.body.innerHTML = html.querySelector('#app-loader')!.outerHTML
  })

  it('leaves rendering when hidden, so its infinite animations stop, and comes back when shown', async () => {
    await hideLoader()
    expect(computed()).toEqual(hidden)
    await hideLoader()
    expect(computed()).toEqual(hidden)
    await showLoader()
    // playwright/e2e/startup-loader.spec.ts replays this exact style in a real browser.
    expect(loader().getAttribute('style')).toBe('visibility: visible;')
    expect(computed()).toEqual(shown)
    await hideLoader()
    expect(computed()).toEqual(hidden)
  })

  it('drives the splash screen on native platforms only', async () => {
    await hideLoader()
    await showLoader()
    expect(native.hide).not.toHaveBeenCalled()
    expect(native.show).not.toHaveBeenCalled()
    native.isNativePlatform.mockReturnValue(true)
    await showLoader()
    await hideLoader()
    expect(native.show).toHaveBeenCalledOnce()
    expect(native.hide).toHaveBeenCalledOnce()
  })
})
