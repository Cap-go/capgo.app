import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getUpdateDeliveryStatsByApp } from '../backend/functions/_backend/private/queries.generated.ts'
import { updateDeliveryStatsTestUtils } from '../backend/functions/_backend/private/update_delivery_stats.ts'
import { CacheHelper } from '../backend/functions/_backend/utils/cache.ts'
import * as cloudflare from '../backend/functions/_backend/utils/cloudflare.ts'
import * as logging from '../backend/functions/_backend/utils/logging.ts'
import * as pg from '../backend/functions/_backend/utils/pg.ts'

const read = (days: number) => updateDeliveryStatsTestUtils.readUpdateDeliveryStats({
  req: { url: 'https://example.com/stats' },
  env: { APP_LOG: {} },
  get: () => undefined,
} as any, 'app', days, 'com.demo.app')

function sample(day: string) {
  return Response.json({
    meta: ['app_id', 'action', 'device_id', 'created_at', 'duration_ms'].map(name => ({ name, type: 'String' })),
    data: [{ app_id: 'com.demo.app', action: 'download_complete', device_id: day, created_at: day, duration_ms: '100' }],
  })
}

describe('update delivery fallback', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: new Date('2026-07-30T12:00:00Z') })
    vi.spyOn(logging, 'cloudlog').mockImplementation(() => {})
    vi.spyOn(logging, 'cloudlogErr').mockImplementation(() => {})
    vi.spyOn(CacheHelper.prototype, 'matchJson').mockResolvedValue(null)
    vi.spyOn(CacheHelper.prototype, 'putJson').mockResolvedValue(true)
    vi.spyOn(pg, 'getPgClient').mockResolvedValue({} as pg.PgClient)
    vi.spyOn(pg, 'closeClient').mockImplementation(() => {})
    vi.spyOn(getUpdateDeliveryStatsByApp, 'run').mockResolvedValue({
      daily: [],
      overview: { samples: 17, devices: 3 },
    })
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('cancels a retry and slow reads, drains them and logs only the failed day before a full fallback', async () => {
    const failure = Promise.withResolvers<Response>()
    const slow = Promise.withResolvers<Response>()
    const signals: AbortSignal[] = []
    const fetch = vi.fn((_url: string, init: RequestInit) => {
      const signal = init.signal!
      signals.push(signal)
      switch (signals.length) {
        case 1: return new Response('retry', { status: 429, headers: { 'Retry-After': '2' } })
        case 2: return slow.promise // Simulate a fetch that takes time to settle on abort.
        case 3: return failure.promise
        default: return new Promise<Response>((_, reject) => {
          signal.addEventListener('abort', () => reject(new Error('cancelled')), { once: true })
        })
      }
    })
    vi.stubGlobal('fetch', fetch)

    const result = read(30)
    await vi.advanceTimersByTimeAsync(0)
    expect(fetch).toHaveBeenCalledTimes(4)
    expect(vi.getTimerCount()).toBe(1)
    failure.resolve(new Response('unavailable', { status: 503 }))
    await vi.advanceTimersByTimeAsync(0)
    expect(signals.every(signal => signal.aborted)).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
    expect(pg.getPgClient).not.toHaveBeenCalled()
    slow.reject(new Error('delayed cancellation'))

    const response = await result
    expect(fetch).toHaveBeenCalledTimes(4)
    expect(getUpdateDeliveryStatsByApp.run).toHaveBeenCalledExactlyOnceWith(expect.anything(), expect.objectContaining({
      appId: 'com.demo.app',
      startAt: '2026-07-01T00:00:00.000Z',
      endExclusive: '2026-07-31T00:00:00.000Z',
    }))
    expect(response.overview.samples).toBe(17)
    expect(CacheHelper.prototype.putJson).toHaveBeenCalledExactlyOnceWith(expect.anything(), response, 300)
    const errors = vi.mocked(logging.cloudlogErr).mock.calls.map(([entry]) => entry)
    const root = expect.objectContaining({ message: 'runQueryToCFA HTTP 503: unavailable' })
    expect(errors.filter(e => e.message === 'update_delivery_stats CF chunk failed')).toEqual([
      expect.objectContaining({ chunk_start: '2026-07-03T00:00:00.000Z', error: root }),
    ])
    expect(errors).toContainEqual(expect.objectContaining({ message: 'CF update delivery stats failed, falling back to Postgres', error: root }))
  })

  it('discards partial samples when a full page ends on an ambiguous cursor', async () => {
    const event = {
      app_id: 'com.demo.app',
      device_id: 'device-1',
      action: 'download_complete',
      version_name: '1.0.0',
      metadata: null,
      duration_ms: 100,
      created_at: '2026-07-01T12:00:00Z',
    }
    const query = vi.spyOn(cloudflare, 'readUpdateDeliveryTimingEventsCF')
      .mockResolvedValueOnce(Array.from({ length: cloudflare.MAX_ANALYTICS_QUERY_LIMIT }, () => event))
      .mockImplementation((_c, _params, signal) => new Promise((_, reject) => {
        signal!.addEventListener('abort', () => reject(signal!.reason), { once: true })
      }))

    const response = await read(30)
    expect(query).toHaveBeenCalledTimes(4)
    expect(response.overview.samples).toBe(17)
    expect(getUpdateDeliveryStatsByApp.run).toHaveBeenCalledOnce()
  })

  it('keeps a recoverable 429 on Analytics Engine and includes both days', async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(new Response('retry', { status: 429 }))
      .mockResolvedValueOnce(sample('2026-07-30'))
      .mockResolvedValueOnce(sample('2026-07-29'))
    vi.stubGlobal('fetch', fetch)
    const result = read(2)
    await vi.advanceTimersByTimeAsync(1000)
    expect((await result).daily.samples).toEqual([1, 1])
    expect(fetch).toHaveBeenCalledTimes(3)
    expect(fetch.mock.calls[2]![1].body).toBe(fetch.mock.calls[0]![1].body)
    expect(pg.getPgClient).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })
})
