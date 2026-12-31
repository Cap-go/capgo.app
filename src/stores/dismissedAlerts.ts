import { useLocalStorage } from '@vueuse/core'
import { defineStore } from 'pinia'
import { computed } from 'vue'
import { isSameOccurrence } from '~/services/compatibilityEvents'
import { useMainStore } from '~/stores/main'

type Markers = Record<string, string>
type MarkerUpdate = (draft: Markers) => void

const STORAGE_KEY = 'capgo-dismissed-alerts-v3'

function compatKey(appId: string) {
  return `compat:${appId}`
}

function deployKey(appId: string) {
  return `deploy:${appId}`
}

// The primary release marker stays scoped to its channel and version.
function releaseKey(appId: string, channelId: string, versionName: string) {
  return `release:${appId}:${channelId}:${versionName}`
}

// ReleaseBanner writes version|channel|timestamp. Only use the time to
// choose the primary marker, never to infer which releases were cleared.
function releaseTime(marker: string | undefined) {
  if (typeof marker !== 'string' || !marker.includes('|'))
    return Number.NaN
  return Date.parse(marker.slice(marker.lastIndexOf('|') + 1))
}

function isMarkersByUser(value: unknown): value is Record<string, Markers> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseOccurrences(cleared: string | undefined): string[] {
  if (!cleared)
    return []
  try {
    const parsed: unknown = JSON.parse(cleared)
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string') : []
  }
  catch {
    // Unreadable marker: treat it as nothing cleared.
    return []
  }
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
  const byUser = useLocalStorage<Record<string, Markers>>(STORAGE_KEY, {})
  const userId = computed(() => main.auth?.id ?? main.user?.id ?? '')
  const markers = computed<Markers>(() => (userId.value ? byUser.value[userId.value] ?? {} : {}))

  // Another tab may have written after this tab last synced, so writes merge
  // into what is stored now, not only into the in-memory copy.
  function storedByUser(): Record<string, Markers> {
    try {
      const raw = globalThis.localStorage?.getItem(STORAGE_KEY)
      const parsed: unknown = raw ? JSON.parse(raw) : null
      if (isMarkersByUser(parsed))
        return { ...byUser.value, ...parsed }
    }
    catch {
      // Storage unavailable or unreadable: the in-memory copy is the best we have.
      return byUser.value
    }
    return byUser.value
  }

  let pending: MarkerUpdate[] | undefined

  function updateMarkers(update: MarkerUpdate) {
    if (!userId.value)
      return
    if (pending) {
      pending.push(update)
      return
    }
    const latest = storedByUser()
    const next = { ...latest[userId.value] }
    update(next)
    byUser.value = { ...latest, [userId.value]: next }
  }

  // Each banner decides whether it is visible. Collect its synchronous
  // dismissal so all visible banners share one fresh storage snapshot.
  function batchDismiss(dismissBanners: () => void) {
    if (pending)
      return dismissBanners()
    const user = userId.value
    const updates: MarkerUpdate[] = []
    pending = updates
    try {
      dismissBanners()
    }
    finally {
      pending = undefined
    }
    if (updates.length && userId.value === user) {
      updateMarkers((draft) => {
        for (const update of updates)
          update(draft)
      })
    }
  }

  function dismiss(key: string, marker: string) {
    updateMarkers((draft) => {
      // Another tab may already have cleared a newer bundle for this app.
      if (key.startsWith('deploy:') && Date.parse(draft[key]) > Date.parse(marker))
        return
      // Tabs can clear the same version in either order. Keep the latest
      // release as primary and remember the other exact dismissal.
      const previous = draft[key]
      if (key.startsWith('release:') && previous && previous !== marker) {
        const previousTime = releaseTime(previous)
        const incomingTime = releaseTime(marker)
        if (Number.isFinite(previousTime) && Number.isFinite(incomingTime)) {
          const [primary, earlier] = previousTime >= incomingTime ? [previous, marker] : [marker, previous]
          const earlierKey = `earlier:${key}`
          const cleared = new Set(parseOccurrences(draft[earlierKey]))
          cleared.add(earlier)
          cleared.delete(primary)
          draft[key] = primary
          draft[earlierKey] = JSON.stringify([...cleared])
          return
        }
      }
      draft[key] = marker
    })
  }

  function isDismissed(key: string, marker: string) {
    return markers.value[key] === marker
      || (key.startsWith('release:') && parseOccurrences(markers.value[`earlier:${key}`]).includes(marker))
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

  // Compatibility alerts remember the occurrences that were cleared, not a
  // time. An occurrence id is its channel transition plus when it happened (see
  // occurrenceId()), so it does not depend on which platform rows are open: a
  // cleared occurrence stays hidden when platform rows join or resolve, even
  // if a refresh never saw them together, while a new occurrence shows again.
  function isCompatDismissed(appId: string, occurrenceIds: readonly string[]) {
    if (occurrenceIds.length === 0)
      return false
    const cleared = parseOccurrences(markers.value[compatKey(appId)])
    if (cleared.length === 0)
      return false
    return occurrenceIds.every(id => cleared.some(clearedId => isSameOccurrence(clearedId, id)))
  }

  // VueUse persists on the next tick. Separate updates would reread the same
  // stored markers and could overwrite earlier dismissals from this click.
  function dismissCompatBatch(alerts: readonly { appId: string, occurrenceIds: readonly string[] }[]) {
    const byKey = new Map<string, Set<string>>()
    for (const { appId, occurrenceIds } of alerts) {
      if (occurrenceIds.length === 0)
        continue
      const key = compatKey(appId)
      const ids = byKey.get(key) ?? new Set<string>()
      for (const id of occurrenceIds)
        ids.add(id)
      byKey.set(key, ids)
    }
    if (byKey.size === 0)
      return

    updateMarkers((draft) => {
      for (const [key, ids] of byKey) {
        for (const id of parseOccurrences(draft[key]))
          ids.add(id)
        draft[key] = JSON.stringify([...ids].sort((a, b) => a.localeCompare(b)))
      }
    })
  }

  function dismissCompat(appId: string, occurrenceIds: readonly string[]) {
    dismissCompatBatch([{ appId, occurrenceIds }])
  }

  return {
    deployKey,
    releaseKey,
    batchDismiss,
    dismiss,
    isDismissed,
    isDismissedUntilNewer,
    isCompatDismissed,
    dismissCompat,
    dismissCompatBatch,
  }
})
