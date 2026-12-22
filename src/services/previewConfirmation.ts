import { parsePreviewDeepLink, stripNativeConfirmedPreviewParam } from '~/services/previewLinks'

const NATIVE_PREVIEW_CONFIRMATION_TTL_MS = 60_000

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
  if (key)
    confirmedNativePreviewKeys.delete(key)
}

export function resetNativePreviewConfirmationForTests() {
  confirmedNativePreviewKeys.clear()
}
