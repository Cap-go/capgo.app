import { parsePreviewDeepLink, stripNativeConfirmedPreviewParam } from '~/services/previewLinks'

const confirmedNativePreviewKeys = new Set<string>()

function previewConfirmationKey(value: string) {
  const withoutParam = stripNativeConfirmedPreviewParam(value)
  return parsePreviewDeepLink(withoutParam) ? withoutParam : undefined
}

export function markNativePreviewConfirmed(value: string) {
  const key = previewConfirmationKey(value)
  if (key)
    confirmedNativePreviewKeys.add(key)
}

export function takeNativePreviewConfirmed(value: string) {
  const key = previewConfirmationKey(value)
  if (!key || !confirmedNativePreviewKeys.has(key))
    return false

  confirmedNativePreviewKeys.delete(key)
  return true
}

export function peekNativePreviewConfirmed(value: string) {
  const key = previewConfirmationKey(value)
  return !!key && confirmedNativePreviewKeys.has(key)
}

export function resetNativePreviewConfirmationForTests() {
  confirmedNativePreviewKeys.clear()
}
