import type { Context } from 'hono'
import type { MiddlewareKeyVariables } from '../utils/hono.ts'
import type { Order, ReadDevicesParams, ReadDevicesResponse } from '../utils/types.ts'
import type { VersionCompareFilter, VersionCompareOp } from '../utils/versionCompare.ts'
import { Hono } from 'hono/tiny'
import { z } from 'zod'
import { normalizeAnalyticsEngineCursorTime } from '../plugin_runtime/utils/analyticsEngineSqlString.ts'
import { sanitizeFilename, toCsv } from '../utils/csv.ts'
import { parseBody, quickError, simpleError, useCors } from '../utils/hono.ts'
import { middlewareAuth } from '../utils/hono_middleware.ts'
import { cloudlog } from '../utils/logging.ts'
import { appIdSchema, cursorSchema, deviceIdListSchema, devicesPageOffsetSchema, hasInvalidQueryLimitInput, MAX_DEVICE_ID_FILTER, hasUnsafeDevicesQueryText, queryLimitSchema, safeQueryTextSchema } from '../utils/privateAnalyticsValidation.ts'
import { checkPermission } from '../utils/rbac.ts'
import { safeParseSchema } from '../utils/schema_validation.ts'
import { countDevices, countInstallSources, readDevices } from '../utils/stats.ts'
import { authPrincipal, withRlsContext } from '../utils/pg_rls.ts'
import { DEFAULT_LIMIT } from '../utils/types.ts'
import { Constants } from '../utils/supabase.types.ts'
import { parseVersionCompareFilter, VERSION_COMPARE_OPS } from '../utils/versionCompare.ts'
import { listOverrideDeviceIds } from './queries.generated.ts'
import { orgBillingGate } from '../utils/org_billing_gate.ts'

interface DataDevice {
  appId: string
  count?: boolean
  installSourceCounts?: boolean
  /** @deprecated Prefer versionNames for multi-select. Kept for backward compatibility. */
  versionName?: string
  versionNames?: string[]
  versionNameOp?: 'in' | VersionCompareOp
  osVersion?: string
  osVersionOp?: VersionCompareOp
  platform?: typeof Constants.public.Enums.platform_os[number]
  defaultChannel?: string
  devicesId?: string[]
  deviceIds?: string[] // TODO: remove when migration is done
  /** Only devices forced to a channel of this app (resolved server-side). */
  overrides?: boolean
  /** Only devices forced to this channel (resolved server-side). */
  overrideChannelId?: number
  installSources?: string[]
  search?: string
  customIdMode?: boolean
  order?: Order[]
  /** Cursor for pagination - pass nextCursor from previous response */
  cursor?: string
  /** Limit for results (default 1000) */
  limit?: number
  /** Rows to skip after the cursor (0..MAX_DEVICES_PAGE_OFFSET), to jump to a far page in one request */
  offset?: number
  updated_at_gt?: string
  updated_at_lte?: string
  format?: 'csv' | 'json'
  filename?: string
}

