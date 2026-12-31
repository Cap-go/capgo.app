// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, nextTick } from 'vue'
import AccountDisabled from '../src/pages/accountDisabled.vue'

const rpc = vi.hoisted(() => vi.fn())
vi.mock('~/services/console', () => ({ useConsole: () => ({ rpc }) }))
vi.mock('~/services/support', () => ({ openSupport: vi.fn() }))
vi.mock('~/stores/main', () => ({ useMainStore: () => ({ auth: { id: 'test-user' } }) }))
vi.mock('vue-router', () => ({ useRoute: () => ({ query: {} }), useRouter: () => ({}) }))
vi.mock('vue-i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }))

function mountPage() {
  const root = document.createElement('div')
  const app = createApp(AccountDisabled)
  app.component('i18n-t', () => null)
  app.component('LangSelector', () => null)
  app.component('AuthPageShell', (_, { slots }) => slots.default?.())
  app.mount(root)
  expect(rpc).toHaveBeenCalledWith('get_account_removal_date')
  return { root, unmount: () => app.unmount() }
}

describe('disabled account countdown', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    rpc.mockReset()
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  it.each(['success', 'error', 'rejection'])('ignores a late %s after leaving the page', async (outcome) => {
    const pending = Promise.withResolvers<unknown>()
    rpc.mockReturnValue(pending.promise)
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const interval = vi.spyOn(globalThis, 'setInterval')
    const { unmount } = mountPage()
    unmount()

    if (outcome === 'rejection')
      pending.reject(new Error('offline'))
    else if (outcome === 'error')
      pending.resolve({ error: { message: 'unavailable' } })
    else
      pending.resolve({ data: new Date(Date.now() + 10000).toISOString() })

    await nextTick()
    expect(interval).not.toHaveBeenCalled()
    expect(log).not.toHaveBeenCalled()
  })

  it('updates once a second while mounted and stops on unmount', async () => {
    rpc.mockResolvedValue({ data: new Date(Date.now() + 10000).toISOString() })
    const { root, unmount } = mountPage()
    await vi.advanceTimersByTimeAsync(0)
    expect(root.textContent).toContain('10 seconds')
    await vi.advanceTimersByTimeAsync(1000)
    expect(root.textContent).toContain('9 seconds')
    unmount()
    expect(vi.getTimerCount()).toBe(0)
  })
})
