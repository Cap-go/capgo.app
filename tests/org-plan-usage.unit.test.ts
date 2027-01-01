// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { effectScope, reactive, ref } from 'vue'
import { useOrgPlanUsage } from '../src/composables/useOrgPlanUsage'

const lookup = vi.hoisted(() => vi.fn())
vi.mock('~/services/console', () => ({ getPlanUsagePercent: lookup }))
vi.mock('~/stores/main', () => ({ useMainStore: () => main }))

const main = reactive<{ user: { id: string } | null }>({ user: null })
const interval = 10 * 60 * 1000
const eightHours = 48 * interval
let scope: ReturnType<typeof effectScope>

function visibility(state: 'visible' | 'hidden') {
  Object.defineProperty(document, 'visibilityState', { value: state, configurable: true })
  document.dispatchEvent(new Event('visibilitychange'))
}

function mount(orgId = ref('org-a'), stats = ref('stats-0')) {
  return scope.run(() => useOrgPlanUsage(orgId, stats))!.usage
}

describe('plan usage warning refresh', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    visibility('visible')
    // Each test has a separate user in the shared cache.
    main.user = { id: crypto.randomUUID() }
    lookup.mockReset().mockResolvedValue({ mau_percent: 85 })
    scope = effectScope()
  })

  afterEach(() => {
    scope.stop()
    vi.useRealTimers()
    Reflect.deleteProperty(document, 'visibilityState')
  })

  it.each([1, 2])('skips hidden polls and catches up once for %i banner(s)', async (count) => {
    // Keep requests in flight across simultaneous timer callbacks.
    let percent = 85
    lookup.mockImplementation(() => new Promise(resolve => setTimeout(() => resolve({ mau_percent: percent }), 100)))
    const banners = Array.from({ length: count }, () => mount())
    await vi.advanceTimersByTimeAsync(100)
    expect(lookup).toHaveBeenCalledTimes(1)

    visibility('hidden')
    await vi.advanceTimersByTimeAsync(eightHours)
    expect(lookup).toHaveBeenCalledTimes(1)

    // A billing cycle can roll over without a new stats key.
    percent = 2
    visibility('visible')
    await vi.advanceTimersByTimeAsync(100)
    expect(lookup).toHaveBeenCalledTimes(2)
    for (const usage of banners)
      expect(usage.value).toEqual({ mau_percent: 2 })

    await vi.advanceTimersByTimeAsync(eightHours)
    expect(lookup).toHaveBeenCalledTimes(2 + 48)
  })

  it('keeps the original deadline on quick switches and resets it after a missed poll', async () => {
    mount()
    visibility('hidden')
    await vi.advanceTimersByTimeAsync(interval - 1)
    visibility('visible')
    visibility('hidden')
    visibility('visible')
    expect(lookup).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(lookup).toHaveBeenCalledTimes(2)

    visibility('hidden')
    await vi.advanceTimersByTimeAsync(2 * interval - 1)
    visibility('visible')
    await vi.advanceTimersByTimeAsync(interval - 1)
    expect(lookup).toHaveBeenCalledTimes(3)
    await vi.advanceTimersByTimeAsync(1)
    expect(lookup).toHaveBeenCalledTimes(4)
  })

  it('shares a slow resume across switches, caches a dropped connection as null and retries', async () => {
    const usage = mount()
    visibility('hidden')
    await vi.advanceTimersByTimeAsync(interval)
    const pending = Promise.withResolvers<never>()
    lookup.mockReturnValueOnce(pending.promise)
    visibility('visible')
    visibility('hidden')
    visibility('visible')
    await vi.advanceTimersByTimeAsync(interval)
    expect(lookup).toHaveBeenCalledTimes(2)
    pending.reject(new TypeError('Network error'))
    await vi.advanceTimersByTimeAsync(0)
    expect(usage.value).toBeNull()

    visibility('hidden')
    visibility('visible')
    expect(lookup).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(interval)
    expect(lookup).toHaveBeenCalledTimes(3)
    expect(usage.value).toEqual({ mau_percent: 85 })
  })

  it('refreshes changed stats even when hidden and ignores late replies after account changes', async () => {
    const org = ref('org-a')
    const stats = ref('stats-0')
    const usage = mount(org, stats)
    await vi.advanceTimersByTimeAsync(0)
    visibility('hidden')
    const pending = Promise.withResolvers<unknown>()
    lookup.mockReturnValueOnce(pending.promise)
    stats.value = 'stats-1'
    await vi.advanceTimersByTimeAsync(0)
    expect(lookup).toHaveBeenCalledTimes(2)

    main.user = null
    await vi.advanceTimersByTimeAsync(0)
    expect(usage.value).toBeNull()
    lookup.mockResolvedValueOnce({ mau_percent: 10 })
    main.user = { id: 'another-user' }
    await vi.advanceTimersByTimeAsync(0)
    expect(usage.value).toEqual({ mau_percent: 10 })
    pending.resolve({ mau_percent: 99 })
    await vi.advanceTimersByTimeAsync(0)
    visibility('visible')
    expect(usage.value).toEqual({ mau_percent: 10 })
    expect(lookup).toHaveBeenCalledTimes(3)

    const otherOrg = Promise.withResolvers<unknown>()
    lookup.mockReturnValueOnce(otherOrg.promise)
    org.value = 'org-b'
    await vi.advanceTimersByTimeAsync(0)
    expect(lookup).toHaveBeenLastCalledWith('org-b')
    expect(usage.value).toBeNull()
    org.value = 'org-a'
    await vi.advanceTimersByTimeAsync(0)
    otherOrg.resolve({ mau_percent: 99 })
    await vi.advanceTimersByTimeAsync(0)
    expect(usage.value).toEqual({ mau_percent: 10 })
    expect(lookup).toHaveBeenCalledTimes(4)
  })

  it('stops both scheduled and visibility refreshes on disposal', async () => {
    mount()
    scope.stop()
    await vi.advanceTimersByTimeAsync(interval)
    visibility('hidden')
    visibility('visible')
    expect(lookup).toHaveBeenCalledTimes(1)
  })
})
