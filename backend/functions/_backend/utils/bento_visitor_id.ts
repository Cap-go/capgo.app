/** Bento visitor ids are UUID-shaped (dashed) or 32 hex chars (footer unsubscribe links). */
const VISITOR_UUID_DASHED_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const VISITOR_UUID_HEX32_RE = /^[0-9a-f]{32}$/i

export function isBentoVisitorId(value: string): boolean {
  const trimmed = value.trim()
  return VISITOR_UUID_DASHED_RE.test(trimmed) || VISITOR_UUID_HEX32_RE.test(trimmed)
}

/** Bento `GET /fetch/subscribers` matches the stored visitor id format, so preserve caller format. */
export function normalizeBentoVisitorId(value: string): string | null {
  const trimmed = value.trim().toLowerCase()
  if (VISITOR_UUID_HEX32_RE.test(trimmed) || VISITOR_UUID_DASHED_RE.test(trimmed))
    return trimmed
  return null
}

function formatDashedVisitorUuid(hex32: string): string {
  return `${hex32.slice(0, 8)}-${hex32.slice(8, 12)}-${hex32.slice(12, 16)}-${hex32.slice(16, 20)}-${hex32.slice(20)}`
}

/** Share one rate-limit bucket across dashed and compact 32-hex forms of the same visitor id. */
export function bentoVisitorIdRateLimitKey(value: string): string {
  return value.trim().toLowerCase().replace(/-/g, '')
}

/** Try the caller's exact format first, then fall back to the alternate representation on miss. */
export function bentoVisitorIdLookupCandidates(value: string): string[] {
  const normalized = normalizeBentoVisitorId(value)
  if (!normalized)
    return []
  if (VISITOR_UUID_DASHED_RE.test(normalized))
    return [normalized, normalized.replace(/-/g, '')]
  return [normalized, formatDashedVisitorUuid(normalized)]
}
