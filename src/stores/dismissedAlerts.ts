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

  // Compatibility alerts compare by time so resolving the newest event does not
  // bring back older events that were already cleared.
  function isCompatDismissed(appId: string, latestAt: string | null | undefined) {
    const cleared = markers.value[compatKey(appId)]
    if (!cleared || !latestAt)
      return false
    return Date.parse(latestAt) <= Date.parse(cleared)
  }

  function dismissCompat(appId: string, latestAt: string | null | undefined) {
    if (latestAt)
      dismiss(compatKey(appId), latestAt)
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
