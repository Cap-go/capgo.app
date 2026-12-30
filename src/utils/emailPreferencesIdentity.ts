/** Bento visitor ids are UUID-shaped (dashed) or 32 hex chars (footer unsubscribe links). */
const VISITOR_UUID_DASHED_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const VISITOR_UUID_HEX32_RE = /^[0-9a-f]{32}$/i

export function isVisitorUuid(value: string): boolean {
  const trimmed = value.trim()
  return VISITOR_UUID_DASHED_RE.test(trimmed) || VISITOR_UUID_HEX32_RE.test(trimmed)
}

/** Vue Router may supply string[] when a query key is repeated. */
function readQueryParam(value: unknown): string {
  if (value == null)
    return ''
  if (Array.isArray(value)) {
    for (const entry of value) {
      const trimmed = typeof entry === 'string' ? entry.trim() : ''
      if (trimmed)
        return trimmed
    }
    return ''
  }
  if (typeof value === 'string')
    return value.trim()
  return ''
}

function readVisitorUuidParam(value: unknown): string {
  if (value == null)
    return ''
  if (Array.isArray(value)) {
    for (const entry of value) {
      const trimmed = typeof entry === 'string' ? entry.trim() : ''
      if (isVisitorUuid(trimmed))
        return trimmed
    }
    return ''
  }
  if (typeof value === 'string') {
    const trimmed = value.trim()
    return isVisitorUuid(trimmed) ? trimmed : ''
  }
  return ''
}

export function parseEmailPreferencesQuery(query: Record<string, unknown>): {
  email: string
  visitorUuid: string
} {
  const rawEmail = readQueryParam(query.email)
  const visitorUuid = readVisitorUuidParam(query.uuid)
    || readVisitorUuidParam(query.bento_uuid)
    || readVisitorUuidParam(query.id)
    || readVisitorUuidParam(query.email)

  const email = rawEmail && !isVisitorUuid(rawEmail) ? rawEmail : ''

  return { email, visitorUuid }
}
