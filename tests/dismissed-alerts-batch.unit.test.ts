// @vitest-environment happy-dom

import { createPinia, disposePinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import { useDismissedAlertsStore } from '../src/stores/dismissedAlerts'

const main = vi.hoisted(() => ({ auth: { id: 'user-1' } }))
vi.mock('~/stores/main', () => ({ useMainStore: () => main }))

const STORAGE_KEY = 'capgo-dismissed-alerts-v3'

describe('batch alert dismissals', () => {
  let pinia: ReturnType<typeof createPinia>

  beforeEach(() => {
    localStorage.clear()
    main.auth.id = 'user-1'
    pinia = createPinia()
    setActivePinia(pinia)
  })

  afterEach(() => {
    vi.restoreAllMocks()
    disposePinia(pinia)
  })

  it('merges all visible apps into one fresh snapshot before VueUse flushes', async () => {
    const store = useDismissedAlertsStore()
    // Another tab wrote these markers before this tab saw its storage event.
    const existing = {
      'deploy:a': '2026-12-01',
      'release:b:1:1.0': '2026-12-02',
      'future:c': 'opaque',
      'compat:untouched': '["prior"]',
    }
    const other = { 'compat:a': '["other"]' }
    localStorage.setItem(STORAGE_KEY, JSON.stringify({
      'user-1': { ...existing, 'compat:a': '["old","old"]', 'compat:b': 'invalid' },
      'user-2': other,
    }))
    const read = vi.spyOn(localStorage, 'getItem')

    store.dismissCompatBatch([
      { appId: 'a', occurrenceIds: ['second', 'second'] },
      { appId: 'b', occurrenceIds: ['new'] },
      { appId: 'a', occurrenceIds: ['first', 'old'] },
      { appId: 'empty', occurrenceIds: [] },
    ])

    expect(read).toHaveBeenCalledExactlyOnceWith(STORAGE_KEY)
    expect(store.isCompatDismissed('a', ['old', 'first', 'second'])).toBe(true)
    expect(store.isCompatDismissed('b', ['new'])).toBe(true)
    await nextTick()
    expect(JSON.parse(localStorage.getItem(STORAGE_KEY)!)).toEqual({
      'user-1': { ...existing, 'compat:a': '["first","old","second"]', 'compat:b': '["new"]' },
      'user-2': other,
    })
  })

  it('keeps a newer deployment cleared in another tab when only the deployment banner is visible', async () => {
    const store = useDismissedAlertsStore()
    const key = store.deployKey('a')
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ 'user-1': { [key]: '2026-12-11' } }))

    store.batchDismiss(() => store.dismiss(key, '2026-12-10'))
    await nextTick()

    expect(store.isDismissedUntilNewer(key, '2026-12-11')).toBe(true)
    expect(store.isDismissedUntilNewer(key, '2026-12-12')).toBe(false)
    expect(JSON.parse(localStorage.getItem(STORAGE_KEY)!)['user-1'][key]).toBe('2026-12-11')
  })

  it.each(['older', 'newer'])('keeps both releases cleared when another tab dismissed the %s release first', async (first) => {
    const store = useDismissedAlertsStore()
    const key = store.releaseKey('a', '1', '1.0')
    const newer = '1.0|1|2026-12-10T09:50:00Z'
    const older = '1.0|1|2026-12-10T09:30:00Z'
    const rollout = '1.0|1|2026-12-10T09:00:00Z'
    const next = '1.0|1|2026-12-10T10:00:00Z'
    const other = { [key]: next }
    localStorage.setItem(STORAGE_KEY, JSON.stringify({
      'user-1': { [key]: first === 'older' ? older : newer },
      'user-2': other,
    }))

    store.batchDismiss(() => store.dismiss(key, first === 'older' ? newer : older))
    await nextTick()

    expect(JSON.parse(localStorage.getItem(STORAGE_KEY)!)['user-1'][key]).toBe(newer)
    expect(store.isDismissed(key, newer)).toBe(true)
    expect(store.isDismissed(key, older)).toBe(true)
    // An unseen rollout can fall back to an earlier upload time.
    expect(store.isDismissed(key, rollout)).toBe(false)
    store.dismiss(key, rollout)
    await nextTick()
    expect(store.isDismissed(key, rollout)).toBe(true)
    expect(store.isDismissed(key, older)).toBe(true)
    expect(store.isDismissed(key, newer)).toBe(true)
    expect(store.isDismissed(key, next)).toBe(false)
    store.dismiss(key, next)
    await nextTick()
    expect(store.isDismissed(key, newer)).toBe(true)
    expect(store.isDismissed(key, next)).toBe(true)

    // Repeated dismissals must not duplicate history or the primary marker.
    store.batchDismiss(() => {
      for (const marker of [older, newer, rollout, next])
        store.dismiss(key, marker)
    })
    await nextTick()
    const stored = JSON.parse(localStorage.getItem(STORAGE_KEY)!)
    expect(stored['user-1'][key]).toBe(next)
    expect(JSON.parse(stored['user-1'][`earlier:${key}`]).sort()).toEqual([rollout, older, newer])
    expect(stored['user-2']).toEqual(other)
  })

  it('skips empty batches and empty occurrences', async () => {
    const store = useDismissedAlertsStore()
    const read = vi.spyOn(localStorage, 'getItem')
    const write = vi.spyOn(localStorage, 'setItem')
    store.dismissCompatBatch([])
    store.dismissCompatBatch([{ appId: 'a', occurrenceIds: [] }])
    await nextTick()
    expect(read).not.toHaveBeenCalled()
    expect(write).not.toHaveBeenCalled()
  })

  it('does not store dismissals without a signed-in user', async () => {
    main.auth.id = ''
    const store = useDismissedAlertsStore()
    const write = vi.spyOn(localStorage, 'setItem')
    store.dismissCompatBatch([{ appId: 'a', occurrenceIds: ['new'] }])
    await nextTick()
    expect(write).not.toHaveBeenCalled()
    expect(store.isCompatDismissed('a', ['new'])).toBe(false)
  })

  it('keeps in-memory markers if storage cannot be read or written', async () => {
    const store = useDismissedAlertsStore()
    store.dismissCompat('a', ['previous'])
    await nextTick()
    const failure = new Error('Storage unavailable')
    vi.spyOn(localStorage, 'getItem').mockImplementationOnce(() => { throw failure })
    vi.spyOn(localStorage, 'setItem').mockImplementationOnce(() => { throw failure })
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})

    store.dismissCompatBatch([
      { appId: 'a', occurrenceIds: ['next'] },
      { appId: 'b', occurrenceIds: ['new'] },
    ])
    await nextTick()
    expect(log).toHaveBeenCalledWith(failure)
    expect(store.isCompatDismissed('a', ['previous', 'next'])).toBe(true)
    expect(store.isCompatDismissed('b', ['new'])).toBe(true)
  })
})
