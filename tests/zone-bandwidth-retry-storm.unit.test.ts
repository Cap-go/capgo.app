import { describe, expect, it, vi } from 'vitest'
import { __queueConsumerTestUtils__ } from '../supabase/functions/_backend/triggers/queue_consumer.ts'
import {
  GRAPHQL_ALIASES_PER_REQUEST,
  readZoneBandwidthDay,
  resetZoneBandwidthCaches,
  ZONE_GRAPHQL_URL,
  ZoneAnalyticsBudgetDepleted,
} from '../supabase/functions/_backend/utils/zoneBandwidth.ts'

const ZONE = '7fe39404d772c5a0b4444f5a0475a586'
const ZONE_B = 'df17bdd2be16ca09f5232058ce5790ce'
const ORG = '046a36ac-e03c-4590-9257-bd6c9dba9ee8'

describe('readZoneBandwidthDay per-zone writes', () => {
  const apps = [`${ORG}/com.a.app`]
  const now = Date.parse('2026-11-29T10:00:00Z')
  const settings = { data: { viewer: { zones: [{ settings: { httpRequestsAdaptiveGroups: { maxDuration: 2_764_800, notOlderThan: 7_776_000 } } }] } }, errors: null }
  const group = (count: number, edge: number) => ({ count, sum: { edgeResponseBytes: edge }, dimensions: { date: '2026-11-28' } })

  it('afterZone runs for zone A before zone B times out, with bounded GraphQL calls', async () => {
    resetZoneBandwidthCaches()
    let graphQlCalls = 0
    const zoneWrites: number[] = []
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      graphQlCalls++
      expect(String(_url)).toBe(ZONE_GRAPHQL_URL)
      const { query } = JSON.parse(String(init.body)) as { query: string }
      if (query.includes('settings'))
        return Response.json(settings)
      if (query.includes(ZONE_B))
        throw new ZoneAnalyticsBudgetDepleted()
      return Response.json({ data: { viewer: { zones: [{ a0: [group(1, 5_000)] }] } }, errors: null })
    }) as unknown as typeof fetch
    await expect(readZoneBandwidthDay(
      [ZONE, ZONE_B],
      'token',
      '2026-11-28',
      apps,
      fetchMock,
      now,
      async ({ rows }) => {
        zoneWrites.push(rows.length)
      },
    )).rejects.toThrow(ZoneAnalyticsBudgetDepleted)
    expect(zoneWrites).toEqual([1])
    expect(graphQlCalls).toBeLessThanOrEqual(4)
    expect(__queueConsumerTestUtils__.getQueueBatchSize('cron_bandwidth_zone', 10)).toBe(2)
    expect(__queueConsumerTestUtils__.getQueueHttpConcurrency('cron_bandwidth_zone')).toBe(1)
    expect(GRAPHQL_ALIASES_PER_REQUEST).toBe(10)
  })
})