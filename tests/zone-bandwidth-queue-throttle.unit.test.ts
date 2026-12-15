import { afterEach, describe, expect, it, vi } from 'vitest'
import { GRAPHQL_ALIASES_PER_REQUEST, ZONE_BANDWIDTH_BUDGET_ERROR, ZONE_BANDWIDTH_BUDGET_RETRY_SECONDS } from '../supabase/functions/_backend/utils/zoneBandwidth.ts'
import { mockPgClient } from './support/reylo-mock-client.ts'

function parsePgIntArray(value: unknown): number[] {
  if (Array.isArray(value))
    return value.map(Number)
  if (typeof value === 'string' && value.startsWith('{') && value.endsWith('}')) {
    const inner = value.slice(1, -1)
    if (!inner)
      return []
    return inner.split(',').map(part => Number(part.replace(/^"|"$/g, '')))
  }
  return []
}

const mocks = vi.hoisted(() => {
  const deletedMsgIds: number[][] = []
  const queryFn = vi.fn(async (sql: string, params?: readonly unknown[]) => {
    if (sql.includes('delay_cron_bandwidth_zone_queue_messages'))
      throw new Error('delay reject')
    if (sql.includes('pgmq.delete')) {
      deletedMsgIds.push(parsePgIntArray(params?.[1]))
      return { rows: [] }
    }
    if (sql.includes('mass_edit_queue_messages_cf_ids'))
      return { rows: [] }
    return { rows: [] }
  })
  return { queryFn, deletedMsgIds }
})

const reyloClient = mockPgClient((sql, params) => mocks.queryFn(sql, params))

vi.mock('../supabase/functions/_backend/utils/pg.ts', () => ({
  getPgClient: vi.fn(async () => reyloClient),
  closeClient: vi.fn(),
  withPgTransaction: vi.fn(async (pg: unknown, run: (tx: unknown) => unknown) => run(pg)),
}))

const { __queueConsumerTestUtils__ } = await import('../supabase/functions/_backend/triggers/queue_consumer.ts')

const context = { get: (key: string) => key === 'requestId' ? 'req-budget-delay' : undefined } as any

function processedBandwidthMessage(msgId: number, status: number, errorCode: string | null = null) {
  return {
    msg_id: msgId,
    read_ct: 1,
    message: { function_name: 'cron_bandwidth_zone', function_type: 'supabase' as const },
    httpResponse: new Response(null, { status }),
    errorDetails: { errorCode, errorMessage: null, bodyPreview: null },
    cfId: 'cf-test',
    payloadSize: 10,
    durationMs: 5,
    targetUrl: 'http://localhost/functions/v1/triggers/cron_bandwidth_zone',
  }
}

describe('cron_bandwidth_zone queue throttle', () => {
  afterEach(() => {
    mocks.deletedMsgIds.length = 0
    vi.clearAllMocks()
  })

  it('caps GraphQL aliases, batch size, and HTTP concurrency', () => {
    expect(GRAPHQL_ALIASES_PER_REQUEST).toBe(10)
    expect(__queueConsumerTestUtils__.getQueueBatchSize('cron_bandwidth_zone', 10)).toBe(2)
    expect(__queueConsumerTestUtils__.getQueueHttpConcurrency('cron_bandwidth_zone')).toBe(1)
  })

  it('names the budget error for delayed queue retries', () => {
    expect(ZONE_BANDWIDTH_BUDGET_ERROR).toBe('zone_analytics_budget_depleted')
    expect(ZONE_BANDWIDTH_BUDGET_RETRY_SECONDS).toBe(300)
  })

  it('still deletes successful messages when budget delay query rejects', async () => {
    const success = processedBandwidthMessage(101, 200)
    const budgetFail = processedBandwidthMessage(102, 429, ZONE_BANDWIDTH_BUDGET_ERROR)
    await __queueConsumerTestUtils__.finalizeQueueBatchAcknowledgements(
      context,
      reyloClient as any,
      'cron_bandwidth_zone',
      [budgetFail],
      [success],
    )
    expect(mocks.deletedMsgIds).toEqual([[101]])
  })
})