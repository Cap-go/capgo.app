import { Buffer } from 'node:buffer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mockPgClient } from './support/reylo-mock-client.ts'

interface MockPgConn {
  id: number
  readOnly: boolean
  closed: boolean
  query: ReturnType<typeof mockPgClient>['query']
}

interface RecordedQuery {
  connId: number
  inTransaction: boolean
  text: string
  values?: readonly unknown[]
}

const state = vi.hoisted(() => ({
  nextConnId: 1,
  openConns: new Set<number>(),
  events: [] as string[],
  queries: [] as RecordedQuery[],
  transactions: [] as Array<{ connId: number, committed: boolean }>,
  getPgClientCalls: [] as Array<{ id: number, readOnly: boolean }>,
  closeClientCalls: [] as number[],
  openConnsDuringFetch: -1,
  deliveryRow: null as Record<string, unknown> | null,
  incrementedAttemptCount: 1 as number | null,
  failDelayedQueueSendOnce: false,
  mockSendNotifOrg: vi.fn(),
  mockCloudlog: vi.fn(),
  mockCloudlogErr: vi.fn(),
}))

function runMockQuery(connId: number, inTransaction: boolean, text: string, values?: readonly unknown[]): Promise<{ rows: Record<string, unknown>[] }> {
  state.queries.push({ connId, inTransaction, text, values })

  if (text.includes('FROM public.webhook_deliveries AS d') && text.includes('LEFT JOIN')) {
    return Promise.resolve({ rows: state.deliveryRow ? [state.deliveryRow] : [] })
  }
  if (text.includes('SET attempt_count = attempt_count + 1') && text.includes('RETURNING attempt_count')) {
    return Promise.resolve({
      rows: state.incrementedAttemptCount === null ? [] : [{ attempt_count: state.incrementedAttemptCount }],
    })
  }
  if (text.includes('UPDATE public.webhook_deliveries') && text.includes('next_retry_at = $6::timestamptz')) {
    return Promise.resolve({ rows: [] })
  }
  if (text.includes('UPDATE public.webhooks') && text.includes('SET enabled = false')) {
    return Promise.resolve({ rows: [] })
  }
  if (text.includes('pgmq.send($1::text, $2::jsonb, $3::integer)')) {
    if (state.failDelayedQueueSendOnce) {
      state.failDelayedQueueSendOnce = false
      return Promise.reject(new Error('delayed pgmq.send failed'))
    }
    return Promise.resolve({ rows: [{ msg_id: 101n }] })
  }
  if (text.includes('pgmq.send($1, $2::jsonb)')) {
    return Promise.resolve({ rows: [{ msg_id: 102n }] })
  }
  return Promise.reject(new Error(`Unexpected SQL in test: ${text}`))
}

vi.mock('../backend/functions/_backend/utils/hono.ts', () => ({
  BRES: { status: 'ok' },
  middlewareAPISecret: async (_c: unknown, next: () => Promise<void>) => next(),
}))

vi.mock('../backend/functions/_backend/utils/logging.ts', () => ({
  cloudlog: state.mockCloudlog,
  cloudlogErr: state.mockCloudlogErr,
  serializeError: (error: unknown) => ({ message: error instanceof Error ? error.message : String(error) }),
}))

vi.mock('../backend/functions/_backend/utils/notifications.ts', () => ({
  sendNotifOrg: state.mockSendNotifOrg,
}))

vi.mock('../backend/functions/_backend/utils/utils.ts', () => ({
  backgroundTask: async (_c: unknown, task: Promise<unknown>) => task,
  getEnv: (_c: unknown, key: string) => key === 'CAPGO_ALLOW_LOCAL_WEBHOOK_URLS' ? 'false' : '',
}))

vi.mock('../backend/functions/_backend/utils/pg.ts', () => ({
  getPgClient: vi.fn(async (_c: unknown, readOnly = false) => {
    const id = state.nextConnId++
    state.openConns.add(id)
    state.getPgClientCalls.push({ id, readOnly: Boolean(readOnly) })
    state.events.push(`pg:open:${id}:${readOnly ? 'ro' : 'rw'}`)
    const reyloClient = mockPgClient((text, values) => runMockQuery(id, false, text, values))
    const conn: MockPgConn = Object.assign(reyloClient, {
      id,
      readOnly: Boolean(readOnly),
      closed: false,
    })
    return conn
  }),
  closeClient: vi.fn((_c: unknown, conn: MockPgConn) => {
    conn.closed = true
    state.openConns.delete(conn.id)
    state.closeClientCalls.push(conn.id)
    state.events.push(`pg:close:${conn.id}`)
  }),
  getPgExecutor: vi.fn((conn: MockPgConn) => conn),
  withPgTransaction: vi.fn(async (conn: MockPgConn, run: (tx: ReturnType<typeof mockPgClient>) => Promise<unknown>) => {
    const txRecord = { connId: conn.id, committed: false }
    state.transactions.push(txRecord)
    state.events.push(`tx:begin:${conn.id}`)
    const tx = mockPgClient((text, values) => runMockQuery(conn.id, true, text, values))
    try {
      const result = await run(tx)
      txRecord.committed = true
      state.events.push(`tx:commit:${conn.id}`)
      return result
    }
    catch (error) {
      state.events.push(`tx:rollback:${conn.id}`)
      throw error
    }
  }),
}))

