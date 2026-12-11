// Cloudflare Workers Analytics Engine SQL rejects single-quote and backslash
// characters inside string literals even when escaped (HTTP 422:
// "backslash and single-quote characters in strings are unsupported").
// Control characters are routed through hex() as well so no unsafe byte reaches
// a string literal.
// eslint-disable-next-line no-control-regex
const UNSUPPORTED_CF_SQL_STRING_CHARS = /['\\\x00-\x1F\x7F]/
// eslint-disable-next-line no-control-regex
const UNSUPPORTED_CF_SQL_STRING_CHARS_GLOBAL = /['\\\x00-\x1F\x7F]/g
const CF_TIMESTAMP_PATTERN = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})$/

const utf8Encoder = new TextEncoder()

export function hasUnsupportedAnalyticsEngineSqlStringChars(value: string): boolean {
  return UNSUPPORTED_CF_SQL_STRING_CHARS.test(value)
}

export function encodeAnalyticsEngineSqlHex(value: string): string {
  const bytes = utf8Encoder.encode(value)
  let hex = ''
  for (let i = 0; i < bytes.length; i++)
    hex += bytes[i]!.toString(16).padStart(2, '0').toUpperCase()
  return hex
}

export function buildAnalyticsEngineSqlEquals(expr: string, value: string): string {
  if (!hasUnsupportedAnalyticsEngineSqlStringChars(value))
    return `${expr} = '${value}'`
  return `hex(${expr}) = '${encodeAnalyticsEngineSqlHex(value)}'`
}

export function buildAnalyticsEngineSqlIn(expr: string, values: readonly string[]): string {
  if (values.length === 0)
    return '1 = 0'
  if (values.length === 1)
    return buildAnalyticsEngineSqlEquals(expr, values[0]!)
  if (!values.some(hasUnsupportedAnalyticsEngineSqlStringChars))
    return `${expr} IN (${values.map(value => `'${value}'`).join(', ')})`
  return `hex(${expr}) IN (${values.map(value => `'${encodeAnalyticsEngineSqlHex(value)}'`).join(', ')})`
}

export function buildAnalyticsEngineSqlGt(expr: string, value: string): string {
  if (!hasUnsupportedAnalyticsEngineSqlStringChars(value))
    return `${expr} > '${value}'`
  // Uppercase UTF-8 hex preserves unsigned byte lexicographical order.
  return `hex(${expr}) > '${encodeAnalyticsEngineSqlHex(value)}'`
}

export function buildAnalyticsEngineSqlContainsLower(expr: string, searchLower: string): string {
  if (!hasUnsupportedAnalyticsEngineSqlStringChars(searchLower))
    return `position('${searchLower}' IN toLower(${expr})) > 0`
  // Analytics Engine has neither unhex() nor char() nor escaped string literals.
  // Combine a LIKE wildcard shape with an exact uppercase UTF-8 hex substring check
  // so no single-quote or backslash ever enters a SQL string literal.
  const likePattern = searchLower.replace(UNSUPPORTED_CF_SQL_STRING_CHARS_GLOBAL, '_')
  const hexNeedle = encodeAnalyticsEngineSqlHex(searchLower)
  return `(toLower(${expr}) LIKE '%${likePattern}%' AND position('${hexNeedle}' IN hex(toLower(${expr}))) > 0)`
}

/**
 * Normalize a device cursor timestamp for Analytics Engine `toDateTime(...)`.
 * Preserves Cloudflare's UTC "YYYY-MM-DD HH:mm:ss" format directly, converts
 * valid ISO timestamps to that UTC format, and returns null for unparseable
 * or unsafe values.
 */
export function normalizeAnalyticsEngineCursorTime(cursorTime: string): string | null {
  if (!cursorTime || hasUnsupportedAnalyticsEngineSqlStringChars(cursorTime))
    return null

  const cfMatch = CF_TIMESTAMP_PATTERN.exec(cursorTime)
  if (cfMatch) {
    const [, year, month, day, hour, minute, second] = cfMatch
    const parsed = new Date(`${year}-${month}-${day}T${hour}:${minute}:${second}.000Z`)
    if (
      Number.isNaN(parsed.getTime())
      || parsed.getUTCFullYear() !== Number(year)
      || parsed.getUTCMonth() + 1 !== Number(month)
      || parsed.getUTCDate() !== Number(day)
      || parsed.getUTCHours() !== Number(hour)
      || parsed.getUTCMinutes() !== Number(minute)
      || parsed.getUTCSeconds() !== Number(second)
    ) {
      return null
    }
    return cursorTime
  }

  const parsed = new Date(cursorTime)
  if (Number.isNaN(parsed.getTime()))
    return null

  const pad2 = (value: number) => String(value).padStart(2, '0')
  return `${parsed.getUTCFullYear()}-${pad2(parsed.getUTCMonth() + 1)}-${pad2(parsed.getUTCDate())} ${pad2(parsed.getUTCHours())}:${pad2(parsed.getUTCMinutes())}:${pad2(parsed.getUTCSeconds())}`
}
