// @vitest-environment happy-dom

import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import { useDismissedAlertsStore } from '../src/stores/dismissedAlerts'

vi.mock('~/stores/main', () => ({
  useMainStore: () => ({ auth: { id: 'user-1' }, user: undefined }),
}))

const STORAGE_KEY = 'capgo-dismissed-alerts-v3'

describe('dismissed alerts store', () => {
  beforeEach(() => {
    localStorage.clear()
    setActivePinia(createPinia())
  })

  it('keeps a marker another tab stored before this tab synced', async () => {
    const store = useDismissedAlertsStore()
    // Another tab wrote, and this tab has not processed the storage event yet.
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ 'user-1': { 'deploy:other': '2026-12-10T10:00:00Z' } }))

    store.dismiss('deploy:this', '2026-12-11T10:00:00Z')
    await nextTick()

    const stored = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}')
    expect(stored['user-1']).toEqual({ 'deploy:other': '2026-12-10T10:00:00Z', 'deploy:this': '2026-12-11T10:00:00Z' })
  })

  it('keeps compatibility occurrences another tab cleared', () => {
    const store = useDismissedAlertsStore()
    store.dismissCompat('com.demo', ['t@10000000'])
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ 'user-1': { 'compat:com.demo': JSON.stringify(['t@10000000', 't@20000000']) } }))

    store.dismissCompat('com.demo', ['t@30000000'])

    expect(store.isCompatDismissed('com.demo', ['t@10000000', 't@20000000', 't@30000000'])).toBe(true)
  })
})
