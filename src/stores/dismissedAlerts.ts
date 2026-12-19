import { useLocalStorage } from '@vueuse/core'
import { defineStore } from 'pinia'
import { computed } from 'vue'
import { useMainStore } from '~/stores/main'

type Markers = Record<string, string>

function compatKey(appId: string) {
  return `compat:${appId}`
}

function deployKey(appId: string) {
  return `deploy:${appId}`
}

// One marker per channel and version, so clearing one does not overwrite another.
function releaseKey(appId: string, channelId: string, versionName: string) {
  return `release:${appId}:${channelId}:${versionName}`
}

function compareRowIds(a: string, b: string) {
  return Number(a) - Number(b) || a.localeCompare(b)
}

/**
 * Bell-menu notifications are derived from live state (open compatibility
 * events, a bundle waiting to be deployed, a recent release), so "clear" cannot
 * delete anything server-side. Instead each alert records a marker of what it
 * showed when cleared; it stays hidden until something newer happens.
 *
 * Markers are kept per signed-in user, so clearing on a shared browser profile
 * does not hide notifications from another account.
 */
export const useDismissedAlertsStore = defineStore('dismissed-alerts', () => {
  const main = useMainStore()
  const byUser = useLocalStorage<Record<string, Markers>>('capgo-dismissed-alerts-v2', {})
  const userId = computed(() => main.auth?.id ?? main.user?.id ?? '')
  const markers = computed<Markers>(() => (userId.value ? byUser.value[userId.value] ?? {} : {}))

  function dismiss(key: string, marker: string) {
    if (!userId.value)
      return
    byUser.value = { ...byUser.value, [userId.value]: { ...markers.value, [key]: marker } }
  }

  function isDismissed(key: string, marker: string) {
    return markers.value[key] === marker
  }

  // Hidden while the current item is not newer than the one cleared.
  function isDismissedUntilNewer(key: string, createdAt: string) {
    const cleared = markers.value[key]
    if (!cleared)
      return false
    const clearedTime = Date.parse(cleared)
    const currentTime = Date.parse(createdAt)
    if (Number.isNaN(clearedTime) || Number.isNaN(currentTime))
      return false
    return currentTime <= clearedTime
  }

  // Compatibility alerts remember the event rows that were cleared, not a time.
  // Each occurrence id lists its open rows ("40+41", see occurrenceId()). An
  // occurrence stays cleared while any of its rows was cleared, so resolving
  // some platforms of a cleared occurrence does not bring it back, while a new
  // occurrence (only new rows) shows again.
  function clearedRows(appId: string) {
    const cleared = markers.value[compatKey(appId)]
    return new Set(cleared ? cleared.split(',').filter(Boolean) : [])
  }

  function isCompatDismissed(appId: string, occurrenceIds: readonly string[]) {
    if (occurrenceIds.length === 0)
      return false
    const rows = clearedRows(appId)
    if (rows.size === 0)
      return false
    return occurrenceIds.every(id => id.split('+').some(row => rows.has(row)))
  }

  // Adds to what was cleared before, so earlier cleared occurrences stay hidden.
  function dismissCompat(appId: string, occurrenceIds: readonly string[]) {
    if (occurrenceIds.length === 0)
      return
    const rows = clearedRows(appId)
    for (const id of occurrenceIds) {
      for (const row of id.split('+')) {
        if (row)
          rows.add(row)
      }
    }
    dismiss(compatKey(appId), [...rows].sort(compareRowIds).join(','))
  }

  // A row that joins a cleared occurrence later (another platform) is hidden by
  // the shared-row match; remember it too, so resolving the originally cleared
  // rows does not bring the occurrence back.
  function rememberClearedRows(appId: string, occurrenceIds: readonly string[]) {
    const rows = clearedRows(appId)
    if (rows.size === 0)
      return
    let changed = false
    for (const id of occurrenceIds) {
      const ids = id.split('+').filter(Boolean)
      if (!ids.some(row => rows.has(row)))
        continue
      for (const row of ids) {
        if (!rows.has(row)) {
          rows.add(row)
          changed = true
        }
      }
    }
    if (changed)
      dismiss(compatKey(appId), [...rows].sort(compareRowIds).join(','))
  }

  return {
    deployKey,
    rememberClearedRows,
    releaseKey,
    dismiss,
    isDismissed,
    isDismissedUntilNewer,
    isCompatDismissed,
    dismissCompat,
  }
})
