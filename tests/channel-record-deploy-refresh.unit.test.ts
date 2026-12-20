// @vitest-environment happy-dom

import type { App } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, defineComponent, nextTick } from 'vue'
import { createI18n } from 'vue-i18n'
import { useChannelRecord } from '../src/composables/useChannelRecord'
import { useAppAlertsStore } from '../src/stores/appAlerts'
import { useAppDetailStore } from '../src/stores/appDetail'

const mocks = vi.hoisted(() => ({
  single: vi.fn(),
}))

vi.mock('~/services/console', () => ({
  useConsole: () => ({
    from: () => ({
      select: () => ({
        eq: () => ({
          single: mocks.single,
        }),
      }),
    }),
  }),
}))

let mountedApp: App | undefined
let container: HTMLDivElement

beforeEach(() => {
  vi.clearAllMocks()
  container = document.createElement('div')
  document.body.appendChild(container)
})

afterEach(() => {
  mountedApp?.unmount()
  mountedApp = undefined
  container.remove()
  vi.restoreAllMocks()
})

describe('useChannelRecord global deployment refresh', () => {
  it('reloads the active channel and updates cached appDetail state when its app is deployed', async () => {
    mocks.single
      .mockResolvedValueOnce({
        data: { id: 42, name: 'production', app_id: 'com.example.app', version: { id: 100, name: '1.0.0' } },
        error: null,
      })
      .mockResolvedValueOnce({
        data: { id: 42, name: 'production', app_id: 'com.example.app', version: { id: 101, name: '1.1.0' } },
        error: null,
      })

    let record!: ReturnType<typeof useChannelRecord<{ id: number, name?: string | null, app_id?: string, version?: { id: number, name: string } }>>
    const pinia = createPinia()
    setActivePinia(pinia)

    const Host = defineComponent({
      setup() {
        record = useChannelRecord()
        return () => null
      },
    })

    mountedApp = createApp(Host)
    mountedApp.use(pinia)
    mountedApp.use(createI18n({ legacy: false, locale: 'en', messages: { en: { channel: 'Channel' } } }))
    mountedApp.mount(container)

    await record.load(42)
    expect(record.channel.value?.version?.name).toBe('1.0.0')

    const alertsStore = useAppAlertsStore()
    const detailStore = useAppDetailStore()

    // Deployment for a different app does not reload this channel or clear its cache.
    alertsStore.notifyDeployed('com.other.app')
    await nextTick()
    expect(mocks.single).toHaveBeenCalledTimes(1)
    expect(detailStore.currentChannelId).toBe(42)

    // Deployment for the active app clears stale cache and force-reloads the channel row.
    alertsStore.notifyDeployed('com.example.app')
    await nextTick()
    await Promise.resolve()
    await nextTick()

    expect(mocks.single).toHaveBeenCalledTimes(2)
    expect(record.channel.value?.version?.name).toBe('1.1.0')
    expect(detailStore.currentChannelId).toBe(42)
  })
})
