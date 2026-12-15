import { z } from 'zod'
import { MAX_DEVICES_PAGE_OFFSET } from './devicesPageOffset.ts'
import { Constants } from './supabase.types.ts'
import { isAnalyticsEngineIndexValid } from '../plugin_runtime/utils/analyticsEngineWrite.ts'
import { deviceIdRegex, INVALID_STRING_APP_ID, INVALID_STRING_APP_ID_INDEX_TOO_LONG, INVALID_STRING_DEVICE_ID, reverseDomainRegex } from './utils.ts'

export const MAX_QUERY_TEXT_LENGTH = 512
export const MAX_QUERY_LIMIT = 50_000

export const appIdFormatSchema = z.string()
  .refine(value => reverseDomainRegex.test(value), { message: INVALID_STRING_APP_ID })

export const appIdSchema = appIdFormatSchema
  .refine(value => isAnalyticsEngineIndexValid(value), { message: INVALID_STRING_APP_ID_INDEX_TOO_LONG })

export const deviceIdSchema = z.string().max(36).refine(
  value => deviceIdRegex.test(value),
  { message: INVALID_STRING_DEVICE_ID },
)

// Device id filters go into the analytics query itself (an Analytics Engine
// IN list or a Postgres = ANY array) and are logged, so their length is capped
// rather than bounded only by the request body size.
export const MAX_DEVICE_ID_FILTER = 1000
export const deviceIdListSchema = z.array(deviceIdSchema).max(MAX_DEVICE_ID_FILTER)

export const safeQueryTextSchema = z.string().max(MAX_QUERY_TEXT_LENGTH)
export const safeQueryDateSchema = z.string().max(128)
export const cursorSchema = z.string().max(128)

export const devicesPageOffsetSchema = z.number().int().min(0).max(MAX_DEVICES_PAGE_OFFSET)

const queryLimitNumberSchema = z.number().int().min(1).refine(
  value => value <= MAX_QUERY_LIMIT,
  { message: `a value <= ${MAX_QUERY_LIMIT}` },
)

const queryLimitStringSchema = z.string().regex(/^[+-]?\d+$/).transform(Number).pipe(
  z.number().int().min(1).refine(
    value => value <= MAX_QUERY_LIMIT,
    { message: `a value <= ${MAX_QUERY_LIMIT}` },
  ),
)

export const queryLimitSchema = z.union([queryLimitNumberSchema, queryLimitStringSchema])
export const statsActionSchema = z.enum(Constants.public.Enums.stats_action)

export function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.codePointAt(i) ?? 0
    if ((code >= 0 && code <= 31) || code === 127)
      return true
  }
  return false
}

export function hasUnsafeQueryText(value: string | undefined, maxLength = MAX_QUERY_TEXT_LENGTH): boolean {
  if (value === undefined)
    return false
  return value.length > maxLength || hasControlChars(value)
}

export function hasInvalidQueryLimitInput(value: unknown): boolean {
  return value !== undefined && typeof value !== 'number' && typeof value !== 'string'
}

export function hasUnsafeStatsQueryText(body: {
  search?: string
  rangeStart?: string | number
  rangeEnd?: string | number
}): boolean {
  return hasUnsafeQueryText(body.search)
    || (typeof body.rangeStart === 'string' && hasUnsafeQueryText(body.rangeStart, 128))
    || (typeof body.rangeEnd === 'string' && hasUnsafeQueryText(body.rangeEnd, 128))
}

export function hasUnsafeDevicesQueryText(body: {
  versionName?: string
  versionNames?: string[]
  osVersion?: string
  defaultChannel?: string
  installSources?: string[]
  search?: string
  cursor?: string
  order?: { key: string }[]
}): boolean {
  return hasUnsafeQueryText(body.versionName)
    || body.versionNames?.some(name => hasUnsafeQueryText(name))
    || hasUnsafeQueryText(body.osVersion)
    || hasUnsafeQueryText(body.defaultChannel)
    || body.installSources?.some(source => hasUnsafeQueryText(source))
    || hasUnsafeQueryText(body.search)
    || hasUnsafeQueryText(body.cursor, 128)
    || body.order?.some(item => hasUnsafeQueryText(item.key, 64))
    || false
}
