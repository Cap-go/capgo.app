import { beforeEach, describe, expect, it, vi } from 'vitest'
import { app as devicesApp } from '../supabase/functions/_backend/private/devices.ts'
import { app as statsApp } from '../supabase/functions/_backend/private/stats.ts'
import { MAX_ANALYTICS_ENGINE_INDEX_BYTES } from '../supabase/functions/_backend/plugin_runtime/utils/analyticsEngineWrite.ts'
import { MAX_DEVICE_ID_FILTER } from '../supabase/functions/_backend/utils/privateAnalyticsValidation.ts'

const checkPermissionMock = vi.fn()
const countDevicesMock = vi.fn()
const readDevicesMock = vi.fn()
const readStatsMock = vi.fn()
const readStatsInsightsMock = vi.fn()

vi.mock('../supabase/functions/_backend/utils/hono_middleware.ts', () => ({
  middlewareAuth: () => async (_c: unknown, next: () => Promise<void>) => {
    await next()
  },
}))

vi.mock('../supabase/functions/_backend/utils/rbac.ts', () => ({
  checkPermission: (...args: unknown[]) => checkPermissionMock(...args),
}))

vi.mock('../supabase/functions/_backend/utils/stats.ts', () => ({
  countDevices: (...args: unknown[]) => countDevicesMock(...args),
  readDevices: (...args: unknown[]) => readDevicesMock(...args),
  readStats: (...args: unknown[]) => readStatsMock(...args),
  readStatsInsights: (...args: unknown[]) => readStatsInsightsMock(...args),
}))

function deviceIdList(length: number) {
  return Array.from({ length }, (_, i) => `00000000-0000-4000-8000-${i.toString(16).padStart(12, '0')}`)
}

function postJson(url: string, body: unknown) {
  return new Request(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  })
}

async function expectInvalidBody(response: Response) {
  expect(response.status).toBe(400)
  expect(await response.text()).toContain('Invalid body')
}

async function expectRejectedStatsBody(body: Record<string, unknown>, url = 'http://local/') {
  const response = await statsApp.request(postJson(url, {
    appId: 'com.example.app',
    ...body,
  }))

  await expectInvalidBody(response)
  expect(checkPermissionMock).not.toHaveBeenCalled()
  expect(readStatsMock).not.toHaveBeenCalled()
}

async function expectRejectedDevicesBody(body: Record<string, unknown>) {
  const response = await devicesApp.request(postJson('http://local/', {
    appId: 'com.example.app',
    ...body,
  }))

  await expectInvalidBody(response)
  expect(checkPermissionMock).not.toHaveBeenCalled()
  expect(readDevicesMock).not.toHaveBeenCalled()
  expect(countDevicesMock).not.toHaveBeenCalled()
}

const exportDeviceRow = {
  device_id: '00000000-0000-0000-0000-000000000001',
  custom_id: '',
  platform: 'android',
  os_version: '14',
  version_name: '1.2.3',
  version_build: '1.0.0',
  plugin_version: '6.0.0',
  updated_at: '2026-08-19T00:00:00.000Z',
  is_prod: true,
  is_emulator: false,
  install_source: 'play_store',
  country_code: 'US',
}

beforeEach(() => {
  vi.clearAllMocks()
  checkPermissionMock.mockResolvedValue(true)
  countDevicesMock.mockResolvedValue(0)
  readDevicesMock.mockResolvedValue([])
  readStatsMock.mockResolvedValue([])
  readStatsInsightsMock.mockResolvedValue({
    summary: { total: 0, device_count: 0, action_count: 0 },
    actions: [],
    daily: [],
    versions: [],
    devices: [],
  })
})

function reverseDomainAppIdOfByteLength(byteLength: number): string {
  const suffix = '.app'
  const prefix = 'com.'
  const middleLen = byteLength - prefix.length - suffix.length
  expect(middleLen).toBeGreaterThan(0)
  const appId = `${prefix}${'a'.repeat(middleLen)}${suffix}`
  expect(new TextEncoder().encode(appId).length).toBe(byteLength)
  return appId
}

