import { describe, expect, it, vi } from 'vitest'
import {
  buildOnPremExternalDataPoints,
  enqueueSnippetEdgeStatsFile,
  ONPREM_EDGE_AGG_FALLBACK_APP_ID,
  parseOnPremLogpushLine,
} from '../supabase/functions/_backend/plugin_runtime/utils/snippetEdgeReplay.ts'

function toStream(text: string): ReadableStream<Uint8Array> {
  const bytes = new TextEncoder().encode(text)
  return new ReadableStream({
    start(controller) {
      controller.enqueue(bytes)
      controller.close()
    },
  })
}

describe('on-prem Logpush edge-hit aggregation', () => {
  it('parses cached /updates and /stats lines including batch counts and ignores misses and other paths', () => {
    expect(parseOnPremLogpushLine(JSON.stringify({
      ClientRequestPath: '/updates',
      ResponseHeaders: { 'x-onprem-cached': 'true', 'x-onprem-app-id': 'com.oss.one' },
    }))).toEqual({ appId: 'com.oss.one', kind: 'get', count: 1 })

    expect(parseOnPremLogpushLine(JSON.stringify({
      ClientRequestPath: '/plugin/stats',
      ResponseHeaders: { 'X-Onprem-Cached': 'true', 'X-Onprem-App-Id': 'com.oss.batch', 'X-Onprem-Count': '12' },
    }))).toEqual({ appId: 'com.oss.batch', kind: 'stats', count: 12 })

    // Worker miss (x-onprem-cached: false) was already logged by onPremStats — must not double-count.
    expect(parseOnPremLogpushLine(JSON.stringify({
      ClientRequestPath: '/updates',
      ResponseHeaders: { 'x-onprem-cached': 'false', 'x-onprem-app-id': 'com.oss.one' },
    }))).toBeNull()

    // Non-updates/stats paths (e.g. /channel_self) are ignored.
    expect(parseOnPremLogpushLine(JSON.stringify({
      ClientRequestPath: '/channel_self',
      ResponseHeaders: { 'x-onprem-cached': 'true', 'x-onprem-app-id': 'com.oss.one' },
    }))).toBeNull()

    // Missing app id falls back to __edge_agg__ and invalid count falls back to 1.
    expect(parseOnPremLogpushLine(JSON.stringify({
      ClientRequestPath: '/stats',
      ResponseHeaders: { 'x-onprem-cached': 'true', 'x-onprem-count': 'bogus' },
    }))).toEqual({ appId: ONPREM_EDGE_AGG_FALLBACK_APP_ID, kind: 'stats', count: 1 })
  })

  it('caps emitted points while keeping heaviest apps and folding tail losslessly into __edge_agg__', () => {
    const totals = new Map([
      ['get\0com.oss.heavy', { appId: 'com.oss.heavy', kind: 'get' as const, count: 500 }],
      ['stats\0com.oss.heavy', { appId: 'com.oss.heavy', kind: 'stats' as const, count: 300 }],
      ['get\0com.oss.mid', { appId: 'com.oss.mid', kind: 'get' as const, count: 50 }],
      ['get\0com.oss.small1', { appId: 'com.oss.small1', kind: 'get' as const, count: 3 }],
      ['stats\0com.oss.small2', { appId: 'com.oss.small2', kind: 'stats' as const, count: 7 }],
    ])

    const points = buildOnPremExternalDataPoints(totals, 4)
    expect(points).toHaveLength(4)
    expect(points[0]).toEqual({ blobs: ['edge_agg', 'get', 'unknown', ''], doubles: [0, 500], indexes: ['com.oss.heavy'] })
    expect(points[1]).toEqual({ blobs: ['edge_agg', 'stats', 'unknown', ''], doubles: [0, 300], indexes: ['com.oss.heavy'] })
    expect(points[2]).toEqual({ blobs: ['edge_agg', 'get', 'unknown', ''], doubles: [0, 53], indexes: [ONPREM_EDGE_AGG_FALLBACK_APP_ID] })
    expect(points[3]).toEqual({ blobs: ['edge_agg', 'stats', 'unknown', ''], doubles: [0, 7], indexes: [ONPREM_EDGE_AGG_FALLBACK_APP_ID] })

    const sumBefore = [...totals.values()].reduce((acc, item) => acc + item.count, 0)
    const sumAfter = points.reduce((acc, point) => acc + point.doubles[1], 0)
    expect(sumAfter).toBe(sumBefore)
  })

  it('writes aggregated APP_LOG_EXTERNAL points per file without queueing replay messages', async () => {
    const ndjson = [
      JSON.stringify({ ClientRequestPath: '/updates', ResponseHeaders: { 'x-onprem-cached': 'true', 'x-onprem-app-id': 'com.oss.alpha' } }),
      JSON.stringify({ ClientRequestPath: '/updates', ResponseHeaders: { 'x-onprem-cached': 'true', 'x-onprem-app-id': 'com.oss.alpha' } }),
      JSON.stringify({ ClientRequestPath: '/stats', ResponseHeaders: { 'x-onprem-cached': 'true', 'x-onprem-app-id': 'com.oss.alpha', 'x-onprem-count': '5' } }),
      JSON.stringify({ ClientRequestPath: '/stats', ResponseHeaders: { 'x-onprem-cached': 'true', 'x-onprem-app-id': 'com.oss.beta' } }),
      JSON.stringify({ ClientRequestPath: '/updates', ResponseHeaders: { 'x-onprem-cached': 'false', 'x-onprem-app-id': 'com.oss.alpha' } }),
    ].join('\n')

    const deletedKeys: string[] = []
    const sendBatch = vi.fn()
    const writeDataPoint = vi.fn()
    const env = {
      SNIPPET_EDGE_STATS_LOGS: {
        get: vi.fn(async (key: string) => key === '20261211/log.ndjson' ? { body: toStream(ndjson) } : null),
        delete: vi.fn(async (key: string) => { deletedKeys.push(key) }),
        put: vi.fn(),
        head: vi.fn(),
      } as any,
      SNIPPET_EDGE_STATS_REPLAY: {
        sendBatch,
        send: vi.fn(),
      } as any,
      APP_LOG_EXTERNAL: { writeDataPoint } as any,
    }

    const result = await enqueueSnippetEdgeStatsFile(env, '20261211/log.ndjson')
    expect(result).toEqual({
      missing: false,
      records: 0,
      chunks: 0,
      messages: 0,
      invalid: 0,
      onPremPoints: 3,
      onPremEvents: 8,
    })
    expect(sendBatch).not.toHaveBeenCalled()
    expect(deletedKeys).toEqual(['20261211/log.ndjson'])
    expect(writeDataPoint).toHaveBeenCalledTimes(3)
    expect(writeDataPoint.mock.calls.map(call => call[0])).toEqual([
      { blobs: ['edge_agg', 'stats', 'unknown', ''], doubles: [0, 5], indexes: ['com.oss.alpha'] },
      { blobs: ['edge_agg', 'get', 'unknown', ''], doubles: [0, 2], indexes: ['com.oss.alpha'] },
      { blobs: ['edge_agg', 'stats', 'unknown', ''], doubles: [0, 1], indexes: ['com.oss.beta'] },
    ])
  })
})