const { app } = await import('../backend/functions/_backend/triggers/webhook_delivery.ts')

const DELIVERY_ID = '11111111-1111-4111-8111-111111111111'
const WEBHOOK_ID = '22222222-2222-4222-8222-222222222222'
const ORG_ID = '33333333-3333-4333-8333-333333333333'
const WEBHOOK_URL = 'https://hooks.example.com/capgo'

const payload = {
  type: 'app_versions.INSERT',
  event: 'app_versions.INSERT',
  event_id: 'evt-do-pg-test',
  timestamp: '2026-06-01T00:00:00.000Z',
  org_id: ORG_ID,
  data: {
    table: 'app_versions',
    operation: 'INSERT',
    record_id: 'ver-1',
    old_record: null,
    new_record: { id: 'ver-1' },
    changed_fields: null,
  },
}

function defaultContextRow(overrides: Record<string, unknown> = {}) {
  return {
    status: 'pending',
    max_attempts: 5,
    delivery_delivery_version: 'standard',
    webhook_id: WEBHOOK_ID,
    webhook_org_id: ORG_ID,
    webhook_name: 'Deploy Hook',
    webhook_url: WEBHOOK_URL,
    webhook_secret: `whsec_${Buffer.alloc(32, 0x42).toString('base64')}`,
    webhook_delivery_version: 'standard',
    webhook_source: 'console',
    org_management_email: 'ops@example.com',
    ...overrides,
  }
}

function stubOutboundFetch(status: number, body = 'ok') {
  const fetchMock = vi.fn(async (input: string | URL | Request) => {
    const url = new URL(String(input))
    if (url.hostname === 'cloudflare-dns.com') {
      return new Response(JSON.stringify({ Answer: [{ data: '93.184.216.34' }] }), { status: 200 })
    }
    state.openConnsDuringFetch = state.openConns.size
    state.events.push(`http:fetch:${status}`)
    return new Response(body, { status })
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

function postDelivery() {
  return app.request(new Request('http://local/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      delivery_id: DELIVERY_ID,
      webhook_id: WEBHOOK_ID,
      url: WEBHOOK_URL,
      payload,
    }),
  }))
}

