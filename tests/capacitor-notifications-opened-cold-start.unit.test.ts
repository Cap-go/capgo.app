import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { CapgoNotificationOpenedEvent } from '../packages/capacitor-notifications/src/definitions.ts'

const openedEvent: CapgoNotificationOpenedEvent = {
  notification: { id: 'n-cold', title: 'Hello', data: {} },
  actionId: 'tap',
}

const mocks = vi.hoisted(() => ({
  nativeListeners: new Map<string, (payload: unknown) => void>(),
}))

vi.mock('@capacitor/core', () => ({
  Capacitor: {
    getPlatform: () => 'ios',
    isNativePlatform: () => true,
    isPluginAvailable: () => false,
  },
  registerPlugin: () => ({
    addListener: vi.fn(async (eventName: string, callback: (payload: unknown) => void) => {
      mocks.nativeListeners.set(eventName, callback)
      return {
        remove: vi.fn(async () => {
          mocks.nativeListeners.delete(eventName)
        }),
      }
    }),
    getBadge: vi.fn(async () => ({ count: 0 })),
    setBadge: vi.fn(async () => {}),
    getNativeInstallId: vi.fn(async () => ({ installId: 'install-1' })),
    createDefaultChannel: vi.fn(async () => {}),
  }),
}))

describe('capacitor-notifications notificationOpened cold start', () => {
  beforeEach(() => {
    vi.resetModules()
    mocks.nativeListeners.clear()
  })

  it('delivers the retained event to the first listener only once', async () => {
    const { CapgoNotifications } = await import('../packages/capacitor-notifications/src/index.ts')

    await CapgoNotifications.configure({ appId: 'com.test.app', serverUrl: 'https://api.example.test/' })

    const bridgeCallback = mocks.nativeListeners.get('notificationOpened')
    expect(bridgeCallback).toBeDefined()
    bridgeCallback!(openedEvent)

    const first = vi.fn()
    const second = vi.fn()
    await CapgoNotifications.addListener('notificationOpened', first)
    expect(first).toHaveBeenCalledTimes(1)
    expect(first).toHaveBeenCalledWith(openedEvent)
    expect(second).not.toHaveBeenCalled()

    await CapgoNotifications.addListener('notificationOpened', second)
    expect(second).not.toHaveBeenCalled()
    expect(first).toHaveBeenCalledTimes(1)
  })
})