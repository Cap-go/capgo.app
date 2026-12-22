import { cloudlogErr } from './logging.ts'

/** Cloudflare Analytics Engine: each index string is limited to 96 bytes. */
export const MAX_ANALYTICS_ENGINE_INDEX_BYTES = 96

/** App ids are indexed as `${app_id}:bucket` for notifications; keep headroom for the suffix. */
export const MAX_APP_ID_BYTES = MAX_ANALYTICS_ENGINE_INDEX_BYTES - 3

export type AnalyticsEngineDataPoint = {
  blobs: string[]
  doubles?: number[]
  indexes: string[]
}

export type AnalyticsEngineDatasetLike = {
  writeDataPoint?: (point: AnalyticsEngineDataPoint) => void
} | undefined | null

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
      return new TextEncoder().encode(value).length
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

export function isValidAppIdByteLength(appId: string): boolean {
  if (appId.length > MAX_APP_ID_BYTES)
    return false
  for (let i = 0; i < appId.length; i++) {
    if (appId.charCodeAt(i) > 127)
      return analyticsEngineIndexByteLength(appId) <= MAX_APP_ID_BYTES
  }
  return true
}

export function analyticsEngineIndexesValid(indexes: string[]): boolean {
  return indexes.every(isAnalyticsEngineIndexValid)
}

/**
 * Write to Analytics Engine without throwing on oversize indexes or runtime errors.
 * Returns false when the write was skipped or failed.
 */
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

export function writeAnalyticsDataPoint(
  dataset: AnalyticsEngineDatasetLike,
  point: AnalyticsEngineDataPoint,
  context?: AnalyticsEngineWriteContext,
): boolean {
  if (!dataset?.writeDataPoint)
    return false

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

/** One bounded retry when indexes are valid but the first write failed or threw. */
export function writeAnalyticsDataPointRetryOnce(
  dataset: AnalyticsEngineDatasetLike,
  point: AnalyticsEngineDataPoint,
  context?: AnalyticsEngineWriteContext,
): boolean {
  if (writeAnalyticsDataPoint(dataset, point, context))
    return true
  if (!analyticsEngineIndexesValid(point.indexes))
    return false
  return writeAnalyticsDataPoint(dataset, point, context)
}