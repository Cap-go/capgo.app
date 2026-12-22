import { parsePreviewDeepLink, stripNativeConfirmedPreviewParam } from '~/services/previewLinks'

const NATIVE_PREVIEW_CONFIRMATION_TTL_MS = 60_000
const PENDING_NATIVE_PREVIEW_NAV_KEY = 'capgo.pending_preview_navigation'

const confirmedNativePreviewKeys = new Map<string, number>()

function purgeExpiredNativePreviewConfirmations() {
  const now = Date.now()
  for (const [key, expiresAt] of confirmedNativePreviewKeys) {
    if (expiresAt <= now)
      confirmedNativePreviewKeys.delete(key)
  }
}

function previewConfirmationKey(value: string) {
  const withoutParam = stripNativeConfirmedPreviewParam(value)
  return parsePreviewDeepLink(withoutParam) ? withoutParam : undefined
}

export function markNativePreviewConfirmed(value: string) {
  purgeExpiredNativePreviewConfirmations()
  const key = previewConfirmationKey(value)
  if (key)
    confirmedNativePreviewKeys.set(key, Date.now() + NATIVE_PREVIEW_CONFIRMATION_TTL_MS)
}

export function setPendingNativePreviewNavigation(previewUrl: string) {
  try {
    sessionStorage.setItem(PENDING_NATIVE_PREVIEW_NAV_KEY, previewUrl)
  }
  catch {
    // Ignore storage failures; the in-memory grant still gates confirmation.
  }
}

export function clearPendingNativePreviewNavigation(previewUrl?: string) {
  try {
    if (previewUrl && sessionStorage.getItem(PENDING_NATIVE_PREVIEW_NAV_KEY) !== previewUrl)
      return
    sessionStorage.removeItem(PENDING_NATIVE_PREVIEW_NAV_KEY)
  }
  catch {
    // Ignore storage failures.
  }
}

function hasPendingNativePreviewNavigation(previewUrl: string) {
  try {
    return sessionStorage.getItem(PENDING_NATIVE_PREVIEW_NAV_KEY) === previewUrl
  }
  catch {
    return false
  }
}

export function shouldRestoreNativePreviewGrantOnLaunchReplay(strippedPreviewUrl: string) {
  return hasPendingNativePreviewNavigation(strippedPreviewUrl) && !peekNativePreviewConfirmed(strippedPreviewUrl)
}

export function takeNativePreviewConfirmed(value: string) {
  purgeExpiredNativePreviewConfirmations()
  const key = previewConfirmationKey(value)
  if (!key)
    return false

  const expiresAt = confirmedNativePreviewKeys.get(key)
  if (!expiresAt || expiresAt <= Date.now()) {
    confirmedNativePreviewKeys.delete(key)
    return false
  }

  confirmedNativePreviewKeys.delete(key)
  clearPendingNativePreviewNavigation(key)
  return true
}

export function peekNativePreviewConfirmed(value: string) {
  purgeExpiredNativePreviewConfirmations()
  const key = previewConfirmationKey(value)
  if (!key)
    return false

  const expiresAt = confirmedNativePreviewKeys.get(key)
  if (!expiresAt || expiresAt <= Date.now()) {
    confirmedNativePreviewKeys.delete(key)
    return false
  }

  return true
}

export function revokeNativePreviewConfirmed(value: string) {
  purgeExpiredNativePreviewConfirmations()
  const key = previewConfirmationKey(value)
  if (key) {
    confirmedNativePreviewKeys.delete(key)
    clearPendingNativePreviewNavigation(key)
  }
}

export function resetNativePreviewConfirmationForTests() {
  confirmedNativePreviewKeys.clear()
}