const orderItemSchema = z.object({
  key: z.string().max(64),
  sortable: z.enum(['asc', 'desc']).optional(),
})
const platformSchema = z.enum(Constants.public.Enums.platform_os)
const versionCompareOpSchema = z.enum(VERSION_COMPARE_OPS)
const MAX_VERSION_NAMES = 50
const EXPORT_FORMATS = ['csv', 'json'] as const
const DEFAULT_EXPORT_LIMIT = 10_000
// The ids end up in the device query itself (a PostgREST in-list or an Analytics
// Engine IN clause), which stays reliable up to PostgREST's 1000-row page. Beyond
// that the request is refused rather than silently showing a subset.
const MAX_OVERRIDE_DEVICE_IDS = MAX_DEVICE_ID_FILTER
// Install sources are a short fixed set; the list becomes an IN clause.
const MAX_INSTALL_SOURCES = 50
const devicesBodyShape = {
  appId: appIdSchema,
  count: z.boolean().optional(),
  installSourceCounts: z.boolean().optional(),
  versionName: safeQueryTextSchema.optional(),
  versionNames: z.array(safeQueryTextSchema).max(MAX_VERSION_NAMES).optional(),
  versionNameOp: z.union([z.literal('in'), versionCompareOpSchema]).optional(),
  osVersion: safeQueryTextSchema.optional(),
  osVersionOp: versionCompareOpSchema.optional(),
  platform: platformSchema.optional(),
  defaultChannel: safeQueryTextSchema.optional(),
  devicesId: deviceIdListSchema.optional(),
  deviceIds: deviceIdListSchema.optional(),
  overrides: z.boolean().optional(),
  overrideChannelId: z.number().int().positive().optional(),
  installSources: z.array(safeQueryTextSchema).max(MAX_INSTALL_SOURCES).optional(),
  search: safeQueryTextSchema.optional(),
  customIdMode: z.boolean().optional(),
  order: z.array(orderItemSchema).optional(),
  cursor: cursorSchema.optional(),
  limit: queryLimitSchema.optional(),
  offset: devicesPageOffsetSchema.optional(),
  updated_at_gt: z.string().min(1).max(64).optional(),
  updated_at_lte: z.string().min(1).max(64).optional(),
}
const devicesBodySchema = z.object(devicesBodyShape)
const exportSchema = z.object({
  ...devicesBodyShape,
  format: z.enum(EXPORT_FORMATS).optional(),
  filename: z.string().min(1).max(200).optional(),
})

function resolveVersionNameFilter(body: { versionName?: string, versionNames?: string[] }): string | string[] | undefined {
  const names = (body.versionNames ?? [])
    .map(name => name.trim())
    .filter(Boolean)
  if (names.length)
    return [...new Set(names)]
  const single = body.versionName?.trim()
  return single || undefined
}

function firstVersionName(filter: string | string[] | undefined): string | undefined {
  if (!filter)
    return undefined
  return Array.isArray(filter) ? filter[0] : filter
}

function resolveVersionCompares(body: {
  versionName?: string
  versionNames?: string[]
  versionNameOp?: 'in' | VersionCompareOp
  osVersion?: string
  osVersionOp?: VersionCompareOp
}): {
  versionNameFilter: string | string[] | undefined
  versionNameCompare: VersionCompareFilter | undefined
  osVersionCompare: VersionCompareFilter | undefined
} {
  const names = resolveVersionNameFilter(body)
  const versionNameOp = body.versionNameOp
  const versionNameCompare = versionNameOp && versionNameOp !== 'in'
    ? parseVersionCompareFilter(versionNameOp, firstVersionName(names))
    : undefined
  const osVersionCompare = parseVersionCompareFilter(body.osVersionOp ?? 'eq', body.osVersion)

  return {
    versionNameFilter: versionNameCompare ? undefined : names,
    versionNameCompare,
    osVersionCompare,
  }
}

function hasInvalidDevicesDateOrCursor(body: DataDevice): boolean {
  if (body.updated_at_gt !== undefined && !normalizeAnalyticsEngineCursorTime(body.updated_at_gt))
    return true
  if (body.updated_at_lte !== undefined && !normalizeAnalyticsEngineCursorTime(body.updated_at_lte))
    return true
  if (!body.cursor?.includes('|'))
    return false
  const [cursorTime, cursorDeviceId] = body.cursor.split('|')
  return Boolean(cursorTime && cursorDeviceId && !normalizeAnalyticsEngineCursorTime(cursorTime))
}

function hasInvalidDevicesVersionCompares(body: DataDevice): boolean {
  if (body.osVersion?.trim() && !parseVersionCompareFilter(body.osVersionOp ?? 'eq', body.osVersion))
    return true
  if (!body.versionNameOp || body.versionNameOp === 'in')
    return false
  const names = resolveVersionNameFilter(body)
  const nameList = Array.isArray(names) ? names : names ? [names] : []
  return nameList.length > 1 || !parseVersionCompareFilter(body.versionNameOp, firstVersionName(names))
}

