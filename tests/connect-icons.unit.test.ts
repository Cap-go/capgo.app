// @vitest-environment happy-dom

import { afterEach, describe, expect, it, vi } from 'vitest'
import { createApp, nextTick } from 'vue'
import Connect from '../src/pages/connect.vue'

const mocks = vi.hoisted(() => ({
  order: vi.fn(),
  sign: vi.fn(),
  apps: [] as { id: string, icon: string | null }[],
}))
vi.mock('vue-i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }))
vi.mock('~/services/apikeys', () => ({ createAiApiKey: vi.fn() }))
vi.mock('~/stores/organization', () => ({
  isAdminRole: () => true,
  useOrganizationStore: () => ({
    organizations: [{ gid: 'org', name: 'Example' }],
    dedupFetchOrganizations: async () => {},
    refreshOrganizationLogos: async () => {},
  }),
}))
vi.mock('~/services/console', () => ({
  useConsole: () => {
    const query = { from: () => query, select: () => query, in: () => query, order: mocks.order }
    return query
  },
}))
vi.mock('~/services/storage', () => ({
  resolveImagePath: (path: string | null) => ({ normalized: path, shouldSign: path?.startsWith('private/') }),
  createSignedImageUrl: mocks.sign,
}))
vi.mock('~/components/connect/ConnectAppPicker.vue', () => ({
  default: {
    props: ['apps'],
    setup(props: { apps: typeof mocks.apps }) {
      return () => {
        mocks.apps = props.apps
        return null
      }
    },
  },
}))

let app: ReturnType<typeof createApp> | undefined
afterEach(() => {
  app?.unmount()
  app = undefined
  mocks.apps = []
  vi.resetAllMocks()
})

async function mount() {
  const container = document.createElement('div')
  app = createApp(Connect)
  app.mount(container)
  const toggle = async () => {
    container.querySelector<HTMLButtonElement>('button[aria-pressed]')!.click()
    await new Promise(resolve => setTimeout(resolve, 0))
  }
  await toggle()
  return toggle
}

describe('Connect app icons', () => {
  it('patches only the first matching row and keeps fallbacks on failed or empty signatures', async () => {
    mocks.order.mockResolvedValue({ data: [
      { id: null, icon_url: 'private/skip' },
      { id: 'a', icon_url: null },
      { id: 'b', icon_url: 'private/b' },
      { id: 'a', icon_url: 'https://example.com/a.png' },
      { id: 'c', icon_url: 'private/c' },
      { id: 'd', icon_url: 'private/d' },
    ] })
    mocks.sign.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(null).mockResolvedValueOnce('signed')
    await mount()
    expect(mocks.sign).toHaveBeenCalledTimes(3)
    expect(mocks.apps.map(a => a.icon)).toEqual(['https://example.com/a.png', null, null, null, 'signed'])
  })

  it('ignores late signatures after reloading the same ID and after unmount', async () => {
    const first = Promise.withResolvers<string>()
    const second = Promise.withResolvers<string>()
    const pending = { id: 'a', icon_url: 'private/a' }
    const ready = { id: 'b', icon_url: 'https://example.com/b.png' }
    mocks.order.mockResolvedValueOnce({ data: [ready, pending] }).mockResolvedValueOnce({ data: [pending, ready] })
    mocks.sign.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    const toggle = await mount()
    await toggle()
    await toggle()
    expect(mocks.sign).toHaveBeenCalledTimes(2)
    const current = mocks.apps
    expect(current.map(a => a.id)).toEqual(['a', 'b'])
    first.resolve('stale')
    await nextTick()
    expect(current.map(a => a.icon)).toEqual([null, ready.icon_url])
    app!.unmount()
    app = undefined
    second.resolve('late')
    await nextTick()
    expect(current.map(a => a.icon)).toEqual([null, ready.icon_url])
  })
})