describe('private analytics route validation', () => {
  it('accepts a 96-byte app id on /private/stats when the analytics index is the app id', async () => {
    const appId = reverseDomainAppIdOfByteLength(MAX_ANALYTICS_ENGINE_INDEX_BYTES)
    const response = await statsApp.request(postJson('http://local/', { appId }))

    expect(response.status).toBe(200)
    expect(readStatsMock).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ app_id: appId }))
  })

  it('accepts 94-byte app ids on /private/stats (plugin path parity)', async () => {
    const appId = reverseDomainAppIdOfByteLength(94)
    const response = await statsApp.request(postJson('http://local/', { appId }))

    expect(response.status).toBe(200)
    expect(readStatsMock).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ app_id: appId }))
  })

  it('accepts a 97-byte app id on /private/stats (format only, no AE index gate)', async () => {
    const appId = reverseDomainAppIdOfByteLength(MAX_ANALYTICS_ENGINE_INDEX_BYTES + 1)
    const response = await statsApp.request(postJson('http://local/', { appId }))

    expect(response.status).toBe(200)
    expect(readStatsMock).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ app_id: appId }))
  })

  it('accepts a 97-byte app id on /private/devices (format only, no AE index gate)', async () => {
    const appId = reverseDomainAppIdOfByteLength(MAX_ANALYTICS_ENGINE_INDEX_BYTES + 1)
    const response = await devicesApp.request(postJson('http://local/', { appId }))

    expect(response.status).toBe(200)
    expect(readDevicesMock).toHaveBeenCalled()
  })

  it.each([
    ['malformed deviceIds', { devicesId: ['1) OR 1=1 --'] }],
    ['malformed actions', { actions: ['get', '\' OR 1=1 --'] }],
    ['non-numeric limits', { limit: '1 UNION SELECT 1' }],
    ['decimal limits', { limit: 1.5 }],
    ['boolean limits', { limit: true }],
    ['control characters in search', { search: 'bad\u0000query' }],
    ['invalid rangeStart dates', { rangeStart: 'not-a-date' }],
    ['more deviceIds than the filter cap', { devicesId: deviceIdList(MAX_DEVICE_ID_FILTER + 1) }],
  ])('rejects %s on /private/stats', async (_label, body) => {
    await expectRejectedStatsBody(body)
  })

  it('accepts backend_refusal on /private/stats', async () => {
    const response = await statsApp.request(postJson('http://local/', {
      appId: 'com.example.app',
      actions: ['backend_refusal'],
    }))

    expect(response.status).toBe(200)
    expect(checkPermissionMock).toHaveBeenCalledTimes(1)
    expect(readStatsMock).toHaveBeenCalledTimes(1)
  })

  it('normalizes epoch range dates on /private/stats', async () => {
    const response = await statsApp.request(postJson('http://local/', {
      appId: 'com.example.app',
      rangeStart: '1704067200000',
      rangeEnd: 1704153600000,
    }))

    expect(response.status).toBe(200)
    expect(readStatsMock).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      start_date: '2024-01-01T00:00:00.000Z',
      end_date: '2024-01-02T00:00:00.000Z',
    }))
  })

  it('rejects malformed deviceIds on /private/stats/export', async () => {
    await expectRejectedStatsBody({
      devicesId: ['1) OR 1=1 --'],
      format: 'json',
    }, 'http://local/export')
  })

  it.each([
    ['malformed deviceIds', { devicesId: ['1) OR 1=1 --'] }],
    ['non-numeric limits', { limit: '1 UNION SELECT 1' }],
    ['decimal limits', { limit: 1.5 }],
    ['boolean limits', { limit: true }],
    ['invalid platform', { platform: 'windows' }],
    ['multiple versionNames for numeric bundle operators', { versionNames: ['1.0.0', '2.0.0'], versionNameOp: 'gte' }],
    ['non-numeric osVersion', { osVersion: 'not-a-version', osVersionOp: 'gte' }],
    ['more devicesId than the filter cap', { devicesId: deviceIdList(MAX_DEVICE_ID_FILTER + 1) }],
    ['more legacy deviceIds than the filter cap', { deviceIds: deviceIdList(MAX_DEVICE_ID_FILTER + 1) }],
    ['too many installSources', { installSources: Array.from({ length: 51 }, (_, i) => `source-${i}`) }],
  ])('rejects %s on /private/devices', async (_label, body) => {
    await expectRejectedDevicesBody(body)
  })

  it('accepts a device id filter at the cap on /private/stats', async () => {
    const response = await statsApp.request(postJson('http://local/', {
      appId: 'com.example.app',
      devicesId: deviceIdList(MAX_DEVICE_ID_FILTER),
    }))

    expect(response.status).toBe(200)
    expect(readStatsMock).toHaveBeenCalledTimes(1)
  })

  it('accepts versionName on /private/stats/insights', async () => {
    const response = await statsApp.request(postJson('http://local/insights', {
      appId: 'com.example.app',
      days: 7,
      versionName: '1.2.3',
    }))

    expect(response.status).toBe(200)
    expect(readStatsInsightsMock).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      app_id: 'com.example.app',
      version_name: '1.2.3',
    }))
  })

  it('defaults /private/stats/insights to updater failures without native signals', async () => {
    const response = await statsApp.request(postJson('http://local/insights', {
      appId: 'com.example.app',
      days: 7,
    }))

    expect(response.status).toBe(200)
    const params = readStatsInsightsMock.mock.calls.at(-1)?.[1] as { actions: string[] }
    expect(params.actions).toContain('download_fail')
    expect(params.actions).toContain('update_fail')
    expect(params.actions.some(action => action.startsWith('app_') || action.startsWith('webview_'))).toBe(false)
  })

  it('rejects control characters in versionName on /private/stats/insights', async () => {
    const response = await statsApp.request(postJson('http://local/insights', {
      appId: 'com.example.app',
      days: 7,
      versionName: 'bad\u0000version',
    }))

    await expectInvalidBody(response)
    expect(readStatsInsightsMock).not.toHaveBeenCalled()
  })

  it('accepts platform and versionName filters on /private/devices', async () => {
    readDevicesMock.mockResolvedValue({ data: [], nextCursor: undefined, hasMore: false })

    const response = await devicesApp.request(postJson('http://local/', {
      appId: 'com.example.app',
      platform: 'ios',
      versionName: '1.2.3',
    }))

    expect(response.status).toBe(200)
    expect(checkPermissionMock).toHaveBeenCalled()
    expect(readDevicesMock).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      app_id: 'com.example.app',
      platform: 'ios',
      version_name: '1.2.3',
    }), false)
  })

  it('accepts versionNames multi-select filters on /private/devices', async () => {
    readDevicesMock.mockResolvedValue({ data: [], nextCursor: undefined, hasMore: false })

    const response = await devicesApp.request(postJson('http://local/', {
      appId: 'com.example.app',
      versionNames: ['1.2.3', '2.0.0'],
    }))

    expect(response.status).toBe(200)
    expect(readDevicesMock).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      app_id: 'com.example.app',
      version_name: ['1.2.3', '2.0.0'],
    }), false)
  })

  it('passes platform to countDevices on /private/devices', async () => {
    countDevicesMock.mockResolvedValue(7)

    const response = await devicesApp.request(postJson('http://local/', {
      appId: 'com.example.app',
      count: true,
      platform: 'android',
      versionName: '2.0.0',
    }))

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ count: 7 })
    expect(countDevicesMock).toHaveBeenCalledWith(
      expect.anything(),
      'com.example.app',
      false,
      [],
      '2.0.0',
      undefined,
      expect.objectContaining({
        platform: 'android',
      }),
    )
  })

  it('passes osVersion compare filters on /private/devices', async () => {
    readDevicesMock.mockResolvedValue({ data: [], nextCursor: undefined, hasMore: false })

    const response = await devicesApp.request(postJson('http://local/', {
      appId: 'com.example.app',
      platform: 'android',
      osVersion: '14',
      osVersionOp: 'gte',
      versionNames: ['1.2.3'],
      versionNameOp: 'lte',
    }))

    expect(response.status).toBe(200)
    expect(readDevicesMock).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      app_id: 'com.example.app',
      platform: 'android',
      os_version_compare: { op: 'gte', value: '14' },
      version_name_compare: { op: 'lte', value: '1.2.3' },
    }), false)
  })

  it.each([0, 1])('finishes a sparse scan with %i initial matches inside the same console page', async (initial) => {
    const first = initial ? [{ device_id: 'first' }] : []
    const last = { device_id: 'last' }
    readDevicesMock
      .mockResolvedValueOnce({ data: first, nextCursor: 'scan-boundary', hasMore: true })
      .mockResolvedValueOnce({ data: [last], hasMore: false })

    const response = await devicesApp.request(postJson('http://local/', {
      appId: 'com.example.app',
      osVersion: '14',
      osVersionOp: 'gte',
      limit: 10,
    }))

    expect(await response.json()).toEqual({ data: [...first, last], hasMore: false })
    expect(readDevicesMock).toHaveBeenCalledTimes(2)
    expect(readDevicesMock).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({
      cursor: 'scan-boundary',
      limit: 10 - initial,
      offset: undefined,
      os_version_compare: { op: 'gte', value: '14' },
    }), false)
  })

  it('merges a partial sparse scan chunk with the rest of the same console page', async () => {
    readDevicesMock
      .mockResolvedValueOnce({ data: [{ device_id: 'a' }, { device_id: 'b' }], nextCursor: 'scan-mid', hasMore: true })
      .mockResolvedValueOnce({ data: [{ device_id: 'sole' }], hasMore: false })

    const response = await devicesApp.request(postJson('http://local/', {
      appId: 'com.example.app',
      versionName: '1.0.0',
      versionNameOp: 'lte',
      limit: 10,
    }))

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      data: [{ device_id: 'a' }, { device_id: 'b' }, { device_id: 'sole' }],
      hasMore: false,
    })
    expect(readDevicesMock).toHaveBeenNthCalledWith(2, expect.anything(), expect.objectContaining({
      cursor: 'scan-mid',
      limit: 8,
    }), false)
  })

  it('chains sparse scan continuations until the console page is filled or the scan ends', async () => {
    const sole = { device_id: 'sole' }
    readDevicesMock
      .mockResolvedValueOnce({ data: [], nextCursor: 'scan-1', hasMore: true })
      .mockResolvedValueOnce({ data: [], nextCursor: 'scan-2', hasMore: true })
      .mockResolvedValueOnce({ data: [sole], hasMore: false })

    const response = await devicesApp.request(postJson('http://local/', {
      appId: 'com.example.app',
      versionName: '1.0.0',
      versionNameOp: 'lte',
      limit: 10,
    }))

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ data: [sole], hasMore: false })
    expect(readDevicesMock).toHaveBeenCalledTimes(3)
    expect(readDevicesMock).toHaveBeenNthCalledWith(2, expect.anything(), expect.objectContaining({
      cursor: 'scan-1',
      limit: 10,
      offset: undefined,
    }), false)
    expect(readDevicesMock).toHaveBeenNthCalledWith(3, expect.anything(), expect.objectContaining({
      cursor: 'scan-2',
      limit: 10,
      offset: undefined,
    }), false)
  })

  it('rejects an empty incomplete console page when the continuation cap is reached', async () => {
    const maxContinuations = 2
    readDevicesMock.mockResolvedValueOnce({ data: [], nextCursor: 'scan-0', hasMore: true })
    for (let i = 1; i <= maxContinuations; i++)
      readDevicesMock.mockResolvedValueOnce({ data: [], nextCursor: `scan-${i}`, hasMore: true })

    const response = await devicesApp.request(postJson('http://local/', {
      appId: 'com.example.app',
      versionName: '1.0.0',
      versionNameOp: 'lte',
      limit: 10,
    }))

    expect(response.status).toBe(503)
    expect(readDevicesMock).toHaveBeenCalledTimes(maxContinuations + 1)
  })

  it.each([
    { cursors: ['scan-1', 'scan-2', 'scan-3'], reason: 'exhausted budget' },
    { cursors: ['scan-1', 'scan-1'], reason: 'repeated cursor' },
    { cursors: [undefined], reason: 'missing cursor' },
  ])('rejects an incomplete console page on $reason', async ({ cursors }) => {
    for (const nextCursor of cursors)
      readDevicesMock.mockResolvedValueOnce({ data: [{ device_id: 'partial' }], nextCursor, hasMore: true })

    const response = await devicesApp.request(postJson('http://local/', {
      appId: 'com.example.app',
      osVersion: '14',
      osVersionOp: 'gte',
      limit: 10,
    }))

    expect(response.status).toBe(503)
    expect(readDevicesMock).toHaveBeenCalledTimes(cursors.length)
  })

  it('passes osVersion compare filters to countDevices on /private/devices', async () => {
    countDevicesMock.mockResolvedValue(3)

    const response = await devicesApp.request(postJson('http://local/', {
      appId: 'com.example.app',
      count: true,
      platform: 'android',
      osVersion: '14',
      osVersionOp: 'gte',
      versionNames: ['1.2.3'],
      versionNameOp: 'lte',
    }))

    expect(response.status).toBe(200)
    expect(countDevicesMock).toHaveBeenCalledWith(
      expect.anything(),
      'com.example.app',
      false,
      [],
      undefined,
      undefined,
      expect.objectContaining({
        platform: 'android',
        osVersionCompare: { op: 'gte', value: '14' },
        versionNameCompare: { op: 'lte', value: '1.2.3' },
      }),
    )
  })

  it('exports devices as csv on /private/devices/export', async () => {
    readDevicesMock.mockResolvedValue({
      data: [exportDeviceRow],
      nextCursor: undefined,
      hasMore: false,
    })

    const response = await devicesApp.request(postJson('http://local/export', {
      appId: 'com.example.app',
      format: 'csv',
      osVersion: '14',
      osVersionOp: 'gte',
    }))

    expect(response.status).toBe(200)
    const payload = await response.json() as { format: string, csv: string, rowCount: number }
    expect(payload.format).toBe('csv')
    expect(payload.rowCount).toBe(1)
    expect(payload.csv.startsWith('device_id,custom_id,platform,os_version,version_name,version_build,plugin_version,updated_at,is_prod,is_emulator,install_source,country_code\n')).toBe(true)
    expect(readDevicesMock).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      os_version_compare: { op: 'gte', value: '14' },
    }), false, { requireCompletePage: true })
  })

  it('exports devices as json on /private/devices/export', async () => {
    readDevicesMock.mockResolvedValue({
      data: [exportDeviceRow],
      nextCursor: undefined,
      hasMore: false,
    })

    const response = await devicesApp.request(postJson('http://local/export', {
      appId: 'com.example.app',
      format: 'json',
      osVersion: '14',
      osVersionOp: 'gte',
    }))

    expect(response.status).toBe(200)
    const payload = await response.json() as { format: string, data: unknown[], rowCount: number, limit: number, filename?: string }
    expect(payload.format).toBe('json')
    expect(payload.rowCount).toBe(1)
    expect(payload.limit).toBe(10_000)
    expect(Array.isArray(payload.data)).toBe(true)
    expect(payload.data).toHaveLength(1)
    expect(payload.filename).toBeUndefined()
  })

  it.each([
    ['unparseable updated_at_gt', { updated_at_gt: 'not-a-date' }],
    ['impossible calendar date in updated_at_gt', { updated_at_gt: '2026-02-30T12:00:00Z' }],
    ['unparseable updated_at_lte', { updated_at_lte: '2026-12-11\'' }],
    ['malformed cursor timestamp', { cursor: '2026-12-11\'|00000000-0000-4000-8000-000000000001' }],
    ['control characters in installSources', { installSources: ['play_store\u0000'] }],
  ])('rejects %s on /private/devices', async (_label, body) => {
    await expectRejectedDevicesBody(body)
  })

  it('accepts apostrophe search terms on /private/devices', async () => {
    readDevicesMock.mockResolvedValue({ data: [], nextCursor: undefined, hasMore: false })

    const response = await devicesApp.request(postJson('http://local/', {
      appId: 'com.example.app',
      search: 'f\'',
    }))

    expect(response.status).toBe(200)
    expect(readDevicesMock).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      app_id: 'com.example.app',
      search: 'f\'',
    }), false)
  })
})