async function parseAuthorizedDevicesBody(c: Context<MiddlewareKeyVariables>, schema: typeof devicesBodySchema | typeof exportSchema, logLabel: string) {
  const bodyRaw = await parseBody<DataDevice>(c)
  if (hasInvalidQueryLimitInput(bodyRaw.limit))
    throw simpleError('invalid_body', 'Invalid body')
  const parsed = safeParseSchema(schema, bodyRaw)
  if (!parsed.success)
    throw simpleError('invalid_body', 'Invalid body', { error: parsed.error })
  const body = parsed.data as DataDevice
  if (hasUnsafeDevicesQueryText(body) || hasInvalidDevicesDateOrCursor(body) || hasInvalidDevicesVersionCompares(body))
    throw simpleError('invalid_body', 'Invalid body')
  cloudlog({ requestId: c.get('requestId'), message: logLabel, body })
  if (!(await checkPermission(c, 'app.read_devices', { appId: body.appId })))
    throw simpleError('app_access_denied', 'You can\'t access this app', { app_id: body.appId })
  return body
}

/**
 * Device ids forced to a channel, resolved here instead of the console downloading
 * them and posting them back. Returns undefined when no override filter applies,
 * and intersects with explicitly requested ids. RLS still applies (caller client).
 */
async function resolveOverrideDeviceIds(c: Context<MiddlewareKeyVariables>, body: DataDevice): Promise<string[] | undefined> {
  if (!body.overrides && body.overrideChannelId === undefined)
    return undefined
  const requested = body.devicesId ?? body.deviceIds
  let data: { device_id: string }[]
  try {
    data = await withRlsContext(c, authPrincipal(c, c.get('auth')!), client =>
      // One row past the ceiling tells "exactly at the limit" from "over it".
      listOverrideDeviceIds.run(client, {
        appId: body.appId,
        channelId: body.overrideChannelId ?? null,
        deviceIds: requested?.length ? requested : null,
        limit: MAX_OVERRIDE_DEVICE_IDS + 1,
      }))
  }
  catch (error) {
    throw simpleError('cannot_read_device_overrides', 'Cannot read device overrides', { error })
  }
  if (data.length > MAX_OVERRIDE_DEVICE_IDS)
    throw simpleError('too_many_device_overrides', `Filtering by forced devices supports up to ${MAX_OVERRIDE_DEVICE_IDS} devices`, { app_id: body.appId })
  return data.map(row => row.device_id)
}

/** Console pages are numbered; scan continuation cursors must not become the next page cursor. */
const MAX_CONSOLE_SCAN_CONTINUATIONS = 2

async function readConsoleDevicesPage(
  c: Context,
  params: ReadDevicesParams,
  customIdMode: boolean,
): Promise<ReadDevicesResponse> {
  const pageLimit = params.limit ?? DEFAULT_LIMIT
  let merged = await readDevices(c, params, customIdMode)
  // Each read can already scan 40 candidate pages. Never return an unfinished
  // scan as a successful numbered page, even if the provider stops advancing.
  const seen = new Set([params.cursor])
  while (merged.hasMore && merged.data.length < pageLimit) {
    if (!merged.nextCursor || seen.has(merged.nextCursor) || seen.size > MAX_CONSOLE_SCAN_CONTINUATIONS)
      throw quickError(503, 'cannot_load_devices', 'Cannot load devices')
    seen.add(merged.nextCursor)
    const rest = await readDevices(c, {
      ...params,
      cursor: merged.nextCursor,
      offset: undefined,
      limit: pageLimit - merged.data.length,
    }, customIdMode)
    merged = {
      data: [...merged.data, ...rest.data],
      nextCursor: rest.nextCursor,
      hasMore: rest.hasMore,
    }
  }
  return merged
}

function toReadDevicesParams(body: z.infer<typeof devicesBodySchema>, limit?: number): { params: ReadDevicesParams, customIdMode: boolean } {
  const devicesIds = body.devicesId ?? body.deviceIds ?? []
  const { versionNameFilter, versionNameCompare, osVersionCompare } = resolveVersionCompares(body)
  return {
    customIdMode: body.customIdMode ?? false,
    params: {
      app_id: body.appId,
      version_name: versionNameFilter,
      version_name_compare: versionNameCompare,
      os_version_compare: osVersionCompare,
      platform: body.platform,
      default_channel: body.defaultChannel?.trim() || undefined,
      deviceIds: devicesIds,
      installSources: body.installSources,
      search: body.search,
      order: body.order,
      cursor: body.cursor,
      offset: body.offset,
      limit,
      updated_at_gt: body.updated_at_gt,
      updated_at_lte: body.updated_at_lte,
    },
  }
}

