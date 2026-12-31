import { Hono } from 'hono'
import { requestId } from 'hono/request-id'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { app } from '../backend/functions/_backend/triggers/cron_stat_app.ts'
import { queueTriggerHeaders } from '../backend/functions/_backend/triggers/queue_consumer.ts'
import { createQueueMessage } from '../cloudflare_workers/api/queue_do.ts'

const db = vi.hoisted(() => ({
  close: vi.fn(),
  ownership: vi.fn(async () => ({ owner_org: 'test-org', created_at: null, transfer_history: [] })),
  mau: vi.fn(),
  bandwidth: vi.fn(),
  versions: vi.fn(),
  storage: vi.fn(),
  refreshed: vi.fn(async () => ({ refreshed_at: '2026-12-01T00:00:00Z' })),
  log: vi.fn(),
}))

vi.mock('../backend/functions/_backend/utils/pg.ts', () => ({
  getPgClient: async () => ({}),
  closeClient: db.close,
  withPgTransaction: (pg: unknown, run: (pg: unknown) => unknown) => run(pg),
}))
vi.mock('../backend/functions/_backend/triggers/queries.generated.ts', async importOriginal => ({
  ...await importOriginal<typeof import('../backend/functions/_backend/triggers/queries.generated.ts')>(),
  findAppOwnershipForStats: { run: db.ownership },
  getCycleInfoOrg: { run: async () => [{ subscription_anchor_start: '2026-11-01', subscription_anchor_end: '2026-12-01' }] },
  upsertDailyMauBatch: { run: db.mau },
  upsertDailyVersionBatch: { run: db.versions },
  readVersionStorageLifetimes: { run: async () => [{ version_id: 1, added_at: '2026-11-01', size: 1024, removed_at: null }] },
  replaceAppStorageHourly: { run: db.storage },
  readOrgBillingCycleBefore: { run: async () => null },
  markAppStatsRefreshed: { run: db.refreshed },
}))
vi.mock('../backend/functions/_backend/utils/daily_bandwidth.ts', () => ({ upsertDailyBandwidth: db.bandwidth }))
vi.mock('../backend/functions/_backend/utils/logging.ts', async importOriginal => ({
  ...await importOriginal<typeof import('../backend/functions/_backend/utils/logging.ts')>(),
  cloudlog: db.log,
}))
vi.mock('../backend/functions/_backend/utils/stats.ts', () => ({
  readStatsMau: async () => mau,
  readStatsBandwidth: async () => bandwidth,
  readStatsVersion: async () => versions,
}))

const body = { appId: 'com.example.test', orgId: 'test-org', currentHour: '2026-12-01T00:00:00Z' }
const days = Array.from({ length: 30 }, (_, i) => ({ app_id: body.appId, date: `2026-11-${String(i + 1).padStart(2, '0')}` }))
const mau = days.map(day => ({ ...day, mau: 2 }))
const bandwidth = days.map(day => ({ ...day, bandwidth: 100 }))
const versions = days.flatMap(day => Array.from({ length: 25 }, (_, i) => ({
  ...day, version_name: `1.0.${i}`, get: 10, fail: 1, install: 8, uninstall: 1,
})))
const queue = { queueName: 'cron_stat_app', msgId: 7, readCount: 1 }
const route = new Hono().use(requestId({ generator: () => 'test-request' })).route('/triggers/cron_stat_app', app)
route.onError((error, c) => c.json({ error: error.message }, 500))

const Message = createQueueMessage(route)
function dispatch(metadata = queue) {
  const message = new Message({} as never, {} as never)
  const headers = queueTriggerHeaders('test', 'cf-id', metadata)
  return message.fetch(new Request('https://queue-message.test/run', {
    method: 'POST',
    body: JSON.stringify({ functionName: 'cron_stat_app', headers, body }),
  }))
}

describe('cron_stat_app completion', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubEnv('API_SECRET', 'test')
    vi.stubEnv('FILES_BANDWIDTH_ZONE_TAGS', '')
  })
  afterEach(() => vi.unstubAllEnvs())

  it('saves the full cycle before replying to the queue', async () => {
    const response = await dispatch()
    expect(response.status).toBe(200)
    expect(db.mau).toHaveBeenCalledWith(expect.anything(), { rows: mau })
    expect(db.bandwidth).toHaveBeenCalledWith(expect.anything(), bandwidth)
    expect(db.versions).toHaveBeenCalledWith(expect.anything(), { rows: versions })
    expect(db.storage.mock.calls[0][1].rows).toHaveLength(30)
    expect(db.refreshed).toHaveBeenCalledOnce()
    expect(db.close).toHaveBeenCalledOnce()
    expect(await response.json()).toEqual({ status: 'Stats saved' })
    expect(db.log).toHaveBeenCalledWith({ requestId: 'test-request', message: 'mau', mauLength: 30, mauCount: 60 })
    expect(db.log).toHaveBeenCalledWith({ requestId: 'test-request', message: 'bandwidth', bandwidthLength: 30, bandwidthCount: 3000 })
    expect(db.log).toHaveBeenCalledWith({ requestId: 'test-request', message: 'versionUsage', versionUsageLength: 750, versionUsageCount: 15000 })
  })

  it.each([undefined, queue])('returns full data on direct calls even with queue headers (%j)', async (metadata) => {
    const headers = queueTriggerHeaders('test', 'cf-id', metadata)
    const response = await route.request('/triggers/cron_stat_app', { method: 'POST', headers, body: JSON.stringify(body) })
    expect(await response.json()).toEqual({
      status: 'Stats saved', mau, bandwidth, versionUsage: versions,
      storageHourly: {
        rows: days.map(day => ({
          ...day, owner_org: body.orgId, cycle_start: '2026-11-01', storage_byte_hours: 24 * 1024, updated_at: expect.any(String),
        })),
        skippedMissingAddition: 0,
        skippedInvalidInterval: 0,
      },
    })
  })

  it('keeps the full response for other queue names', async () => {
    const response = await dispatch({ ...queue, queueName: 'another_queue' })
    expect(await response.json()).toMatchObject({ status: 'Stats saved', versionUsage: versions })
  })

  it('preserves skip reasons on retries', async () => {
    db.ownership.mockResolvedValueOnce({ owner_org: 'another-org', created_at: null, transfer_history: [] })
    const response = await dispatch({ ...queue, readCount: 2 })
    expect(await response.json()).toEqual({ status: 'skipped', reason: 'owner_org_mismatch' })
    expect(db.mau).not.toHaveBeenCalled()
  })

  it('fails the queue request if marking the refresh fails', async () => {
    db.refreshed.mockRejectedValueOnce(new Error('refresh failed'))
    const response = await dispatch()
    expect(response.status).toBe(500)
    expect(await response.json()).toEqual({ error: 'refresh failed' })
    expect(db.close).toHaveBeenCalledOnce()
  })

  it('propagates a storage failure without marking the refresh complete', async () => {
    db.storage.mockRejectedValueOnce(new Error('storage failed'))
    const response = await dispatch()
    expect(response.status).toBe(500)
    expect(await response.json()).toEqual({ error: 'storage failed' })
    expect(db.refreshed).not.toHaveBeenCalled()
    expect(db.close).toHaveBeenCalledOnce()
  })
})
