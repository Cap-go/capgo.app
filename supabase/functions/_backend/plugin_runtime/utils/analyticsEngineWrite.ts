import { cloudlogErr } from './logging.ts'

/** Cloudflare Analytics Engine: each index string is limited to 96 bytes. */
export const MAX_ANALYTICS_ENGINE_INDEX_BYTES = 96

/** Separator between the kept prefix and the hash of a mapped (oversize) index. */
const ANALYTICS_ENGINE_INDEX_HASH_SEPARATOR = '~'
const ANALYTICS_ENGINE_INDEX_HASH_HEX_LENGTH = 16
const ANALYTICS_ENGINE_INDEX_PREFIX_MAX_BYTES = MAX_ANALYTICS_ENGINE_INDEX_BYTES - ANALYTICS_ENGINE_INDEX_HASH_SEPARATOR.length - ANALYTICS_ENGINE_INDEX_HASH_HEX_LENGTH

export type AnalyticsEngineDataPoint = {
  blobs: string[]
  doubles?: number[]
  indexes: string[]
}

export type AnalyticsEngineDatasetLike = {
  writeDataPoint?: (point: AnalyticsEngineDataPoint) => void
} | undefined | null

const utf8Encoder = new TextEncoder()
const oversizeIndexLoggedRequestIds = new Set<string>()
const OVERSIZE_INDEX_LOG_REQUEST_CAP = 10_000

export type AnalyticsEngineWriteContext = {
  requestId?: string
  source?: string
}

export function analyticsEngineIndexByteLength(value: string): number {
  const len = value.length
  for (let i = 0; i < len; i++) {
    if (value.charCodeAt(i) > 127)
      return utf8Encoder.encode(value).length
  }
  return len
}

/** True when `value` fits Analytics Engine index byte limits (write path only). */
export function isAnalyticsEngineIndexValid(value: string): boolean {
  if (value.length > MAX_ANALYTICS_ENGINE_INDEX_BYTES)
    return false
  for (let i = 0; i < value.length; i++) {
    if (value.charCodeAt(i) > 127)
      return analyticsEngineIndexByteLength(value) <= MAX_ANALYTICS_ENGINE_INDEX_BYTES
  }
  return true
}

/**
 * FNV-1a 64-bit over the UTF-8 bytes of `value`, as 16 lowercase hex chars.
 * Two 32-bit halves keep it synchronous and BigInt-free on the plugin hot path.
 */
function fnv1a64Hex(value: string): string {
  const bytes = utf8Encoder.encode(value)
  // offset basis 0xcbf29ce484222325, prime 0x100000001b3 (hi 0x100, lo 0x1b3)
  let hi = 0xCBF29CE4
  let lo = 0x84222325
  for (let i = 0; i < bytes.length; i++) {
    lo = (lo ^ bytes[i]!) >>> 0
    // (hi:lo) * 0x100000001b3 mod 2^64
    const loMul = lo * 0x1B3
    const carry = Math.floor(loMul / 0x100000000)
    const newLo = loMul >>> 0
    const newHi = (Math.imul(hi, 0x1B3) + ((lo << 8) >>> 0) + carry) >>> 0
    hi = newHi
    lo = newLo
  }
  return hi.toString(16).padStart(8, '0') + lo.toString(16).padStart(8, '0')
}

/**
 * Index value stored in (and queried from) Analytics Engine for `value`.
 * Values that fit the 96-byte index limit are returned unchanged, so existing
 * data and queries keep working. Longer values become
 * `<UTF-8 prefix>~<FNV-1a 64 hex of the full value>` (at most 96 bytes),
 * truncated on a character boundary. Pure, deterministic and idempotent.
 */
export function toAnalyticsEngineIndex(value: string): string {
  if (isAnalyticsEngineIndexValid(value))
    return value
  let prefix = ''
  let prefixBytes = 0
  for (const char of value) {
    const code = char.codePointAt(0)!
    const charBytes = code <= 0x7F ? 1 : code <= 0x7FF ? 2 : code <= 0xFFFF ? 3 : 4
    if (prefixBytes + charBytes > ANALYTICS_ENGINE_INDEX_PREFIX_MAX_BYTES)
      break
    prefix += char
    prefixBytes += charBytes
  }
  return `${prefix}${ANALYTICS_ENGINE_INDEX_HASH_SEPARATOR}${fnv1a64Hex(value)}`
}