export const app = new Hono<MiddlewareKeyVariables>()

// Paywall (no-op without Stripe).
const billingGate = orgBillingGate({ fields: { appKeys: ['appId', 'app_id'] } })

app.use('*', useCors)

app.post('/', middlewareAuth(), billingGate, async (c) => {
  const body = await parseAuthorizedDevicesBody(c, devicesBodySchema, 'post devices body')
  const overrideIds = await resolveOverrideDeviceIds(c, body)
  // An override filter that matches nothing must not fall back to every device.
  if (overrideIds?.length === 0)
    return c.json(body.count ? { count: 0 } : { data: [], hasMore: false })
  if (overrideIds)
    body.devicesId = overrideIds
  const devicesIds = body.devicesId ?? body.deviceIds ?? []
  const { versionNameFilter, versionNameCompare, osVersionCompare } = resolveVersionCompares(body)
  if (body.installSourceCounts)
    return c.json({ installSources: await countInstallSources(c, body.appId) })
  if (body.count) {
    return c.json({
      count: await countDevices(
        c,
        body.appId,
        body.customIdMode ?? false,
        devicesIds,
        versionNameFilter,
        body.search?.trim(),
        {
          platform: body.platform,
          defaultChannel: body.defaultChannel?.trim() || undefined,
          updatedAt: { gt: body.updated_at_gt, lte: body.updated_at_lte },
          osVersionCompare,
          versionNameCompare,
        },
      ),
    })
  }
  const { params, customIdMode } = toReadDevicesParams(body, body.limit)
  return c.json(await readConsoleDevicesPage(c, params, customIdMode))
})

app.post('/export', middlewareAuth(), billingGate, async (c) => {
  const body = await parseAuthorizedDevicesBody(c, exportSchema, 'post devices export body')
  const overrideIds = await resolveOverrideDeviceIds(c, body)
  if (overrideIds)
    body.devicesId = overrideIds
  const format = body.format ?? 'csv'
  const limit = Math.min(Math.max(body.limit ?? DEFAULT_EXPORT_LIMIT, 1), DEFAULT_EXPORT_LIMIT)
  const { params, customIdMode } = toReadDevicesParams(body, limit)
  // An override filter that matches nothing exports nothing rather than every device.
  const rows = overrideIds?.length === 0
    ? []
    : (await readDevices(c, { ...params, cursor: undefined, offset: undefined }, customIdMode, { requireCompletePage: true })).data

  if (format === 'json') {
    return c.json({
      format: 'json',
      data: rows,
      limit,
      rowCount: rows.length,
    })
  }

  const header = [
    'device_id',
    'custom_id',
    'platform',
    'os_version',
    'version_name',
    'version_build',
    'plugin_version',
    'updated_at',
    'is_prod',
    'is_emulator',
    'install_source',
    'country_code',
  ] as const
  const csv = toCsv(header, rows.map(row => ({
    device_id: row.device_id ?? '',
    custom_id: row.custom_id ?? '',
    platform: row.platform ?? '',
    os_version: row.os_version ?? '',
    version_name: row.version_name ?? '',
    version_build: row.version_build ?? '',
    plugin_version: row.plugin_version ?? '',
    updated_at: row.updated_at ?? '',
    is_prod: row.is_prod ?? '',
    is_emulator: row.is_emulator ?? '',
    install_source: row.install_source ?? '',
    country_code: row.country_code ?? '',
  })))
  const defaultFilename = `capgo-devices-${body.appId}-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.csv`
  const safeFilename = sanitizeFilename(body.filename, 'csv')
  return c.json({
    format: 'csv',
    filename: safeFilename || defaultFilename,
    contentType: 'text/csv; charset=utf-8',
    limit,
    rowCount: rows.length,
    csv,
  })
})