describe('webhook_delivery DO PG connection consolidation & socket hygiene', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    state.nextConnId = 1
    state.openConns.clear()
    state.events.length = 0
    state.queries.length = 0
    state.transactions.length = 0
    state.getPgClientCalls.length = 0
    state.closeClientCalls.length = 0
    state.openConnsDuringFetch = -1
    state.deliveryRow = defaultContextRow()
    state.incrementedAttemptCount = 1
    state.failDelayedQueueSendOnce = false
    state.mockSendNotifOrg.mockResolvedValue(true)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('uses exactly 2 PG connections on success, closes pre-HTTP socket before fetch, and uses atomic increment + single final UPDATE', async () => {
    stubOutboundFetch(200, 'accepted')

    const res = await postDelivery()
    expect(res.status).toBe(200)

    // Exactly 2 PG connections (Pre-HTTP + Post-HTTP), all cleanly closed
    expect(state.getPgClientCalls).toHaveLength(2)
    expect(state.closeClientCalls).toEqual([1, 2])
    expect(state.openConns.size).toBe(0)

    // DO socket hygiene: zero open PG connections during outbound HTTP fetch
    expect(state.openConnsDuringFetch).toBe(0)
    expect(state.events).toEqual([
      'pg:open:1:rw',
      'pg:close:1',
      'http:fetch:200',
      'pg:open:2:rw',
      'pg:close:2',
    ])

    // 3 SQL queries total (no redundant SELECT attempt_count!)
    expect(state.queries).toHaveLength(3)
    expect(state.queries[0]!.connId).toBe(1)
    expect(state.queries[0]!.text).toContain('FROM public.webhook_deliveries AS d')
    expect(state.queries[1]!.connId).toBe(1)
    expect(state.queries[1]!.text).toContain('SET attempt_count = attempt_count + 1')
    expect(state.queries[2]!.connId).toBe(2)
    expect(state.queries[2]!.text).toContain('UPDATE public.webhook_deliveries')
    expect(state.queries[2]!.values).toMatchObject(['success', 200, 'accepted', expect.any(String), expect.any(Number), null, DELIVERY_ID])
  })

  it('uses exactly 2 PG connections on retry: single final UPDATE + pgmq.send in one Post-HTTP transaction', async () => {
    stubOutboundFetch(500, 'upstream error')
    state.incrementedAttemptCount = 1

    const res = await postDelivery()
    expect(res.status).toBe(200)

    expect(state.getPgClientCalls).toHaveLength(2)
    expect(state.closeClientCalls).toEqual([1, 2])
    expect(state.openConnsDuringFetch).toBe(0)
    expect(state.openConns.size).toBe(0)

    // Post-HTTP ran in 1 committed transaction on connection 2
    expect(state.transactions).toEqual([{ connId: 2, committed: true }])
    const postQueries = state.queries.filter(q => q.connId === 2)
    expect(postQueries).toHaveLength(2)
    expect(postQueries[0]!.inTransaction).toBe(true)
    expect(postQueries[0]!.text).toContain('UPDATE public.webhook_deliveries')
    expect(postQueries[0]!.values?.[0]).toBe('pending')
    expect(postQueries[0]!.values?.[1]).toBe(500)
    expect(postQueries[0]!.values?.[5]).toEqual(expect.any(String)) // next_retry_at set
    expect(postQueries[1]!.inTransaction).toBe(true)
    expect(postQueries[1]!.text).toContain('pgmq.send($1::text, $2::jsonb, $3::integer)')
  })

  it('falls back to immediate pgmq.send on the same Post-HTTP PG connection when delayed send fails', async () => {
    stubOutboundFetch(502, 'bad gateway')
    state.failDelayedQueueSendOnce = true

    const res = await postDelivery()
    expect(res.status).toBe(200)

    // Still only 2 PG connections total!
    expect(state.getPgClientCalls).toHaveLength(2)
    expect(state.closeClientCalls).toEqual([1, 2])
    expect(state.transactions).toEqual([
      { connId: 2, committed: false },
      { connId: 2, committed: true },
    ])
    const postQueries = state.queries.filter(q => q.connId === 2)
    expect(postQueries.some(q => q.text.includes('pgmq.send($1, $2::jsonb)'))).toBe(true)
  })

  it('uses exactly 2 PG connections on 410 Gone: single final UPDATE + disableWebhook in one Post-HTTP transaction', async () => {
    stubOutboundFetch(410, 'gone')

    const res = await postDelivery()
    expect(res.status).toBe(200)

    expect(state.getPgClientCalls).toHaveLength(2)
    expect(state.closeClientCalls).toEqual([1, 2])
    expect(state.openConnsDuringFetch).toBe(0)
    expect(state.transactions).toEqual([{ connId: 2, committed: true }])

    const postQueries = state.queries.filter(q => q.connId === 2)
    expect(postQueries).toHaveLength(2)
    expect(postQueries[0]!.values?.[0]).toBe('failed')
    expect(postQueries[0]!.values?.[1]).toBe(410)
    expect(postQueries[0]!.values?.[5]).toBeNull()
    expect(postQueries[1]!.text).toContain('UPDATE public.webhooks')
    expect(postQueries[1]!.text).toContain('SET enabled = false')
    expect(state.mockSendNotifOrg).not.toHaveBeenCalled()
  })

  it('enforces hard cap WEBHOOK_MAX_ATTEMPTS = 5 even when row max_attempts > 5, disables webhook atomically, and notifies org', async () => {
    stubOutboundFetch(500, 'still failing')
    state.deliveryRow = defaultContextRow({ max_attempts: 10 })
    state.incrementedAttemptCount = 5

    const res = await postDelivery()
    expect(res.status).toBe(200)

    // 2 RW PG connections for delivery + 1 RO PG connection for Bento failure notification
    expect(state.getPgClientCalls).toEqual([
      { id: 1, readOnly: false },
      { id: 2, readOnly: false },
      { id: 3, readOnly: true },
    ])
    expect(state.closeClientCalls).toEqual([1, 2, 3])
    expect(state.openConnsDuringFetch).toBe(0)

    const postQueries = state.queries.filter(q => q.connId === 2)
    expect(postQueries).toHaveLength(2)
    expect(postQueries[0]!.values?.[0]).toBe('failed')
    expect(postQueries[0]!.values?.[5]).toBeNull()
    expect(postQueries[1]!.text).toContain('SET enabled = false')
    expect(postQueries.some(q => q.text.includes('pgmq.send'))).toBe(false)
    expect(state.mockSendNotifOrg).toHaveBeenCalledTimes(1)
  })

  it('skips already-succeeded deliveries with 1 PG connection, 1 query, and zero outbound HTTP', async () => {
    const fetchMock = stubOutboundFetch(200)
    state.deliveryRow = defaultContextRow({ status: 'success' })

    const res = await postDelivery()
    expect(res.status).toBe(200)

    expect(state.getPgClientCalls).toHaveLength(1)
    expect(state.closeClientCalls).toEqual([1])
    expect(state.queries).toHaveLength(1)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('skips delivery if atomic increment sees concurrent transition to success (stale Hyperdrive read guard)', async () => {
    const fetchMock = stubOutboundFetch(200)
    state.deliveryRow = defaultContextRow({ status: 'pending' })
    state.incrementedAttemptCount = null

    const res = await postDelivery()
    expect(res.status).toBe(200)

    expect(state.getPgClientCalls).toHaveLength(1)
    expect(state.closeClientCalls).toEqual([1])
    expect(state.queries).toHaveLength(2)
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
