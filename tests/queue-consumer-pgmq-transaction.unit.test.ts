import { afterEach, describe, expect, it, vi } from 'vitest'
import { mockPgClient } from './support/reylo-mock-client.ts'

// pgmq.read leases messages and pgmq.delete / pgmq.archive acknowledge them.
// As bare SELECT statements, Hyperdrive can answer them from its query cache (pgmq.read
// has the same parameters on every call), so each must run in a transaction.
const mocks = vi.hoisted(() => {
  const queries: { sql: string, inTransaction: boolean }[] = []
  let inTransaction = false
  const queryFn = vi.fn(async (sql: string) => {
    queries.push({ sql, inTransaction })
    return { rows: [] }
  })
  const client = {
    query: queryFn,
  }
  return {
    queries,
    queryFn,
    client,
    withPgTransaction: vi.fn(async (pg: unknown, run: (tx: unknown) => unknown) => {
      inTransaction = true
      try {
        return await run(pg)
      }
      finally {
        inTransaction = false
      }
    }),
  }
})

const reyloClient = mockPgClient((sql) => mocks.queryFn(sql))

vi.mock('../supabase/functions/_backend/utils/pg.ts', () => ({
  getPgClient: vi.fn(async () => reyloClient),
  closeClient: vi.fn(),
  withPgTransaction: mocks.withPgTransaction,
}))

const { __queueConsumerTestUtils__: utils } = await import('../supabase/functions/_backend/triggers/queue_consumer.ts')

const context = { get: (key: string) => key === 'requestId' ? 'req-pgmq-tx' : undefined } as any

describe('queue consumer pgmq calls', () => {
  afterEach(() => {
    mocks.queries.length = 0
    vi.clearAllMocks()
  })

  it.each([
    ['pgmq.read', () => utils.readQueue(context, reyloClient as any, 'on_channel_update', 100)],
    ['pgmq.delete', () => utils.deleteQueueMessageBatch(context, reyloClient as any, 'on_channel_update', [1, 2])],
    ['pgmq.archive', () => utils.archiveQueueMessages(context, reyloClient as any, 'on_channel_update', [1, 2])],
  ])('runs %s inside a transaction', async (fn, call) => {
    await call()

    const calls = mocks.queries.filter(query => query.sql.includes(fn))
    expect(calls).toHaveLength(1)
    expect(calls[0].inTransaction).toBe(true)
  })
})
