import { cloudlogErr } from './logging.ts'

/** Cloudflare Analytics Engine: each index string is limited to 96 bytes. */
export const MAX_ANALYTICS_ENGINE_INDEX_BYTES = 96

export type AnalyticsEngineDataPoint = {
  blobs: string[]
  doubles?: number[]
  indexes: string[]
}

export type AnalyticsEngineDatasetLike = {
  writeDataPoint: (point: AnalyticsEngineDataPoint) => void
} | undefined | null

export function analyticsEngineIndexByteLength(value: string): number {
  return new TextEncoder().encode(value).length
}

export function isAnalyticsEngineIndexValid(value: string): boolean {
  return analyticsEngineIndexByteLength(value) <= MAX_ANALYTICS_ENGINE_INDEX_BYTES
}

export function analyticsEngineIndexesValid(indexes: string[]): boolean {
  return indexes.every(isAnalyticsEngineIndexValid)
}

/**
 * Write to Analytics Engine without throwing on oversize indexes or runtime errors.
 * Returns false when the write was skipped or failed.
 */
export function writeAnalyticsDataPoint(
  dataset: AnalyticsEngineDatasetLike,
  point: AnalyticsEngineDataPoint,
  context?: { requestId?: string, source?: string },
): boolean {
  if (!dataset?.writeDataPoint)
    return false

  if (!analyticsEngineIndexesValid(point.indexes)) {
    cloudlogErr({
      requestId: context?.requestId,
      message: 'analytics_engine_index_too_large',
      context: {
        source: context?.source,
        index_byte_lengths: point.indexes.map(analyticsEngineIndexByteLength),
      },
    })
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