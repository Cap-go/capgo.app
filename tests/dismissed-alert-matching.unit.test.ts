// @vitest-environment happy-dom

import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { reactive } from 'vue'
import { isSameOccurrence } from '../src/services/compatibilityEvents'
import { useDismissedAlertsStore } from '../src/stores/dismissedAlerts'

const main = reactive({ auth: { id: 'user-1' } })
vi.mock('~/stores/main', () => ({ useMainStore: () => main }))

function setup(marker: string) {
  localStorage.setItem('capgo-dismissed-alerts-v3', JSON.stringify({
    'user-1': { 'compat:demo': marker },
  }))
  return useDismissedAlertsStore()
}

describe('compatibility alert matching', () => {
  beforeEach(() => {
    localStorage.clear()
    main.auth.id = 'user-1'
    setActivePinia(createPinia())
  })

  it('keeps every cleared timestamp without extending the gap through live rows', () => {
    const store = setup(JSON.stringify(['a@1', 'b@2', 't@10000', 't@14000']))
    const live = reactive(['a@1', 'b@2', 't@5000', 't@19000'])
    expect(store.isCompatDismissed('demo', live)).toBe(true)
    live.push('t@19001')
    expect(store.isCompatDismissed('demo', live)).toBe(false)
    live.pop()
    live.unshift('t@4999')
    expect(store.isCompatDismissed('demo', live)).toBe(false)
  })

  it('agrees with pairwise matching for malformed ids and embedded separators', () => {
    const cleared = ['first', 'a@b@10000', 'a@c@20000', 'plain', '@0', 'bad@NaN', 'empty@', 't@1e4']
    const store = setup(JSON.stringify([...cleared, null, 123]))
    for (const id of [...cleared, 'a@b@5000', 'a@b@20000', 'a@10000', '@1', 'plain@0', 'bad@1', 'empty@1', 't@12000', '123']) {
      // Include enough exact matches to exercise the index on the final id.
      expect(store.isCompatDismissed('demo', ['first', 'plain', '@0', id]), id).toBe(cleared.some(other => isSameOccurrence(other, id)))
    }
  })

  it('finds shifted rows in an unordered history of the same transition', () => {
    const times = Array.from({ length: 101 }, (_, i) => (i * 37 % 101) * 60000)
    const cleared = times.map(time => `same@${time}`)
    const store = setup(JSON.stringify(['same@invalid', ...cleared]))
    const live = times.map((time, i) => `same@${time + (i % 2 ? 5000 : -5000)}`)
    expect(store.isCompatDismissed('demo', live)).toBe(true)
    expect(store.isCompatDismissed('demo', [...live, 'same@5001'])).toBe(false)
  })

  it('rechecks markers for the current app and signed-in user', () => {
    const store = setup(JSON.stringify(['a@1', 'b@2']))
    const live = ['a@1', 'b@3']
    expect(store.isCompatDismissed('demo', live)).toBe(true)
    expect(store.isCompatDismissed('other', live)).toBe(false)
    main.auth.id = 'user-2'
    expect(store.isCompatDismissed('demo', live)).toBe(false)
    main.auth.id = 'user-1'
    expect(store.isCompatDismissed('demo', live)).toBe(true)
    expect(store.isCompatDismissed('demo', [])).toBe(false)
  })

  it.each(['invalid', '{}', '[]', '[null, 1]'])('ignores unusable markers (%s)', (marker) => {
    expect(setup(marker).isCompatDismissed('demo', ['a@1'])).toBe(false)
  })
})
