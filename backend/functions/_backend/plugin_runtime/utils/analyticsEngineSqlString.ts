// Cloudflare Workers Analytics Engine SQL rejects single-quote and backslash
// characters inside string literals even when escaped (HTTP 422:
// "backslash and single-quote characters in strings are unsupported").
// Control characters are routed through hex() as well so no unsafe byte reaches
// a string literal.
// eslint-disable-next-line no-control-regex
const UNSUPPORTED_CF_SQL_STRING_CHARS = /['\\\x00-\x1F\x7F]/
// eslint-disable-next-line no-control-regex
const UNSUPPORTED_CF_SQL_STRING_CHARS_GLOBAL = /['\\\x00-\x1F\x7F]/g
const DATE_PART_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/
const TIME_PART_PATTERN = /^(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?$/
const OFFSET_PART_PATTERN = /^([+-])(\d{2}):?(\d{2})$/
const HEX_ALIGNMENT_STEPS = 3

export const MAX_ANALYTICS_SEARCH_CANDIDATE_PAGES = 40
export const MAX_EXACT_DEVICES_CANDIDATE_PAGE_SIZE = 5_000
export const MAX_EXACT_STATS_CANDIDATE_PAGE_SIZE = 2_000

const STATS_PAGINATION_TIE_BREAKERS = [
  { key: 'created_at', clause: 'created_at DESC' },
  { key: 'app_id', clause: 'app_id ASC' },
  { key: 'device_id', clause: 'device_id ASC' },
  { key: 'action', clause: 'action ASC' },
  { key: 'version_name', clause: 'version_name ASC' },
  { key: 'metadata', clause: 'metadata ASC' },
] as const

const utf8Encoder = new TextEncoder()

export class AnalyticsEngineSearchBudgetExceededError extends Error {
  readonly nextCursor: string
  readonly partialResults: readonly unknown[]

  constructor(nextCursor: string, partialResults: readonly unknown[] = []) {
    super('Analytics Engine exact search exceeded candidate scan budget')
    this.name = 'AnalyticsEngineSearchBudgetExceededError'
    this.nextCursor = nextCursor
    this.partialResults = partialResults
  }
}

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

export function buildStatsPaginationOrderBy(orderFilters: readonly string[]): string {
  const seenKeys = new Set(orderFilters.map(clause => clause.split(' ')[0]!))
  const combined = [...orderFilters]
  for (const tieBreaker of STATS_PAGINATION_TIE_BREAKERS) {
    if (!seenKeys.has(tieBreaker.key))
      combined.push(tieBreaker.clause)
  }
  return `ORDER BY ${combined.join(', ')}`
}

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
  seenCursors: Set<string>,
  getCursor: (row: T, pageIndex: number) => string | undefined,
  pageIndex: number,
): string | null {
  if (rawRows.length < candidatePageSize)
    return null
  const nextCursor = getCursor(rawRows.at(-1)!, pageIndex)
  // Only a short page proves exhaustion. Stalled scans must not publish
  // a partial list or count as complete.
  if (!nextCursor || seenCursors.has(nextCursor))
    throw new Error('Analytics Engine candidate cursor did not advance')
  seenCursors.add(nextCursor)
  return nextCursor
}

function filterUniqueExactMatches<T>(
  rawRows: readonly T[],
  getFields: (row: T) => readonly (string | null | undefined)[],
  searchLower: string | undefined,
  matchesRow: ((row: T) => boolean) | undefined,
  getRowKey: ((row: T) => string) | undefined,
  seenRowKeys: Set<string> | null,
): T[] {
  const matched: T[] = []
  for (const row of rawRows) {
    if (matchesRow && !matchesRow(row))
      continue
    if (searchLower && !matchesAnalyticsEngineSearch(getFields(row), searchLower))
      continue
    if (seenRowKeys && getRowKey) {
      const key = getRowKey(row)
      if (seenRowKeys.has(key))
        continue
      seenRowKeys.add(key)
    }
    matched.push(row)
  }
  return matched
}

export async function collectExactAnalyticsEngineSearchPage<T>(options: {
  search?: string
  matchesRow?: (row: T) => boolean
  getFields: (row: T) => readonly (string | null | undefined)[]
  getRowKey?: (row: T) => string
  initialCursor?: string
  offset?: number
  limit: number
  candidatePageSize: number
  getCursor: (row: T, pageIndex: number) => string | undefined
  fetchPage: (cursor: string | undefined, pageIndex: number) => Promise<T[]>
  maxPages?: number
}): Promise<T[]> {
  const searchLower = options.search?.toLowerCase()
  const targetOffset = Math.max(0, Math.trunc(options.offset ?? 0))
  const targetCount = options.limit
  const maxPages = options.maxPages ?? MAX_ANALYTICS_SEARCH_CANDIDATE_PAGES
  const seenRowKeys = options.getRowKey ? new Set<string>() : null

  const collected: T[] = []
  let skipped = 0
  let cursor = options.initialCursor
  const seenCursors = new Set(cursor ? [cursor] : [])

  for (let page = 0; page < maxPages; page++) {
    const rawRows = await options.fetchPage(cursor, page)
    const nextCursor = resolveNextCandidateCursor(rawRows, options.candidatePageSize, seenCursors, options.getCursor, page)
    const matched = filterUniqueExactMatches(rawRows, options.getFields, searchLower, options.matchesRow, options.getRowKey, seenRowKeys)
    const toSkip = Math.min(matched.length, targetOffset - skipped)
    skipped += toSkip
    const remaining = targetCount - collected.length
    if (toSkip < matched.length)
      collected.push(...matched.slice(toSkip, toSkip + remaining))
    if (collected.length >= targetCount)
      return collected
    if (!nextCursor)
      return collected
    if (page === maxPages - 1)
      throw new AnalyticsEngineSearchBudgetExceededError(nextCursor, collected)
    cursor = nextCursor
  }

  return collected
}

export async function countExactAnalyticsEngineSearchMatches<T>(options: {
  search?: string
  matchesRow?: (row: T) => boolean
  getFields: (row: T) => readonly (string | null | undefined)[]
  candidatePageSize: number
  getCursor: (row: T, pageIndex: number) => string | undefined
  fetchPage: (cursor: string | undefined, pageIndex: number) => Promise<T[]>
  maxPages?: number
}): Promise<number> {
  const searchLower = options.search?.toLowerCase()
  const maxPages = options.maxPages ?? MAX_ANALYTICS_SEARCH_CANDIDATE_PAGES
  let total = 0
  let cursor: string | undefined
  const seenCursors = new Set<string>()

  for (let page = 0; page < maxPages; page++) {
    const rawRows = await options.fetchPage(cursor, page)
    const nextCursor = resolveNextCandidateCursor(rawRows, options.candidatePageSize, seenCursors, options.getCursor, page)
    total += rawRows.filter(row => (!options.matchesRow || options.matchesRow(row)) && (!searchLower || matchesAnalyticsEngineSearch(options.getFields(row), searchLower))).length
    if (!nextCursor)
      return total
    if (page === maxPages - 1)
      throw new AnalyticsEngineSearchBudgetExceededError(nextCursor)
    cursor = nextCursor
  }

  return total
}

function isValidCalendarDateTime(year: number, month: number, day: number, hour: number, minute: number, second: number): boolean {
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59)
    return false
  const check = new Date(Date.UTC(year, month - 1, day, hour, minute, second))
  return (
    check.getUTCFullYear() === year
    && check.getUTCMonth() + 1 === month
    && check.getUTCDate() === day
    && check.getUTCHours() === hour
    && check.getUTCMinutes() === minute
    && check.getUTCSeconds() === second
  )
}

function parseUtcOffsetMs(sign: string | undefined, offsetHourStr: string | undefined, offsetMinStr: string | undefined): number | null {
  if (!sign)
    return 0
  const offsetHour = Number(offsetHourStr)
  const offsetMin = Number(offsetMinStr)
  if (offsetHour > 23 || offsetMin > 59)
    return null
  const totalMinutes = offsetHour * 60 + offsetMin
  return (sign === '+' ? 1 : -1) * totalMinutes * 60_000
}

function parseTimestampTimeAndOffset(timeAndOffset: string): { hour: number, minute: number, second: number, offsetMs: number } | null {
  let timePart = timeAndOffset
  let offsetMs = 0

  if (timePart.endsWith('Z')) {
    timePart = timePart.slice(0, -1)
  }
  else {
    const plusIndex = timePart.indexOf('+')
    const minusIndex = timePart.indexOf('-')
    const offsetStart = plusIndex !== -1 ? plusIndex : minusIndex
    if (offsetStart !== -1) {
      const offsetMatch = OFFSET_PART_PATTERN.exec(timePart.slice(offsetStart))
      if (!offsetMatch)
        return null
      const parsedOffset = parseUtcOffsetMs(offsetMatch[1], offsetMatch[2], offsetMatch[3])
      if (parsedOffset === null)
        return null
      offsetMs = parsedOffset
      timePart = timePart.slice(0, offsetStart)
    }
  }

  const timeMatch = TIME_PART_PATTERN.exec(timePart)
  if (!timeMatch)
    return null
  return {
    hour: Number(timeMatch[1]),
    minute: Number(timeMatch[2]),
    second: Number(timeMatch[3]),
    offsetMs,
  }
}

/**
 * Normalize a device cursor or updated_at timestamp for Analytics Engine `toDateTime(...)`.
 * Validates ISO-8601 / Cloudflare UTC calendar date syntax strictly (rejecting impossible dates
 * like 2026-02-30), converts valid ISO timestamps with offsets to UTC "YYYY-MM-DD HH:mm:ss",
 * and returns null for unparseable or unsafe values.
 */
export function normalizeAnalyticsEngineCursorTime(cursorTime: string): string | null {
  if (!cursorTime || hasUnsupportedAnalyticsEngineSqlStringChars(cursorTime))
    return null

  const separator = cursorTime.length > 10 ? cursorTime[10] : ''
  if (separator && separator !== 'T' && separator !== ' ')
    return null

  const dateMatch = DATE_PART_PATTERN.exec(cursorTime.slice(0, 10))
  if (!dateMatch)
    return null

  const year = Number(dateMatch[1])
  const month = Number(dateMatch[2])
  const day = Number(dateMatch[3])
  const timeInfo = separator
    ? parseTimestampTimeAndOffset(cursorTime.slice(11))
    : { hour: 0, minute: 0, second: 0, offsetMs: 0 }
  if (!timeInfo || !isValidCalendarDateTime(year, month, day, timeInfo.hour, timeInfo.minute, timeInfo.second))
    return null

  const utcDate = new Date(Date.UTC(year, month - 1, day, timeInfo.hour, timeInfo.minute, timeInfo.second) - timeInfo.offsetMs)
  const pad2 = (value: number) => String(value).padStart(2, '0')
  return `${String(utcDate.getUTCFullYear()).padStart(4, '0')}-${pad2(utcDate.getUTCMonth() + 1)}-${pad2(utcDate.getUTCDate())} ${pad2(utcDate.getUTCHours())}:${pad2(utcDate.getUTCMinutes())}:${pad2(utcDate.getUTCSeconds())}`
}