/**
 * Rows read with `index1 AS app_id` for one app carry its Analytics Engine index;
 * put the real app id back when that index was mapped.
 */
export function restoreAnalyticsEngineAppId<T extends { app_id?: string | null }>(rows: T[], appId: string): T[] {
  const index = toAnalyticsEngineIndex(appId)
  if (index === appId)
    return rows
  return rows.map(row => (row.app_id === index ? { ...row, app_id: appId } : row))
}

/** Mapped Analytics Engine index -> real app id, for the ids whose index differs. */
export function buildAnalyticsEngineAppIdLookup(appIds: readonly string[]): Map<string, string> {
  const lookup = new Map<string, string>()
  for (const appId of appIds) {
    const index = toAnalyticsEngineIndex(appId)
    if (index !== appId)
      lookup.set(index, appId)
  }
  return lookup
}

/** `index1` from Analytics Engine back to the Postgres `app_id` (scoped runs pass the known id). */
export function resolveAnalyticsEngineAppIdIndex(
  analyticsEngineIndex: string,
  indexToAppId: ReadonlyMap<string, string>,
  scopedAppId?: string | null,
): string {
  if (scopedAppId)
    return scopedAppId
  return indexToAppId.get(analyticsEngineIndex) ?? analyticsEngineIndex
}

export function analyticsEngineIndexesValid(indexes: string[]): boolean {
  return indexes.every(isAnalyticsEngineIndexValid)
}

/** Returns `point` itself when every index already fits, else a copy with mapped indexes. */
function withAnalyticsEngineIndexes(point: AnalyticsEngineDataPoint): AnalyticsEngineDataPoint {
  if (analyticsEngineIndexesValid(point.indexes))
    return point
  return { ...point, indexes: point.indexes.map(toAnalyticsEngineIndex) }
}

function logOversizeIndexOnce(context: AnalyticsEngineWriteContext | undefined, indexByteLengths: number[]) {
  const requestId = context?.requestId
  if (requestId) {
    if (oversizeIndexLoggedRequestIds.has(requestId))
      return
    if (oversizeIndexLoggedRequestIds.size >= OVERSIZE_INDEX_LOG_REQUEST_CAP)
      oversizeIndexLoggedRequestIds.clear()
    oversizeIndexLoggedRequestIds.add(requestId)
  }
  cloudlogErr({
    requestId: context?.requestId,
    message: 'analytics_engine_index_too_large',
    context: {
      source: context?.source,
      index_byte_lengths: indexByteLengths,
    },
  })
}

/**
 * Write to Analytics Engine without throwing on runtime errors. Indexes longer
 * than the 96-byte limit are stored as `toAnalyticsEngineIndex(index)`, so read
 * queries must filter on that same mapped value.
 * Returns false when the write was skipped or failed.
 */
export function writeAnalyticsDataPoint(
  dataset: AnalyticsEngineDatasetLike,
  rawPoint: AnalyticsEngineDataPoint,
  context?: AnalyticsEngineWriteContext,
): boolean {
  if (!dataset?.writeDataPoint)
    return false

  const point = withAnalyticsEngineIndexes(rawPoint)
  // Unreachable after mapping; kept as a guard so a bad index never throws.
  if (!analyticsEngineIndexesValid(point.indexes)) {
    logOversizeIndexOnce(context, point.indexes.map(analyticsEngineIndexByteLength))
    return false
  }

  try {
    dataset.writeDataPoint(point)
    return true
  }
  catch (error) {
    cloudlogErr({
      requestId: context?.requestId,
      message: 'analytics_engine_write_failed',
      context: { source: context?.source, error: String(error) },
    })
    return false
  }
}

/** One bounded retry when the first write failed or threw. */
export function writeAnalyticsDataPointRetryOnce(
  dataset: AnalyticsEngineDatasetLike,
  rawPoint: AnalyticsEngineDataPoint,
  context?: AnalyticsEngineWriteContext,
): boolean {
  const point = withAnalyticsEngineIndexes(rawPoint)
  if (writeAnalyticsDataPoint(dataset, point, context))
    return true
  if (!analyticsEngineIndexesValid(point.indexes))
    return false
  return writeAnalyticsDataPoint(dataset, point, context)
}