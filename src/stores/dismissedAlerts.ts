import { useLocalStorage } from '@vueuse/core'
import { defineStore } from 'pinia'

/**
 * Bell-menu notifications are derived from live state (open compatibility
 * events, a bundle waiting to be deployed, a recent release), so "clear" cannot
 * delete anything server-side. Instead each alert records a marker of what it
 * showed when cleared; it stays hidden until that marker changes, so a newer
 * event, bundle or release shows again.
 */
export const useDismissedAlertsStore = defineStore('dismissed-alerts', () => {
  const markers = useLocalStorage<Record<string, string>>('capgo-dismissed-alerts', {})

  function compatKey(appId: string) {
    return `compat:${appId}`
  }

  function deployKey(appId: string) {
    return `deploy:${appId}`
  }

  function releaseKey(appId: string) {
    return `release:${appId}`
  }

  function dismiss(key: string, marker: string) {
    markers.value = { ...markers.value, [key]: marker }
  }

  function isDismissed(key: string, marker: string) {
    return markers.value[key] === marker
  }

  // Compatibility alerts remember which occurrences were cleared, not a time:
  // resolving one does not bring back the others, and any problem the user has
  // not cleared shows again, even one older than those cleared (an event the
  // channel strategy made a problem later, or a row committed after the clear).
  function isCompatDismissed(appId: string, occurrenceIds: readonly string[]) {
    const cleared = markers.value[compatKey(appId)]
    if (!cleared || occurrenceIds.length === 0)
      return false
    const clearedIds = new Set(cleared.split(','))
    return occurrenceIds.every(id => clearedIds.has(id))
  }

  function dismissCompat(appId: string, occurrenceIds: readonly string[]) {
    if (occurrenceIds.length > 0)
      dismiss(compatKey(appId), [...occurrenceIds].sort().join(','))
  }

  return {
    deployKey,
    releaseKey,
    dismiss,
    isDismissed,
    isCompatDismissed,
    dismissCompat,
  }
})
