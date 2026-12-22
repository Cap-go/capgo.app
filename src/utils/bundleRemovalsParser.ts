export interface BundleRemovalRow {
  id: number
  record_id: string
  user_id: string | null
  created_at: string
}

export interface BundleRemovalsResult {
  data: BundleRemovalRow[]
  count: number
}

export type ParseBundleRemovalsResult
  = | { success: true, data: BundleRemovalsResult }
    | { success: false, error: string }

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function parseBundleRemovals(value: unknown): ParseBundleRemovalsResult {
  if (!isRecord(value))
    return { success: false, error: 'Expected object response' }
  if (!Array.isArray(value.data))
    return { success: false, error: 'Expected data array' }
  if (typeof value.count !== 'number' || !Number.isInteger(value.count) || value.count < 0)
    return { success: false, error: 'Expected non-negative integer count' }

  const data: BundleRemovalRow[] = []
  for (const item of value.data) {
    if (
      !isRecord(item)
      || typeof item.id !== 'number'
      || !Number.isFinite(item.id)
      || typeof item.record_id !== 'string'
      || (item.user_id !== null && typeof item.user_id !== 'string')
      || typeof item.created_at !== 'string'
    ) {
      return { success: false, error: 'Invalid bundle removal entry' }
    }
    data.push({
      id: item.id,
      record_id: item.record_id,
      user_id: item.user_id,
      created_at: item.created_at,
    })
  }

  return { success: true, data: { data, count: value.count } }
}
