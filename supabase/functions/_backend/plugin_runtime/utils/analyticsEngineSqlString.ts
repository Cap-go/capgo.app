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
const HEX_ALIGNMENT_STEPS = 3

const utf8Encoder = new TextEncoder()

export function hasUnsupportedAnalyticsEngineSqlStringChars(value: string): boolean {
  return UNSUPPORTED_CF_SQL_STRING_CHARS.test(value)
}

export function encodeAnalyticsEngineSqlHex(value: string): string {
  const bytes = utf8Encoder.encode(value)
  let hex = ''
  for (const byte of bytes)
    hex += byte.toString(16).padStart(2, '0').toUpperCase()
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
  if (!values.some(hasUnsupportedAnalyticsEngineSqlStringChars)) {
    const quotedValues = values.map(value => `'${value}'`).join(', ')
    return `${expr} IN (${quotedValues})`
  }
  const hexValues = values.map(value => `'${encodeAnalyticsEngineSqlHex(value)}'`).join(', ')
  return `hex(${expr}) IN (${hexValues})`
}

export function buildAnalyticsEngineSqlGt(expr: string, value: string): string {
  if (!hasUnsupportedAnalyticsEngineSqlStringChars(value))
    return `${expr} > '${value}'`
  // Uppercase UTF-8 hex preserves unsigned byte lexicographical order.
  return `hex(${expr}) > '${encodeAnalyticsEngineSqlHex(value)}'`
}

/**
 * Match `hexNeedle` inside `hexExpr` at 1-based odd offsets (UTF-8 byte boundaries).
 * When an earlier nibble-misaligned hit occurs at an even offset `p`, advance with
 * `substring(currentExpr, p + 1)` (which restarts on a byte boundary) so strings like
 * `bp` (`6270`) and `builtin` (`6275...`) are rejected inside Analytics Engine.
 * A final superset overflow guard keeps any value with `HEX_ALIGNMENT_STEPS`
 * consecutive misaligned hits (e.g. `bpbpbp'`) as a candidate so the caller's exact
 * JavaScript post-filter can verify it with zero false negatives and zero false positives.
 */
function buildByteAlignedHexContains(hexExpr: string, hexNeedle: string): string {
  const branches: string[] = []
  const guards: string[] = []
  let currentExpr = hexExpr

  for (let step = 0; step < HEX_ALIGNMENT_STEPS; step++) {
    const posExpr = `position('${hexNeedle}' IN ${currentExpr})`
    const matchExpr = `${posExpr} % 2 = 1`
    if (guards.length > 0) {
      const guardSql = guards.join(' AND ')
      branches.push(`(${guardSql} AND ${matchExpr})`)
    }
    else {
      branches.push(matchExpr)
    }
    guards.push(`${posExpr} > 0`, `${posExpr} % 2 = 0`)
    if (step < HEX_ALIGNMENT_STEPS - 1)
      currentExpr = `substring(${currentExpr}, ${posExpr} + 1)`
  }

  const overflowGuard = guards.join(' AND ')
  branches.push(`(${overflowGuard})`)

  return `(${branches.join(' OR ')})`
}

export const MAX_ANALYTICS_SEARCH_CANDIDATE_PAGES = 20

export function needsAnalyticsEngineSearchPostFilter(search: string | undefined): boolean {
  return Boolean(search && hasUnsupportedAnalyticsEngineSqlStringChars(search.toLowerCase()))
}

export function matchesAnalyticsEngineSearch(values: readonly (string | null | undefined)[], searchLower: string): boolean {
  for (const value of values) {
    if (typeof value === 'string' && value.toLowerCase().includes(searchLower))
      return true
  }
  return false
}

function resolveNextCandidateCursor<T>(
  rawRows: readonly T[],
  candidatePageSize: number,
  currentCursor: string | undefined,
  getCursor: (row: T, pageIndex: number) => string | undefined,
  pageIndex: number,
): string | null {
  if (rawRows.length < candidatePageSize)
    return null
  const nextCursor = getCursor(rawRows.at(-1)!, pageIndex)
  if (!nextCursor || nextCursor === currentCursor)
    return null
  return nextCursor
}

export async function collectExactAnalyticsEngineSearchPage<T>(options: {
  search: string
  getFields: (row: T) => readonly (string | null | undefined)[]
  initialCursor?: string
  offset?: number
  limit: number
  candidatePageSize: number
  getCursor: (row: T, pageIndex: number) => string | undefined
  fetchPage: (cursor: string | undefined, pageIndex: number) => Promise<T[]>
  maxPages?: number
}): Promise<T[]> {
  const searchLower = options.search.toLowerCase()
  const targetOffset = Math.max(0, Math.trunc(options.offset ?? 0))
  const targetCount = options.limit
  const maxPages = options.maxPages ?? MAX_ANALYTICS_SEARCH_CANDIDATE_PAGES

  const collected: T[] = []
  let skipped = 0
  let cursor = options.initialCursor

  for (let page = 0; page < maxPages; page++) {
    const rawRows = await options.fetchPage(cursor, page)
    const matched = rawRows.filter(row => matchesAnalyticsEngineSearch(options.getFields(row), searchLower))
    const toSkip = Math.min(matched.length, targetOffset - skipped)
    skipped += toSkip
    const remaining = targetCount - collected.length
    if (toSkip < matched.length)
      collected.push(...matched.slice(toSkip, toSkip + remaining))
    if (collected.length >= targetCount)
      return collected
    const nextCursor = resolveNextCandidateCursor(rawRows, options.candidatePageSize, cursor, options.getCursor, page)
    if (!nextCursor)
      break
    cursor = nextCursor
  }

  return collected
}

export async function countExactAnalyticsEngineSearchMatches<T>(options: {
  search: string
  getFields: (row: T) => readonly (string | null | undefined)[]
  candidatePageSize: number
  getCursor: (row: T, pageIndex: number) => string | undefined
  fetchPage: (cursor: string | undefined, pageIndex: number) => Promise<T[]>
  maxPages?: number
}): Promise<number> {
  const searchLower = options.search.toLowerCase()
  const maxPages = options.maxPages ?? MAX_ANALYTICS_SEARCH_CANDIDATE_PAGES
  let total = 0
  let cursor: string | undefined

  for (let page = 0; page < maxPages; page++) {
    const rawRows = await options.fetchPage(cursor, page)
    total += rawRows.filter(row => matchesAnalyticsEngineSearch(options.getFields(row), searchLower)).length
    const nextCursor = resolveNextCandidateCursor(rawRows, options.candidatePageSize, cursor, options.getCursor, page)
    if (!nextCursor)
      break
    cursor = nextCursor
  }

  return total
}

export function buildAnalyticsEngineSqlContainsLower(expr: string, searchLower: string): string {
  if (!hasUnsupportedAnalyticsEngineSqlStringChars(searchLower))
    return `position('${searchLower}' IN toLower(${expr})) > 0`
  // Analytics Engine has neither unhex() nor char() nor escaped string literals.
  // Combine a LIKE wildcard shape with a byte-aligned uppercase UTF-8 hex check
  // so no single-quote or backslash ever enters a SQL string literal and adjacent
  // bytes never cross-match across nibble boundaries.
  const likePattern = searchLower.replace(UNSUPPORTED_CF_SQL_STRING_CHARS_GLOBAL, '_')
  const hexNeedle = encodeAnalyticsEngineSqlHex(searchLower)
  const hexAlignedMatch = buildByteAlignedHexContains(`hex(toLower(${expr}))`, hexNeedle)
  return `(toLower(${expr}) LIKE '%${likePattern}%' AND ${hexAlignedMatch})`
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
