import type { CapgoPushNotificationSchema } from '@capgo/capacitor-notifications'
import { expect, it, vi } from 'vitest'
import { setupNativeNotifications } from '../src/services/nativeNotifications.ts'

const bridge = vi.hoisted(() => ({
  push: undefined as ((notification: CapgoPushNotificationSchema) => void) | undefined,
  getInfo: vi.fn(async () => ({ id: 'com.example.test' })),
  getState: vi.fn(async () => ({ isActive: false })),
  triggerUpdateCheck: vi.fn(async () => ({ status: 'installed' })),
  completeBackgroundNotification: vi.fn(async () => {}),
}))

// Exercise the workspace plugin's real listener set and completion guard.
vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => true, getPlatform: () => 'ios', isPluginAvailable: () => true },
  registerPlugin: (name: string) => {
    if (name === 'CapacitorUpdater')
      return { triggerUpdateCheck: bridge.triggerUpdateCheck }
    return {
      async addListener(event: string, callback: (notification: CapgoPushNotificationSchema) => void) {
        if (event === 'backgroundNotification')
          bridge.push = callback
        return { remove: async () => {} }
      },
      getBadge: async () => ({ count: 0 }),
      completeBackgroundNotification: bridge.completeBackgroundNotification,
    }
  },
}))
vi.mock('@capacitor/app', () => ({ App: bridge }))
vi.mock('~/services/capgoApi', () => ({ invokeCapgoApi: vi.fn() }))
vi.mock('~/services/console', () => ({ getConsoleApiHost: () => 'https://example.test' }))

it('handles each fallback push once before and after retrying native setup', async () => {
  bridge.getInfo.mockRejectedValueOnce(new Error('App info unavailable'))
  expect(await setupNativeNotifications()).toBeNull()

  const data = { capgoAction: 'update_check', capgoNativeUpdateCheck: 'unsupported' }
  bridge.push!({ id: 'cold', backgroundTaskId: 'cold', data })
  await vi.waitFor(() => expect(bridge.completeBackgroundNotification).toHaveBeenCalledWith({ backgroundTaskId: 'cold', result: 'newData' }))

  expect(await setupNativeNotifications()).toBe('com.example.test')
  bridge.push!({ id: 'retry', backgroundTaskId: 'retry', data })
  await vi.waitFor(() => expect(bridge.completeBackgroundNotification).toHaveBeenCalledWith({ backgroundTaskId: 'retry', result: 'newData' }))
  expect(bridge.getState).toHaveBeenCalledTimes(2)
  expect(bridge.triggerUpdateCheck).toHaveBeenCalledTimes(2)
  expect(bridge.completeBackgroundNotification).toHaveBeenCalledTimes(2)
})
