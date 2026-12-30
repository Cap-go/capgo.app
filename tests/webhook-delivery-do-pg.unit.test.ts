import { Buffer } from 'node:buffer'
import { HTTPException } from 'hono/http-exception'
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
  sourceDeleted: false,
  nextConnId: 1,
  openConns: new Set<number>(),
  events: [] as string[],
  queries: [] as RecordedQuery[],
  transactions: [] as Array<{ connId: number, committed: boolean }>,
  getPgClientCalls: [] as Array<{ id: number, readOnly: boolean }>,
  closeClientCalls: [] as number[],
  closeClientNowCalls: [] as number[],
  openConnsDuringFetch: -1,
  deliveryRow: null as Record<string, unknown> | null,
  incrementedAttemptCount: 1 as number | null,
  enforceStatefulAttemptClaim: false,
  currentAttemptCount: 0,
  failContextLoadError: null as Error | null,
  failIncrementError: null as Error | null,
  failFinalizeError: null as Error | null,
  failFinalizeOnceError: null as Error | null,
  failPostHttpGetPgClientOnceError: null as Error | null,
  failCommitAfterApplyingOnceError: null as Error | null,
  failDelayedQueueSendError: null as Error | null,
  failRollbackOnce: false,
  staleCachedAttemptCount: null as number | null,
  onBeforeReconcile: null as (() => void) | null,
  onBeforeRetryClaim: null as (() => void) | null,
  onBeforeRetryFinalize: null as (() => void) | null,
  claimOwner: undefined as string | undefined,
  claimAttemptCalls: 0,
  finalizeCalls: 0,
  failDelayedQueueSendOnce: false,
  failDelayedQueueSendAlways: false,
  failImmediateQueueSend: false,
  mockSendNotifOrg: vi.fn(),
  mockCloudlog: vi.fn(),
  mockCloudlogErr: vi.fn(),
}))

function assertNoNulBytes(values?: readonly unknown[]) {
  if (!values)
    return
  for (const value of values) {
    if (typeof value === 'string' && value.includes('\0'))
      throw new Error('invalid byte sequence for encoding "UTF8": 0x00')
  }
}

function matchesAttempt(tag: unknown, completedAt: unknown) {
  return typeof tag !== 'number' || tag === state.currentAttemptCount + 1
    || (completedAt == null && state.currentAttemptCount > 0 && tag <= state.currentAttemptCount)
}

function runMockQuery(connId: number, inTransaction: boolean, text: string, values?: readonly unknown[]): Promise<{ rows: Record<string, unknown>[] }> {
  state.queries.push({ connId, inTransaction, text, values })
  try {
    assertNoNulBytes(values)
  }
  catch (error) {
    return Promise.reject(error)
  }

  if (text.includes('FROM public.webhook_deliveries AS d') && text.includes('LEFT JOIN')) {
    if (state.failContextLoadError)
      return Promise.reject(state.failContextLoadError)
    if (!state.deliveryRow)
      return Promise.resolve({ rows: [] })
    const row = state.enforceStatefulAttemptClaim
      ? {
          ...state.deliveryRow,
          attempt_count: state.staleCachedAttemptCount ?? state.currentAttemptCount,
        }
      : state.deliveryRow
    return Promise.resolve({ rows: [row] })
  }
  if (text.includes('SET attempt_count = attempt_count + 1') && text.includes('RETURNING attempt_count')) {
    if (state.failIncrementError)
      return Promise.reject(state.failIncrementError)
    state.claimAttemptCalls += 1
    if (state.claimAttemptCalls === 2 && state.onBeforeRetryClaim) {
      const hook = state.onBeforeRetryClaim
      state.onBeforeRetryClaim = null
      hook()
    }
    if (state.enforceStatefulAttemptClaim) {
      const row = state.deliveryRow
      const status = typeof row?.status === 'string' ? row.status : 'failed'
      const rawMax = typeof row?.max_attempts === 'number' ? row.max_attempts : 5
      const effectiveMax = Math.min(rawMax || 5, 5)
      const nextRetryAtMs = typeof row?.next_retry_at === 'string' ? Date.parse(row.next_retry_at) : null
      const isDue = nextRetryAtMs === null || nextRetryAtMs <= Date.now()
      const allowLegacyFailedRetry = values?.[2] === true
      const eventType = typeof row?.event_type === 'string' ? row.event_type : 'app_versions.INSERT'
      const responseStatus = typeof row?.response_status === 'number' ? row.response_status : null
      const webhookEnabled = row?.webhook_enabled !== false
      const isClaimableStatus = status === 'pending' || (
        allowLegacyFailedRetry
        && status === 'failed'
        && row?.duration_ms != null
        && state.currentAttemptCount > 0
        && eventType !== 'test.ping'
        && responseStatus !== 410
        && webhookEnabled
      )
      if (isClaimableStatus && status === 'failed' && !isDue && state.currentAttemptCount < effectiveMax)
        state.deliveryRow = { ...row, status: 'pending' }
      if (!isClaimableStatus || state.currentAttemptCount >= effectiveMax || !isDue || !matchesAttempt(values?.[3], row?.completed_at))
        return Promise.resolve({ rows: [] })
      const claimLeaseSeconds = typeof values?.[0] === 'number' ? values[0] : 30
      state.claimOwner = values?.[4] as string | undefined
      state.currentAttemptCount += 1
      state.deliveryRow = {
        ...row!,
        status: 'pending',
        attempt_count: state.currentAttemptCount,
        completed_at: null,
        next_retry_at: new Date(Date.now() + claimLeaseSeconds * 1000).toISOString(),
      }
      return Promise.resolve({ rows: [{ attempt_count: state.currentAttemptCount, lease_deadline: state.deliveryRow.next_retry_at }] })
    }
    return Promise.resolve({
      rows: state.incrementedAttemptCount === null ? [] : [{ attempt_count: state.incrementedAttemptCount, lease_deadline: new Date(Date.now() + 30_000).toISOString() }],
    })
  }
  if (text.includes("SET status = 'failed', completed_at = now()")) {
    const row = state.deliveryRow
    if (row?.status !== 'pending' || row.completed_at !== null || state.currentAttemptCount !== values?.[2]
      || row.next_retry_at !== values?.[3] || Date.parse(String(row.next_retry_at)) > Date.now())
      return Promise.resolve({ rows: [] })
    state.deliveryRow = { ...row, status: 'failed', completed_at: new Date().toISOString(), next_retry_at: null, duration_ms: null, response_status: null, response_body: null }
    return Promise.resolve({ rows: [{ attempt_count: state.currentAttemptCount }] })
  }
  if (text.includes('WITH reconciled AS') && text.includes('retry_scheduled')) {
    if (state.onBeforeReconcile) {
      const hook = state.onBeforeReconcile
      state.onBeforeReconcile = null
      hook()
    }
    if (state.enforceStatefulAttemptClaim) {
      const row = state.deliveryRow
      if (!row)
        return Promise.resolve({ rows: [] })
      const status = typeof row.status === 'string' ? row.status : 'failed'
      const effectiveMax = typeof values?.[1] === 'number' ? values[1] : 5
      const maxDelay = typeof values?.[3] === 'number' ? values[3] : 7200
      const nextRetryAtMs = typeof row.next_retry_at === 'string' ? Date.parse(row.next_retry_at) : null
      const leaseExpired = nextRetryAtMs === null || nextRetryAtMs <= Date.now()
      const completedAt = row.completed_at ?? null
      if (status === 'pending' && state.currentAttemptCount >= effectiveMax && (completedAt !== null || leaseExpired)) {
        state.deliveryRow = {
          ...row,
          status: 'failed',
          completed_at: typeof completedAt === 'string' ? completedAt : new Date().toISOString(),
          next_retry_at: null,
        }
        return Promise.resolve({
          rows: [{
            reconciled: true,
            is_claimable_now: false,
            in_flight: false,
            retry_scheduled: false,
            attempt_count: state.currentAttemptCount,
            retry_delay_seconds: null,
          }],
        })
      }
      const isClaimableNow = status === 'pending'
        && matchesAttempt(values?.[2], completedAt)
        && state.currentAttemptCount < effectiveMax
        && (nextRetryAtMs === null || nextRetryAtMs <= Date.now())
      const inFlight = status === 'pending'
        && completedAt === null
        && nextRetryAtMs !== null
        && nextRetryAtMs > Date.now()
      const retryScheduled = status === 'pending'
        && state.currentAttemptCount < effectiveMax
        && completedAt !== null
        && nextRetryAtMs !== null
        && nextRetryAtMs > Date.now()
      const retryDelaySeconds = nextRetryAtMs !== null && nextRetryAtMs > Date.now()
        ? Math.min(maxDelay, Math.max(1, Math.ceil((nextRetryAtMs - Date.now()) / 1000)))
        : null
      return Promise.resolve({
        rows: [{
          reconciled: false,
          is_claimable_now: isClaimableNow,
          in_flight: inFlight,
          retry_scheduled: retryScheduled,
          attempt_count: state.currentAttemptCount,
          lease_deadline: row.next_retry_at,
          owns_claim: !!state.claimOwner && state.claimOwner === values?.[4],
          retry_delay_seconds: retryDelaySeconds,
        }],
      })
    }
    return Promise.resolve({
      rows: [{
        reconciled: false,
        is_claimable_now: false,
        in_flight: false,
        retry_scheduled: false,
        attempt_count: 0,
        retry_delay_seconds: null,
      }],
    })
  }
  if (text.includes('UPDATE public.webhook_deliveries') && text.includes('make_interval(secs => $6::int4)')) {
    state.finalizeCalls += 1
    if (state.finalizeCalls === 2 && state.onBeforeRetryFinalize) {
      const hook = state.onBeforeRetryFinalize
      state.onBeforeRetryFinalize = null
      hook()
    }
    if (state.failFinalizeOnceError) {
      const err = state.failFinalizeOnceError
      state.failFinalizeOnceError = null
      return Promise.reject(err)
    }
    if (state.failFinalizeError)
      return Promise.reject(state.failFinalizeError)
    const retryDelaySeconds = typeof values?.[5] === 'number' ? values[5] : null
    const computedNextRetryAt = retryDelaySeconds === null
      ? null
      : new Date(Date.now() + retryDelaySeconds * 1000).toISOString()
    if (state.enforceStatefulAttemptClaim) {
      const row = state.deliveryRow
      const expectedStatus = typeof values?.[0] === 'string' ? values[0] : null
      const expectedCompletedAt = typeof values?.[3] === 'string' ? values[3] : null
      const expectedAttempt = typeof values?.[7] === 'number' ? values[7] : -1
      if (!row)
        return Promise.resolve({ rows: [] })
      if (row.status !== 'pending' || state.currentAttemptCount !== expectedAttempt || row.completed_at !== null || row.next_retry_at !== values?.[8]) {
        const alreadyCommitted = row.status === expectedStatus
          && state.currentAttemptCount === expectedAttempt
          && row.completed_at === expectedCompletedAt
        return Promise.resolve({
          rows: [{
            applied: false,
            already_committed: alreadyCommitted,
            next_retry_at: typeof row.next_retry_at === 'string' ? row.next_retry_at : null,
          }],
        })
      }
      state.deliveryRow = {
        ...row,
        status: expectedStatus ?? row.status,
        response_status: values?.[1] ?? null,
        response_body: values?.[2] ?? null,
        completed_at: values?.[3] ?? null,
        next_retry_at: computedNextRetryAt,
      }
      return Promise.resolve({
        rows: [{
          applied: true,
          already_committed: false,
          next_retry_at: computedNextRetryAt,
        }],
      })
    }
    return Promise.resolve({
      rows: [{
        applied: true,
        already_committed: false,
        next_retry_at: computedNextRetryAt,
      }],
    })
  }
  if (text.includes('UPDATE public.webhooks') && text.includes('SET enabled = false')) {
    return Promise.resolve({ rows: [] })
  }
  if (text.includes('pgmq.delete(')) {
    expect(inTransaction).toBe(true)
    const rows = state.sourceDeleted ? [] : [{ delete: 42 }]
    state.sourceDeleted = true
    return Promise.resolve({ rows })
  }
  if (text.includes('pgmq.send($1::text, $2::jsonb, $3::integer)') || text.includes('"webhook_expiry":true')) {
    if (state.failDelayedQueueSendError) {
      const err = state.failDelayedQueueSendError
      state.failDelayedQueueSendError = null
      return Promise.reject(err)
    }
    if (state.failDelayedQueueSendAlways)
      return Promise.reject(new Error('delayed pgmq.send failed'))
    if (state.failDelayedQueueSendOnce) {
      state.failDelayedQueueSendOnce = false
      return Promise.reject(new Error('delayed pgmq.send failed'))
    }
    return Promise.resolve({ rows: [{ msg_id: 101n }] })
  }
  if (text.includes('pgmq.send($1, $2::jsonb)')) {
    if (state.failImmediateQueueSend)
      return Promise.reject(new Error('immediate pgmq.send failed'))
    return Promise.resolve({ rows: [{ msg_id: 102n }] })
  }
  return Promise.reject(new Error(`Unexpected SQL in test: ${text}`))
}

vi.mock('../backend/functions/_backend/utils/hono.ts', () => ({
  BRES: { status: 'ok' },
  middlewareAPISecret: async (_c: unknown, next: () => Promise<void>) => next(),
  quickError: (status: number, _errorCode: string, message: string) => {
    throw new HTTPException(status as 500, { message })
  },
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
  existInEnv: () => false,
  getEnv: (_c: unknown, key: string) => key === 'CAPGO_ALLOW_LOCAL_WEBHOOK_URLS' ? 'false' : '',
}))

vi.mock('../backend/functions/_backend/utils/pg.ts', () => ({
  getPgClient: vi.fn(async (_c: unknown, readOnly = false) => {
    if (state.failPostHttpGetPgClientOnceError && state.nextConnId >= 2) {
      const err = state.failPostHttpGetPgClientOnceError
      state.failPostHttpGetPgClientOnceError = null
      state.events.push('pg:open:error')
      throw err
    }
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
  closeClientNow: vi.fn(async (_c: unknown, conn: MockPgConn) => {
    conn.closed = true
    state.openConns.delete(conn.id)
    state.closeClientNowCalls.push(conn.id)
    state.events.push(`pg:closeNow:${conn.id}`)
  }),
  getPgExecutor: vi.fn((conn: MockPgConn) => conn),
  withPgTransaction: vi.fn(async (
    conn: MockPgConn,
    run: (tx: ReturnType<typeof mockPgClient>) => Promise<unknown>,
    options?: { appendSql?: string, onRollback?: () => void },
  ) => {
    const txRecord = { connId: conn.id, committed: false }
    state.transactions.push(txRecord)
    state.events.push(`tx:begin:${conn.id}`)
    const deletedSnapshot = state.sourceDeleted
    const deliverySnapshot = state.deliveryRow ? { ...state.deliveryRow } : null
    const tx = mockPgClient((text, values) => runMockQuery(conn.id, true, text, values))
    try {
      const result = await run(tx)
      if (state.failCommitAfterApplyingOnceError) {
        const err = state.failCommitAfterApplyingOnceError
        state.failCommitAfterApplyingOnceError = null
        // Simulate Postgres committing the transaction while the COMMIT ack is lost in flight.
        txRecord.committed = true
        state.events.push(`tx:commit-ack-lost:${conn.id}`)
        throw err
      }
      txRecord.committed = true
      state.events.push(`tx:commit:${conn.id}`)
      return result
    }
    catch (error) {
      if (!txRecord.committed) {
        state.sourceDeleted = deletedSnapshot
        state.deliveryRow = deliverySnapshot
        if (state.failRollbackOnce) {
          state.failRollbackOnce = false
          state.events.push(`tx:rollback-failed:${conn.id}`)
        }
        else {
          state.events.push(`tx:rollback:${conn.id}`)
          const isBrokenConn = error instanceof Error && /connection terminated/i.test(error.message)
          if (!isBrokenConn)
            options?.onRollback?.()
        }
      }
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
    attempt_count: 0,
    max_attempts: 5,
    completed_at: null,
    next_retry_at: null,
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

function stubOutboundFetch(status: number, body: BodyInit = 'ok') {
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

function postDelivery(overrides: { expire_attempt?: number, lease_deadline?: string, for_attempt?: number, rescheduled?: boolean } = {}, queueHeaders: Record<string, string> = {}) {
  return app.request(new Request('http://local/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...queueHeaders },
    body: JSON.stringify({
      delivery_id: DELIVERY_ID,
      webhook_id: WEBHOOK_ID,
      url: WEBHOOK_URL,
      payload,
      ...overrides,
    }),
  }))
}

describe('webhook_delivery DO PG connection consolidation & socket hygiene', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    state.sourceDeleted = false
    state.nextConnId = 1
    state.openConns.clear()
    state.events.length = 0
    state.queries.length = 0
    state.transactions.length = 0
    state.getPgClientCalls.length = 0
    state.closeClientCalls.length = 0
    state.closeClientNowCalls.length = 0
    state.openConnsDuringFetch = -1
    state.deliveryRow = defaultContextRow()
    state.incrementedAttemptCount = 1
    state.enforceStatefulAttemptClaim = false
    state.currentAttemptCount = 0
    state.failContextLoadError = null
    state.failIncrementError = null
    state.failFinalizeError = null
    state.failFinalizeOnceError = null
    state.failPostHttpGetPgClientOnceError = null
    state.failCommitAfterApplyingOnceError = null
    state.failDelayedQueueSendError = null
    state.failRollbackOnce = false
    state.staleCachedAttemptCount = null
    state.onBeforeReconcile = null
    state.onBeforeRetryClaim = null
    state.onBeforeRetryFinalize = null
    state.claimOwner = undefined
    state.claimAttemptCalls = 0
    state.finalizeCalls = 0
    state.failDelayedQueueSendOnce = false
    state.failDelayedQueueSendAlways = false
    state.failImmediateQueueSend = false
    state.mockSendNotifOrg.mockResolvedValue(true)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('uses exactly 2 PG connections on success, ends pre-HTTP socket before fetch, and uses atomic pending+cap claim + single final UPDATE', async () => {
    stubOutboundFetch(200, 'accepted')

    const res = await postDelivery()
    expect(res.status).toBe(200)

    // Exactly 2 PG connections (Pre-HTTP + Post-HTTP), all cleanly closed
    expect(state.getPgClientCalls).toHaveLength(2)
    expect(state.closeClientNowCalls).toEqual([1])
    expect(state.closeClientCalls).toEqual([2])
    expect(state.openConns.size).toBe(0)

    // DO socket hygiene: zero open PG connections during outbound HTTP fetch
    expect(state.openConnsDuringFetch).toBe(0)
    expect(state.events).toEqual([
      'pg:open:1:rw',
      'pg:closeNow:1',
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
    expect(state.queries[1]!.text).toContain('completed_at = NULL')
    expect(state.queries[1]!.text).toContain('next_retry_at = clock_timestamp() + make_interval')
    expect(state.queries[1]!.text).toContain(`status = 'pending'`)
    expect(state.queries[1]!.text).toContain('attempt_count < LEAST(COALESCE(NULLIF(max_attempts, 0), 5), 5)')
    expect(state.queries[1]!.text).toContain('AND (next_retry_at IS NULL OR next_retry_at <= now())')
    expect(state.queries[2]!.connId).toBe(2)
    expect(state.queries[2]!.text).toContain('UPDATE public.webhook_deliveries')
    expect(state.queries[2]!.text).toContain(`status = 'pending'`)
    expect(state.queries[2]!.text).toContain('attempt_count = $8')
    expect(state.queries[2]!.text).toContain('AND completed_at IS NULL')
    expect(state.queries[2]!.text).toContain('AND next_retry_at = $9::text::timestamptz')
    expect(state.queries[2]!.text).toContain('RETURNING id, next_retry_at')
    expect(state.queries[2]!.values).toMatchObject(['success', 200, 'accepted', expect.any(String), expect.any(Number), null, DELIVERY_ID, 1, expect.any(String)])
  })

  it.each([1, 5])('skips outbound HTTP without disabling the endpoint after a delayed commit on attempt %i', async (attempt) => {
    state.incrementedAttemptCount = attempt
    const fetchMock = stubOutboundFetch(200)
    const start = Date.now()
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => state.closeClientNowCalls.length ? start + 12_000 : start)
    try {
      const response = await postDelivery()
      expect(response.status).toBe(200)
      expect(fetchMock.mock.calls.filter(([input]) => String(input) === WEBHOOK_URL)).toHaveLength(0)
      expect(state.queries.some(q => q.text.includes('pgmq.send('))).toBe(attempt < 5)
      expect(state.queries.some(q => q.text.includes('SET enabled = false'))).toBe(false)
      if (attempt === 5) {
        const final = state.queries.find(q => q.text.includes('RETURNING id, next_retry_at'))
        expect(final?.values).toMatchObject(['failed', null, expect.stringContaining('lease time'), expect.any(String), null, null, DELIVERY_ID, 5, expect.any(String)])
        expect(state.mockSendNotifOrg).toHaveBeenCalledTimes(1)
      }
    }
    finally {
      clock.mockRestore()
    }
  })

  it('uses exactly 2 PG connections on retry: single final UPDATE + pgmq.send in one Post-HTTP transaction', async () => {
    stubOutboundFetch(500, 'upstream error')
    state.incrementedAttemptCount = 1

    const res = await postDelivery()
    expect(res.status).toBe(200)

    expect(state.getPgClientCalls).toHaveLength(2)
    expect(state.closeClientNowCalls).toEqual([1])
    expect(state.closeClientCalls).toEqual([2])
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
    expect(postQueries[0]!.values?.[5]).toEqual(expect.any(Number)) // retryDelaySeconds passed to Postgres now() + make_interval
    expect(Number(postQueries[0]!.values?.[5])).toBeGreaterThan(0)
    expect(postQueries[1]!.inTransaction).toBe(true)
    expect(postQueries[1]!.text).toContain('pgmq.send($1::text, $2::jsonb, $3::integer)')
    const queuedRetryMsg = JSON.parse(String(postQueries[1]!.values?.[1])) as { payload: { for_attempt?: number } }
    expect(queuedRetryMsg.payload.for_attempt).toBe(2)
  })

  it('falls back to immediate pgmq.send on the same Post-HTTP PG connection when delayed send fails', async () => {
    stubOutboundFetch(502, 'bad gateway')
    state.failDelayedQueueSendOnce = true

    const res = await postDelivery()
    expect(res.status).toBe(200)

    // Still only 2 PG connections total!
    expect(state.getPgClientCalls).toHaveLength(2)
    expect(state.closeClientNowCalls).toEqual([1])
    expect(state.closeClientCalls).toEqual([2])
    expect(state.transactions).toEqual([
      { connId: 2, committed: false },
      { connId: 2, committed: true },
    ])
    const postQueries = state.queries.filter(q => q.connId === 2)
    const immediateQuery = postQueries.find(q => q.text.includes('pgmq.send($1, $2::jsonb)'))
    expect(immediateQuery).toBeDefined()
    const fallbackRetryMsg = JSON.parse(String(immediateQuery!.values?.[1])) as { payload: { for_attempt?: number } }
    expect(fallbackRetryMsg.payload.for_attempt).toBe(2)
  })

  it('uses exactly 2 PG connections on 410 Gone: single final UPDATE + disableWebhook in one Post-HTTP transaction', async () => {
    stubOutboundFetch(410, 'gone')

    const res = await postDelivery()
    expect(res.status).toBe(200)

    expect(state.getPgClientCalls).toHaveLength(2)
    expect(state.closeClientNowCalls).toEqual([1])
    expect(state.closeClientCalls).toEqual([2])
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
    expect(state.closeClientNowCalls).toEqual([1])
    expect(state.closeClientCalls).toEqual([2, 3])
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
    expect(state.closeClientNowCalls).toEqual([1])
    expect(state.queries).toHaveLength(1)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('skips delivery if atomic claim returns 0 rows (stale Hyperdrive read / concurrent transition)', async () => {
    const fetchMock = stubOutboundFetch(200)
    state.deliveryRow = defaultContextRow({ status: 'pending' })
    state.incrementedAttemptCount = null

    const res = await postDelivery()
    expect(res.status).toBe(200)

    expect(state.getPgClientCalls).toHaveLength(1)
    expect(state.closeClientNowCalls).toEqual([1])
    expect(state.queries).toHaveLength(3)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('returns retryable 500 error and does NOT call outbound HTTP when atomic increment throws a DB error', async () => {
    const fetchMock = stubOutboundFetch(200)
    state.failIncrementError = new Error('pg connection reset during claim')

    const res = await postDelivery()
    expect(res.status).toBe(500)

    expect(fetchMock).not.toHaveBeenCalled()
    expect(state.getPgClientCalls).toHaveLength(1)
    expect(state.closeClientNowCalls).toEqual([1])
    expect(state.openConns.size).toBe(0)
  })

  it('returns retryable 500 error and does NOT call outbound HTTP when pre-HTTP context load throws a DB error', async () => {
    const fetchMock = stubOutboundFetch(200)
    state.failContextLoadError = new Error('pg timeout loading context')

    const res = await postDelivery()
    expect(res.status).toBe(500)

    expect(fetchMock).not.toHaveBeenCalled()
    expect(state.getPgClientCalls).toHaveLength(1)
    expect(state.closeClientNowCalls).toEqual([1])
    expect(state.openConns.size).toBe(0)
  })

  it('skips duplicate/replayed message after attempt 5 without sending a 6th outbound HTTP request', async () => {
    const fetchMock = stubOutboundFetch(500, 'still failing')
    state.enforceStatefulAttemptClaim = true
    state.deliveryRow = defaultContextRow({ status: 'pending', max_attempts: 5 })
    state.currentAttemptCount = 5

    const res = await postDelivery()
    expect(res.status).toBe(200)

    expect(fetchMock).not.toHaveBeenCalled()
    // 1 RW conn for Pre-HTTP reconcile + 1 RO conn for best-effort failure notification
    expect(state.getPgClientCalls).toEqual([
      { id: 1, readOnly: false },
      { id: 2, readOnly: true },
    ])
    expect(state.closeClientNowCalls).toEqual([1])
    expect(state.closeClientCalls).toEqual([2])
    expect(state.queries).toHaveLength(3)
    expect(state.deliveryRow?.status).toBe('failed')
    expect(state.queries.some(q => q.text.includes('SET enabled = false'))).toBe(false)
    expect(state.mockSendNotifOrg).toHaveBeenCalledTimes(1)
  })

  it('enforces lower configured max_attempts (3) and skips any 4th replayed message without HTTP fetch', async () => {
    const fetchMock = stubOutboundFetch(500, 'failing')
    state.enforceStatefulAttemptClaim = true
    state.deliveryRow = defaultContextRow({ status: 'pending', max_attempts: 3 })
    state.currentAttemptCount = 0

    // Attempts 1 and 2 retry (advance next_retry_at once each delayed retry becomes due)
    expect((await postDelivery()).status).toBe(200)
    expect(state.currentAttemptCount).toBe(1)
    expect(state.deliveryRow?.status).toBe('pending')

    state.deliveryRow = { ...state.deliveryRow!, next_retry_at: new Date(Date.now() - 1000).toISOString() }
    expect((await postDelivery()).status).toBe(200)
    expect(state.currentAttemptCount).toBe(2)
    expect(state.deliveryRow?.status).toBe('pending')

    // Attempt 3 hits max_attempts = 3 -> marks failed and disables webhook
    state.deliveryRow = { ...state.deliveryRow!, next_retry_at: new Date(Date.now() - 1000).toISOString() }
    expect((await postDelivery()).status).toBe(200)
    expect(state.currentAttemptCount).toBe(3)
    expect(state.deliveryRow?.status).toBe('failed')
    expect(state.queries.some(q => q.text.includes('SET enabled = false'))).toBe(true)

    const webhookFetchCallsAfter3 = fetchMock.mock.calls.filter(([input]) => new URL(String(input)).hostname !== 'cloudflare-dns.com').length
    expect(webhookFetchCallsAfter3).toBe(3)

    // 4th replayed message must skip cleanly without HTTP fetch (even if status were stale pending)
    expect((await postDelivery()).status).toBe(200)
    state.deliveryRow = { ...state.deliveryRow!, status: 'pending' }
    expect((await postDelivery()).status).toBe(200)
    expect(state.deliveryRow?.status).toBe('failed')

    const webhookFetchCallsAfterReplay = fetchMock.mock.calls.filter(([input]) => new URL(String(input)).hostname !== 'cloudflare-dns.com').length
    expect(webhookFetchCallsAfterReplay).toBe(3)
  })

  it('strips NUL bytes from 410 Gone binary response preview so finalization and auto-disable succeed', async () => {
    const binaryBodyWithNul = new Uint8Array([0x67, 0x6f, 0x6e, 0x65, 0x00, 0x21, 0x00]) // "gone\0!\0"
    stubOutboundFetch(410, binaryBodyWithNul)

    const res = await postDelivery()
    expect(res.status).toBe(200)

    const postQueries = state.queries.filter(q => q.connId === 2)
    expect(postQueries).toHaveLength(2)
    expect(postQueries[0]!.values?.[0]).toBe('failed')
    expect(postQueries[0]!.values?.[1]).toBe(410)
    expect(postQueries[0]!.values?.[2]).toBe('gone!')
    expect(postQueries[1]!.text).toContain('SET enabled = false')
    expect(state.transactions).toEqual([{ connId: 2, committed: true }])
  })

  it('strips NUL bytes from 5xx binary response preview so finalization and retry enqueue succeed', async () => {
    const binaryBodyWithNul = new Uint8Array([0x65, 0x72, 0x72, 0x00, 0x35, 0x30, 0x30]) // "err\0500"
    stubOutboundFetch(500, binaryBodyWithNul)
    state.incrementedAttemptCount = 1

    const res = await postDelivery()
    expect(res.status).toBe(200)

    const postQueries = state.queries.filter(q => q.connId === 2)
    expect(postQueries).toHaveLength(2)
    expect(postQueries[0]!.values?.[0]).toBe('pending')
    expect(postQueries[0]!.values?.[1]).toBe(500)
    expect(postQueries[0]!.values?.[2]).toBe('err500')
    expect(postQueries[1]!.text).toContain('pgmq.send($1::text, $2::jsonb, $3::integer)')
    expect(state.transactions).toEqual([{ connId: 2, committed: true }])
  })

  it('surfaces 500 failure (not 200) when post-HTTP persistence fails on 410 disable', async () => {
    stubOutboundFetch(410, 'gone')
    state.failFinalizeError = new Error('postgres write error')

    const res = await postDelivery()
    expect(res.status).toBe(500)

    const loggedMessages = state.mockCloudlog.mock.calls.map(([entry]) => entry?.message)
    expect(loggedMessages).not.toContain('Disabled webhook endpoint')
    expect(loggedMessages).not.toContain('Webhook endpoint disabled after 410 Gone response')
  })

  it('surfaces 500 failure (not 200) when post-HTTP persistence fails on 5xx retry', async () => {
    stubOutboundFetch(500, 'upstream error')
    state.failFinalizeError = new Error('postgres write error')

    const res = await postDelivery()
    expect(res.status).toBe(500)

    const loggedMessages = state.mockCloudlog.mock.calls.map(([entry]) => entry?.message)
    expect(loggedMessages).not.toContain('Scheduling webhook retry')
    expect(loggedMessages).not.toContain('Scheduled webhook retry')
    // Must not attempt fallback immediate pgmq.send when finalize itself failed
    expect(state.queries.some(q => q.text.includes('pgmq.send($1, $2::jsonb)'))).toBe(false)
  })

  it('surfaces 500 failure (not 200) when both delayed and immediate retry pgmq.send fail', async () => {
    stubOutboundFetch(502, 'bad gateway')
    state.failDelayedQueueSendAlways = true
    state.failImmediateQueueSend = true

    const res = await postDelivery()
    expect(res.status).toBe(500)

    const loggedMessages = state.mockCloudlog.mock.calls.map(([entry]) => entry?.message)
    expect(loggedMessages).not.toContain('Scheduling webhook retry')
    expect(loggedMessages).not.toContain('Scheduled webhook retry')
  })

  it('prevents an older in-flight attempt (attempt 4 returning 503) from overwriting a newer success (attempt 5) or queuing a bogus retry', async () => {
    state.enforceStatefulAttemptClaim = true
    state.deliveryRow = defaultContextRow({ status: 'pending', max_attempts: 5 })
    state.currentAttemptCount = 3

    let resolveAttempt4Fetch!: (response: Response) => void
    let attempt4Started!: () => void
    const attempt4StartedPromise = new Promise<void>((resolve) => {
      attempt4Started = resolve
    })
    let webhookCallIndex = 0

    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request) => {
      const url = new URL(String(input))
      if (url.hostname === 'cloudflare-dns.com')
        return new Response(JSON.stringify({ Answer: [{ data: '93.184.216.34' }] }), { status: 200 })
      webhookCallIndex += 1
      if (webhookCallIndex === 1) {
        attempt4Started()
        return await new Promise<Response>((resolve) => {
          resolveAttempt4Fetch = resolve
        })
      }
      return new Response('accepted', { status: 200 })
    }))

    // Start attempt 4 and hold its HTTP response open
    const attempt4Promise = postDelivery()
    await attempt4StartedPromise
    expect(state.currentAttemptCount).toBe(4)

    // Simulate attempt 4's claim lease expiring before a late HTTP response finishes,
    // allowing attempt 5 to claim, get 200 OK, and finalize to 'success'
    state.deliveryRow = { ...state.deliveryRow!, next_retry_at: new Date(Date.now() - 1000).toISOString() }
    const attempt5Res = await postDelivery()
    expect(attempt5Res.status).toBe(200)
    expect(state.currentAttemptCount).toBe(5)
    expect(state.deliveryRow?.status).toBe('success')

    // Now older slow attempt 4 completes with 503
    resolveAttempt4Fetch(new Response('service unavailable', { status: 503 }))
    const attempt4Res = await attempt4Promise
    expect(attempt4Res.status).toBe(200)

    // Row MUST stay 'success', with ZERO retries queued and ZERO webhook disables
    expect(state.deliveryRow?.status).toBe('success')
    expect(state.queries.some(q => q.text.includes('pgmq.send'))).toBe(false)
    expect(state.queries.some(q => q.text.includes('SET enabled = false'))).toBe(false)
    const loggedMessages = state.mockCloudlog.mock.calls.map(([entry]) => entry?.message)
    expect(loggedMessages).not.toContain('Scheduled webhook retry')
    expect(loggedMessages).not.toContain('Scheduling webhook retry')
    expect(loggedMessages).toContain('Webhook delivery attempt superseded before retry scheduling, skipping')
  })

  it('prevents an older in-flight attempt returning 410 Gone from disabling the webhook after a newer attempt succeeded', async () => {
    state.enforceStatefulAttemptClaim = true
    state.deliveryRow = defaultContextRow({ status: 'pending', max_attempts: 5 })
    state.currentAttemptCount = 3

    let resolveAttempt4Fetch!: (response: Response) => void
    let attempt4Started!: () => void
    const attempt4StartedPromise = new Promise<void>((resolve) => {
      attempt4Started = resolve
    })
    let webhookCallIndex = 0

    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request) => {
      const url = new URL(String(input))
      if (url.hostname === 'cloudflare-dns.com')
        return new Response(JSON.stringify({ Answer: [{ data: '93.184.216.34' }] }), { status: 200 })
      webhookCallIndex += 1
      if (webhookCallIndex === 1) {
        attempt4Started()
        return await new Promise<Response>((resolve) => {
          resolveAttempt4Fetch = resolve
        })
      }
      return new Response('accepted', { status: 200 })
    }))

    const attempt4Promise = postDelivery()
    await attempt4StartedPromise

    // Simulate attempt 4's claim lease expiring before its slow 410 response returns
    state.deliveryRow = { ...state.deliveryRow!, next_retry_at: new Date(Date.now() - 1000).toISOString() }
    const attempt5Res = await postDelivery()
    expect(attempt5Res.status).toBe(200)
    expect(state.deliveryRow?.status).toBe('success')

    resolveAttempt4Fetch(new Response('gone', { status: 410 }))
    const attempt4Res = await attempt4Promise
    expect(attempt4Res.status).toBe(200)

    expect(state.deliveryRow?.status).toBe('success')
    expect(state.queries.some(q => q.text.includes('SET enabled = false'))).toBe(false)
    const loggedMessages = state.mockCloudlog.mock.calls.map(([entry]) => entry?.message)
    expect(loggedMessages).not.toContain('Disabled webhook endpoint')
    expect(loggedMessages).toContain('Webhook delivery attempt superseded before 410 disable, skipping')
  })

  it('retries post-HTTP DB persistence once on a transient PG error without re-sending outbound HTTP', async () => {
    const fetchMock = stubOutboundFetch(410, 'gone')
    state.enforceStatefulAttemptClaim = true
    state.deliveryRow = defaultContextRow({ status: 'pending', max_attempts: 5 })
    state.currentAttemptCount = 4
    state.failFinalizeOnceError = new Error('Connection terminated unexpectedly')

    const res = await postDelivery()
    expect(res.status).toBe(200)

    // Outbound webhook HTTP sent ONLY ONCE; DB retried on a fresh connection after ending the broken one
    const webhookFetchCalls = fetchMock.mock.calls.filter(([input]) => new URL(String(input)).hostname !== 'cloudflare-dns.com')
    expect(webhookFetchCalls).toHaveLength(1)
    expect(state.deliveryRow?.status).toBe('failed')
    expect(state.queries.some(q => q.text.includes('SET enabled = false'))).toBe(true)
    // Pre-HTTP (conn 1) + failed Post-HTTP (conn 2, closed via closeClientNow) + retry Post-HTTP (conn 3)
    expect(state.getPgClientCalls).toHaveLength(3)
    expect(state.closeClientNowCalls).toEqual([1, 2])
    expect(state.closeClientCalls).toEqual([3])
    expect(state.openConns.size).toBe(0)
  })

  it('reconciles a stranded exhausted pending delivery to failed on queue replay after a failed final write with ZERO extra outbound HTTP calls', async () => {
    const fetchMock = stubOutboundFetch(410, 'gone')
    state.enforceStatefulAttemptClaim = true
    state.deliveryRow = defaultContextRow({ status: 'pending', max_attempts: 5 })
    state.currentAttemptCount = 4
    // Persistent DB failure so even the inline DB retry fails and the handler returns 500
    state.failFinalizeError = new Error('Connection terminated unexpectedly')

    const attempt5Res = await postDelivery()
    expect(attempt5Res.status).toBe(500)
    expect(state.currentAttemptCount).toBe(5)
    expect(state.deliveryRow?.status).toBe('pending')

    const webhookCallsAfterAttempt5 = fetchMock.mock.calls.filter(([input]) => new URL(String(input)).hostname !== 'cloudflare-dns.com')
    expect(webhookCallsAfterAttempt5).toHaveLength(1)

    // DB recovers and pgmq replays the message after the claim lease has expired
    // (even if Hyperdrive cached stale attempt_count = 4!)
    state.failFinalizeError = null
    state.staleCachedAttemptCount = 4
    state.deliveryRow = {
      ...state.deliveryRow!,
      next_retry_at: new Date(Date.now() - 1000).toISOString(),
    }

    const replayRes = await postDelivery()
    expect(replayRes.status).toBe(200)

    // Reconciled cleanly to 'failed' with completed_at set, ZERO extra outbound HTTP calls
    expect(state.deliveryRow?.status).toBe('failed')
    expect(state.deliveryRow?.completed_at).toEqual(expect.any(String))
    expect(state.deliveryRow?.next_retry_at).toBeNull()
    const webhookCallsAfterReplay = fetchMock.mock.calls.filter(([input]) => new URL(String(input)).hostname !== 'cloudflare-dns.com')
    expect(webhookCallsAfterReplay).toHaveLength(1)
    expect(state.openConns.size).toBe(0)
    const loggedMessages = state.mockCloudlog.mock.calls.map(([entry]) => entry?.message)
    expect(loggedMessages).toContain('Reconciled stranded exhausted webhook delivery to failed, skipping outbound HTTP')
  })

  it('does NOT fail a live final attempt (attempt 5) on an early duplicate replay, returns 500 to defer recovery, and lets attempt 5 succeed', async () => {
    state.enforceStatefulAttemptClaim = true
    state.deliveryRow = defaultContextRow({ status: 'pending', max_attempts: 5 })
    state.currentAttemptCount = 4

    let resolveAttempt5Fetch!: (response: Response) => void
    let attempt5Started!: () => void
    const attempt5StartedPromise = new Promise<void>((resolve) => {
      attempt5Started = resolve
    })

    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = new URL(String(input))
      if (url.hostname === 'cloudflare-dns.com')
        return new Response(JSON.stringify({ Answer: [{ data: '93.184.216.34' }] }), { status: 200 })
      attempt5Started()
      return await new Promise<Response>((resolve) => {
        resolveAttempt5Fetch = resolve
      })
    })
    vi.stubGlobal('fetch', fetchMock)

    // Start attempt 5 and hold its outbound HTTP response open
    const attempt5Promise = postDelivery()
    await attempt5StartedPromise
    expect(state.currentAttemptCount).toBe(5)
    expect(state.deliveryRow?.status).toBe('pending')
    expect(state.deliveryRow?.completed_at).toBeNull()
    expect(Date.parse(String(state.deliveryRow?.next_retry_at))).toBeGreaterThan(Date.now())

    // Duplicate replay arrives while attempt 5's claim lease is still live
    const earlyReplayRes = await postDelivery()
    expect(earlyReplayRes.status).toBe(500)
    // Live attempt 5 row MUST remain pending (NOT failed) and no second outbound HTTP call is made
    expect(state.deliveryRow?.status).toBe('pending')
    expect(state.deliveryRow?.completed_at).toBeNull()
    const webhookCallsDuringReplay = fetchMock.mock.calls.filter(([input]) => new URL(String(input)).hostname !== 'cloudflare-dns.com')
    expect(webhookCallsDuringReplay).toHaveLength(1)

    // Attempt 5 completes with HTTP 200 OK -> finalizes as 'success'
    resolveAttempt5Fetch(new Response('accepted', { status: 200 }))
    const attempt5Res = await attempt5Promise
    expect(attempt5Res.status).toBe(200)
    expect(state.deliveryRow?.status).toBe('success')
    expect(state.deliveryRow?.completed_at).toEqual(expect.any(String))
    expect(state.deliveryRow?.next_retry_at).toBeNull()
    expect(state.openConns.size).toBe(0)

    // A later replay after pgmq visibility timeout sees status = 'success' and exits 200 cleanly
    const laterReplayRes = await postDelivery()
    expect(laterReplayRes.status).toBe(200)
    const webhookCallsAtEnd = fetchMock.mock.calls.filter(([input]) => new URL(String(input)).hostname !== 'cloudflare-dns.com')
    expect(webhookCallsAtEnd).toHaveLength(1)
  })

  it('does NOT enqueue a duplicate retry when a COMMIT ack is lost after delayed pgmq.send (completed_at IS NULL makes each claim at-most-once)', async () => {
    stubOutboundFetch(500, 'upstream error')
    state.enforceStatefulAttemptClaim = true
    state.deliveryRow = defaultContextRow({ status: 'pending', max_attempts: 5 })
    state.currentAttemptCount = 0
    state.failCommitAfterApplyingOnceError = new Error('Connection terminated unexpectedly')

    const res = await postDelivery()
    expect(res.status).toBe(200)

    // Pre-HTTP (conn 1) + lost-COMMIT Post-HTTP (conn 2, closed via closeClientNow) + retry Post-HTTP (conn 3)
    expect(state.getPgClientCalls).toHaveLength(3)
    expect(state.closeClientNowCalls).toEqual([1, 2])
    expect(state.closeClientCalls).toEqual([3])
    expect(state.openConns.size).toBe(0)

    // Exactly ONE pgmq.send total (the committed delayed send); ZERO fallback immediate send and ZERO duplicate retry
    const delayedSendQueries = state.queries.filter(q => q.text.includes('pgmq.send($1::text, $2::jsonb, $3::integer)'))
    const immediateSendQueries = state.queries.filter(q => q.text.includes('pgmq.send($1, $2::jsonb)'))
    expect(delayedSendQueries).toHaveLength(1)
    expect(immediateSendQueries).toHaveLength(0)

    // Delivery row remains pending with completed_at set from the committed attempt,
    // and the DB-only retry recognizes its own recovered commit instead of logging stale/superseded
    expect(state.deliveryRow?.status).toBe('pending')
    expect(state.deliveryRow?.completed_at).toEqual(expect.any(String))
    const loggedMessages = state.mockCloudlog.mock.calls.map(([entry]) => entry?.message)
    expect(loggedMessages).toContain('Scheduling webhook retry')
    expect(loggedMessages).not.toContain('Webhook delivery attempt superseded before retry scheduling, skipping')
  })

  it('falls back to immediate pgmq.send once after a confirmed rollback when delayed pgmq.send fails with a SQL error', async () => {
    stubOutboundFetch(502, 'bad gateway')
    state.enforceStatefulAttemptClaim = true
    state.deliveryRow = defaultContextRow({ status: 'pending', max_attempts: 5 })
    state.currentAttemptCount = 0
    state.failDelayedQueueSendOnce = true

    const res = await postDelivery()
    expect(res.status).toBe(200)

    // Confirmed rollback restored completed_at = NULL so fallback immediate tx succeeded on the same PG connection
    expect(state.getPgClientCalls).toHaveLength(2)
    expect(state.transactions).toEqual([
      { connId: 2, committed: false },
      { connId: 2, committed: true },
    ])
    const delayedSendQueries = state.queries.filter(q => q.text.includes('pgmq.send($1::text, $2::jsonb, $3::integer)'))
    const immediateSendQueries = state.queries.filter(q => q.text.includes('pgmq.send($1, $2::jsonb)'))
    expect(delayedSendQueries).toHaveLength(1)
    expect(immediateSendQueries).toHaveLength(1)
    expect(state.deliveryRow?.status).toBe('pending')
    expect(state.deliveryRow?.completed_at).toEqual(expect.any(String))
    // Fallback passed retryDelaySeconds = 0 so next_retry_at = now() is immediately claimable!
    const fallbackFinalize = state.queries.filter(q => q.text.includes('make_interval(secs => $6::int4)'))
    expect(fallbackFinalize).toHaveLength(2)
    expect(Number(fallbackFinalize[0]!.values?.[5])).toBeGreaterThan(0)
    expect(fallbackFinalize[1]!.values?.[5]).toBe(0)
    expect(Date.parse(String(state.deliveryRow?.next_retry_at))).toBeLessThanOrEqual(Date.now())

    // The immediately queued retry can claim attempt 2 right away without waiting for backoff
    stubOutboundFetch(200, 'recovered')
    const immediateRetryRes = await postDelivery()
    expect(immediateRetryRes.status).toBe(200)
    expect(state.currentAttemptCount).toBe(2)
    expect(state.deliveryRow?.status).toBe('success')
  })

  it('blocks duplicate replay from consuming a live non-final claim (attempt 4), lets attempt 4 succeed without disabling the webhook, and allows recovery after lease expiry', async () => {
    state.enforceStatefulAttemptClaim = true
    state.deliveryRow = defaultContextRow({ status: 'pending', max_attempts: 5 })
    state.currentAttemptCount = 3

    let resolveAttempt4Fetch!: (response: Response) => void
    let attempt4Started!: () => void
    const attempt4StartedPromise = new Promise<void>((resolve) => {
      attempt4Started = resolve
    })

    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = new URL(String(input))
      if (url.hostname === 'cloudflare-dns.com')
        return new Response(JSON.stringify({ Answer: [{ data: '93.184.216.34' }] }), { status: 200 })
      attempt4Started()
      return await new Promise<Response>((resolve) => {
        resolveAttempt4Fetch = resolve
      })
    })
    vi.stubGlobal('fetch', fetchMock)

    // Attempt 4 claims and holds its outbound HTTP request open with a live lease
    const attempt4Promise = postDelivery()
    await attempt4StartedPromise
    expect(state.currentAttemptCount).toBe(4)
    expect(state.deliveryRow?.completed_at).toBeNull()
    expect(Date.parse(String(state.deliveryRow?.next_retry_at))).toBeGreaterThan(Date.now())

    // Duplicate arrives while attempt 4 has a live lease -> MUST NOT claim attempt 5 or call outbound HTTP
    const duplicateRes = await postDelivery()
    expect(duplicateRes.status).toBe(500)
    expect(state.currentAttemptCount).toBe(4)
    expect(state.deliveryRow?.status).toBe('pending')
    expect(state.deliveryRow?.completed_at).toBeNull()
    const webhookCallsDuringLiveLease = fetchMock.mock.calls.filter(([input]) => new URL(String(input)).hostname !== 'cloudflare-dns.com')
    expect(webhookCallsDuringLiveLease).toHaveLength(1)

    // Attempt 4 returns HTTP 200 OK -> marks delivery 'success' and NEVER disables the webhook
    resolveAttempt4Fetch(new Response('ok', { status: 200 }))
    const attempt4Res = await attempt4Promise
    expect(attempt4Res.status).toBe(200)
    expect(state.deliveryRow?.status).toBe('success')
    expect(state.deliveryRow?.next_retry_at).toBeNull()
    expect(state.queries.some(q => q.text.includes('SET enabled = false'))).toBe(false)

    // Deferred duplicate replay after pgmq visibility timeout sees status = 'success' and exits 200 cleanly
    const deferredReplayRes = await postDelivery()
    expect(deferredReplayRes.status).toBe(200)
    const webhookCallsAfterSuccess = fetchMock.mock.calls.filter(([input]) => new URL(String(input)).hostname !== 'cloudflare-dns.com')
    expect(webhookCallsAfterSuccess).toHaveLength(1)

    // Now test the abandoned-claim recovery path: attempt 4 crashes while holding lease -> after lease expires, replay claims attempt 5
    state.deliveryRow = defaultContextRow({ status: 'pending', max_attempts: 5 })
    state.currentAttemptCount = 3
    state.failFinalizeError = new Error('worker crashed before finalize')
    const crashFetchMock = stubOutboundFetch(503, 'transient')

    const crashedAttempt4Res = await postDelivery()
    expect(crashedAttempt4Res.status).toBe(500)
    expect(state.currentAttemptCount).toBe(4)
    expect(state.deliveryRow?.status).toBe('pending')
    expect(state.deliveryRow?.completed_at).toBeNull()

    // While crashed attempt 4's lease is still live, replay still defers with 500 without extra HTTP
    state.failFinalizeError = null
    const earlyRecoveryRes = await postDelivery()
    expect(earlyRecoveryRes.status).toBe(500)
    expect(state.currentAttemptCount).toBe(4)
    const callsBeforeExpiry = crashFetchMock.mock.calls.filter(([input]) => new URL(String(input)).hostname !== 'cloudflare-dns.com')
    expect(callsBeforeExpiry).toHaveLength(1)

    // Once the 30s lease expires, replay claims attempt 5 cleanly and succeeds
    state.deliveryRow = { ...state.deliveryRow!, next_retry_at: new Date(Date.now() - 1000).toISOString() }
    const recoveryFetchMock = stubOutboundFetch(200, 'recovered')
    const recoveredRes = await postDelivery()
    expect(recoveredRes.status).toBe(200)
    expect(state.currentAttemptCount).toBe(5)
    expect(state.deliveryRow?.status).toBe('success')
    const recoveryCalls = recoveryFetchMock.mock.calls.filter(([input]) => new URL(String(input)).hostname !== 'cloudflare-dns.com')
    expect(recoveryCalls).toHaveLength(1)
  })

  it('respects scheduled 429 backoff on early untagged attempt-1 duplicate without claiming attempt 2, reschedules at most once, and claims attempt 2 when due', async () => {
    state.enforceStatefulAttemptClaim = true
    state.deliveryRow = defaultContextRow({ status: 'pending', max_attempts: 5 })
    state.currentAttemptCount = 0

    const fetch429Mock = vi.fn(async (input: string | URL | Request) => {
      const url = new URL(String(input))
      if (url.hostname === 'cloudflare-dns.com')
        return new Response(JSON.stringify({ Answer: [{ data: '93.184.216.34' }] }), { status: 200 })
      return new Response('rate limited', {
        status: 429,
        headers: { 'Retry-After': '180' },
      })
    })
    vi.stubGlobal('fetch', fetch429Mock)

    // Attempt 1 gets 429 -> finalizes with completed_at set and future next_retry_at (>= 180s)
    const attempt1Res = await postDelivery()
    expect(attempt1Res.status).toBe(200)
    expect(state.currentAttemptCount).toBe(1)
    expect(state.deliveryRow?.status).toBe('pending')
    expect(state.deliveryRow?.completed_at).toEqual(expect.any(String))
    expect(Date.parse(String(state.deliveryRow?.next_retry_at))).toBeGreaterThan(Date.now() + 180_000 - 5_000)

    // Early replay of the untagged attempt-1 message arrives while backoff is still active ->
    // returns 200, ZERO outbound HTTP, attempt_count stays 1, and reschedules ONCE for attempt 2.
    const earlyReplayRes = await postDelivery()
    expect(earlyReplayRes.status).toBe(200)
    expect(state.currentAttemptCount).toBe(1)
    const webhookCallsAfterEarlyReplay = fetch429Mock.mock.calls.filter(([input]) => new URL(String(input)).hostname !== 'cloudflare-dns.com')
    expect(webhookCallsAfterEarlyReplay).toHaveLength(1)
    const delayedSendQueries = state.queries.filter(q => q.text.includes('pgmq.send($1::text, $2::jsonb, $3::integer)'))
    expect(delayedSendQueries).toHaveLength(2)
    const rescheduledMsg = JSON.parse(String(delayedSendQueries[1]!.values?.[1])) as {
      payload: { for_attempt?: number, rescheduled?: boolean }
    }
    expect(rescheduledMsg.payload.for_attempt).toBe(2)
    expect(rescheduledMsg.payload.rescheduled).toBe(true)
    expect(Number(delayedSendQueries[1]!.values?.[2])).toBeGreaterThanOrEqual(175)

    // Once next_retry_at becomes due, the scheduled delayed pgmq message claims attempt 2 and succeeds
    state.deliveryRow = { ...state.deliveryRow!, next_retry_at: new Date(Date.now() - 1000).toISOString() }
    const fetch200Mock = stubOutboundFetch(200, 'ok')
    const dueRetryRes = await postDelivery({ for_attempt: 2 })
    expect(dueRetryRes.status).toBe(200)
    expect(state.currentAttemptCount).toBe(2)
    expect(state.deliveryRow?.status).toBe('success')
    const webhookCallsOnDueRetry = fetch200Mock.mock.calls.filter(([input]) => new URL(String(input)).hostname !== 'cloudflare-dns.com')
    expect(webhookCallsOnDueRetry).toHaveLength(1)
  })

  it('atomically replaces a queue message once even when the reschedule commit acknowledgement is lost', async () => {
    state.enforceStatefulAttemptClaim = true
    state.currentAttemptCount = 1
    state.deliveryRow = defaultContextRow({
      status: 'pending',
      attempt_count: 1,
      completed_at: new Date().toISOString(),
      next_retry_at: new Date(Date.now() + 180_000).toISOString(),
    })
    const headers = { 'x-capgo-queue-name': 'webhook_delivery', 'x-capgo-queue-msg-id': '42' }
    state.failCommitAfterApplyingOnceError = new Error('Connection terminated')
    expect((await postDelivery({}, headers)).status).toBe(500)
    expect((await postDelivery({}, headers)).status).toBe(200)
    expect(state.queries.filter(q => q.text.includes('pgmq.delete('))).toHaveLength(2)
    expect(state.queries.filter(q => q.text.includes('pgmq.send('))).toHaveLength(1)
    expect(state.currentAttemptCount).toBe(1)
  })

  it.each(['pending', 'failed'])('preserves a legacy %s fallback during backoff and succeeds when due', async (status) => {
    const fetchMock = stubOutboundFetch(200, 'ok')
    state.enforceStatefulAttemptClaim = true
    state.currentAttemptCount = 1
    state.deliveryRow = defaultContextRow({
      status,
      duration_ms: 45,
      attempt_count: 1,
      max_attempts: 5,
      completed_at: new Date(Date.now() - 5_000).toISOString(),
      next_retry_at: new Date(Date.now() + 180_000).toISOString(),
    })

    // Untagged immediate fallback message from previous worker arrives before next_retry_at
    const rolloutRes = await postDelivery()
    expect(rolloutRes.status).toBe(200)
    expect(state.currentAttemptCount).toBe(1)
    expect(state.deliveryRow?.status).toBe('pending')
    expect(fetchMock).not.toHaveBeenCalled()

    // Re-enqueued ONE delayed message with for_attempt: 2, rescheduled: true, and remaining delay (~180s)
    const delayedSendQueries = state.queries.filter(q => q.text.includes('pgmq.send($1::text, $2::jsonb, $3::integer)'))
    expect(delayedSendQueries).toHaveLength(1)
    const queuedMsg = JSON.parse(String(delayedSendQueries[0]!.values?.[1])) as {
      payload: { delivery_id: string, for_attempt?: number, rescheduled?: boolean }
    }
    expect(queuedMsg.payload.delivery_id).toBe(DELIVERY_ID)
    expect(queuedMsg.payload.for_attempt).toBe(2)
    expect(queuedMsg.payload.rescheduled).toBe(true)
    const queuedDelay = Number(delayedSendQueries[0]!.values?.[2])
    expect(queuedDelay).toBeGreaterThanOrEqual(175)
    expect(queuedDelay).toBeLessThanOrEqual(180)
    expect(state.openConns.size).toBe(0)

    // When the rescheduled message arrives after next_retry_at, it claims attempt 2 and succeeds
    state.deliveryRow = { ...state.deliveryRow!, next_retry_at: new Date(Date.now() - 1000).toISOString() }
    const dueRes = await postDelivery({ for_attempt: 2, rescheduled: true })
    expect(dueRes.status).toBe(200)
    expect(state.currentAttemptCount).toBe(2)
    expect(state.deliveryRow?.status).toBe('success')
    const webhookCalls = fetchMock.mock.calls.filter(([input]) => new URL(String(input)).hostname !== 'cloudflare-dns.com')
    expect(webhookCalls).toHaveLength(1)
    expect(state.openConns.size).toBe(0)
  })

  it('returns HTTP 500 (never silently drops) if rescheduling a legacy immediate fallback fails', async () => {
    const fetchMock = stubOutboundFetch(200, 'ok')
    state.enforceStatefulAttemptClaim = true
    state.currentAttemptCount = 1
    state.deliveryRow = defaultContextRow({
      status: 'pending',
      attempt_count: 1,
      max_attempts: 5,
      completed_at: new Date(Date.now() - 5_000).toISOString(),
      next_retry_at: new Date(Date.now() + 180_000).toISOString(),
    })
    state.failDelayedQueueSendAlways = true

    const res = await postDelivery()
    expect(res.status).toBe(500)
    expect(fetchMock).not.toHaveBeenCalled()
    expect(state.queries.some(q => q.text.includes('pgmq.send($1, $2::jsonb)'))).toBe(false)
    expect(state.openConns.size).toBe(0)
  })

  it('drops stale tagged duplicates (for_attempt <= attempt_count) immediately with HTTP 200 and zero re-enqueues', async () => {
    const fetchMock = stubOutboundFetch(200, 'ok')
    state.enforceStatefulAttemptClaim = true
    state.currentAttemptCount = 2
    state.deliveryRow = defaultContextRow({
      status: 'pending',
      attempt_count: 2,
      max_attempts: 5,
      completed_at: new Date(Date.now() - 5_000).toISOString(),
      next_retry_at: new Date(Date.now() + 300_000).toISOString(),
    })

    const res = await postDelivery({ for_attempt: 2 })
    expect(res.status).toBe(200)
    expect(fetchMock).not.toHaveBeenCalled()
    expect(state.queries.some(q => q.text.includes('pgmq.send'))).toBe(false)
    expect(state.getPgClientCalls).toHaveLength(1)
    expect(state.openConns.size).toBe(0)
    const loggedMessages = state.mockCloudlog.mock.calls.map(([entry]) => entry?.message)
    expect(loggedMessages).toContain('Webhook delivery retry is already scheduled for later, skipping stale duplicate')
  })

  it.each([0, 4, 5])('defaults a legacy zero max to five after %i attempts', async (prior) => {
    const fetchMock = stubOutboundFetch(200, 'ok')
    state.enforceStatefulAttemptClaim = true
    state.currentAttemptCount = prior
    state.deliveryRow = defaultContextRow({
      status: 'pending',
      attempt_count: prior,
      max_attempts: 0,
      next_retry_at: null,
    })
    expect((await postDelivery()).status).toBe(200)
    expect(state.currentAttemptCount).toBe(Math.min(prior + 1, 5))
    expect(state.deliveryRow.status).toBe(prior < 5 ? 'success' : 'failed')
    const calls = fetchMock.mock.calls.filter(([input]) => new URL(String(input)).hostname !== 'cloudflare-dns.com')
    expect(calls).toHaveLength(prior < 5 ? 1 : 0)
  })

  it('ignores a stale tag after backoff expires and leaves the due attempt for its own message', async () => {
    const fetchMock = stubOutboundFetch(200, 'ok')
    state.enforceStatefulAttemptClaim = true
    state.currentAttemptCount = 2
    state.deliveryRow = defaultContextRow({
      status: 'pending',
      attempt_count: 2,
      completed_at: new Date(Date.now() - 5000).toISOString(),
      next_retry_at: new Date(Date.now() - 1000).toISOString(),
    })
    expect((await postDelivery({ for_attempt: 2 })).status).toBe(200)
    expect(state.currentAttemptCount).toBe(2)
    expect(state.claimAttemptCalls).toBe(1)
    expect(fetchMock).not.toHaveBeenCalled()
    expect(state.queries.some(q => q.text.includes('pgmq.send'))).toBe(false)
    expect((await postDelivery({ for_attempt: 3 })).status).toBe(200)
    expect(state.currentAttemptCount).toBe(3)
    expect(state.deliveryRow.status).toBe('success')
  })

  it('allows the original tagged message to recover an expired unfinished claim', async () => {
    stubOutboundFetch(200, 'ok')
    state.enforceStatefulAttemptClaim = true
    state.currentAttemptCount = 2
    state.deliveryRow = defaultContextRow({
      status: 'pending',
      attempt_count: 2,
      completed_at: null,
      next_retry_at: new Date(Date.now() - 1000).toISOString(),
    })
    expect((await postDelivery({ for_attempt: 2 })).status).toBe(200)
    expect(state.currentAttemptCount).toBe(3)
    expect(state.deliveryRow.status).toBe('success')
  })

  it('never re-enqueues an already-rescheduled message arriving early (prevents amplification loop)', async () => {
    const fetchMock = stubOutboundFetch(200, 'ok')
    state.enforceStatefulAttemptClaim = true
    state.currentAttemptCount = 1
    state.deliveryRow = defaultContextRow({
      status: 'pending',
      attempt_count: 1,
      max_attempts: 5,
      completed_at: new Date(Date.now() - 5_000).toISOString(),
      next_retry_at: new Date(Date.now() + 180_000).toISOString(),
    })

    // Already rescheduled for attempt 2, arriving before due time -> defer via 500 with ZERO pgmq.send
    const earlyRescheduledRes = await postDelivery({ for_attempt: 2, rescheduled: true })
    expect(earlyRescheduledRes.status).toBe(500)
    expect(fetchMock).not.toHaveBeenCalled()
    expect(state.queries.some(q => q.text.includes('pgmq.send'))).toBe(false)
    expect(state.openConns.size).toBe(0)

    // Already rescheduled without for_attempt -> drop cleanly with 200 and ZERO pgmq.send
    const untaggedRescheduledRes = await postDelivery({ rescheduled: true })
    expect(untaggedRescheduledRes.status).toBe(200)
    expect(state.queries.some(q => q.text.includes('pgmq.send'))).toBe(false)
    expect(state.openConns.size).toBe(0)

    // Once attempt 2 has run and scheduled attempt 3, stale rescheduled for_attempt: 2 drops with 200 and ZERO pgmq.send
    state.currentAttemptCount = 2
    const staleRescheduledRes = await postDelivery({ for_attempt: 2, rescheduled: true })
    expect(staleRescheduledRes.status).toBe(200)
    expect(state.queries.some(q => q.text.includes('pgmq.send'))).toBe(false)
    expect(state.openConns.size).toBe(0)
  })

  it('does NOT fall back to immediate pgmq.send on a broken-connection error during delayed send, and retries cleanly on a fresh PG connection', async () => {
    stubOutboundFetch(502, 'bad gateway')
    state.enforceStatefulAttemptClaim = true
    state.deliveryRow = defaultContextRow({ status: 'pending', max_attempts: 5 })
    state.currentAttemptCount = 0
    state.failDelayedQueueSendError = new Error('Connection terminated unexpectedly')

    const res = await postDelivery()
    expect(res.status).toBe(200)

    // Broken connection skipped immediate fallback, closed conn 2, and retried delayed send on fresh conn 3
    expect(state.getPgClientCalls).toHaveLength(3)
    expect(state.closeClientNowCalls).toEqual([1, 2])
    expect(state.closeClientCalls).toEqual([3])
    const delayedSendQueries = state.queries.filter(q => q.text.includes('pgmq.send($1::text, $2::jsonb, $3::integer)'))
    const immediateSendQueries = state.queries.filter(q => q.text.includes('pgmq.send($1, $2::jsonb)'))
    expect(delayedSendQueries).toHaveLength(2)
    expect(immediateSendQueries).toHaveLength(0)
    expect(state.deliveryRow?.status).toBe('pending')
    expect(state.deliveryRow?.completed_at).toEqual(expect.any(String))
  })

  it('retries once on a transient getPgClient acquisition failure after a 5th-attempt 410 and disables the webhook cleanly', async () => {
    const fetchMock = stubOutboundFetch(410, 'gone')
    state.enforceStatefulAttemptClaim = true
    state.deliveryRow = defaultContextRow({ status: 'pending', max_attempts: 5 })
    state.currentAttemptCount = 4
    state.failPostHttpGetPgClientOnceError = new Error('timeout exceeded when trying to connect')

    const res = await postDelivery()
    expect(res.status).toBe(200)

    // Outbound HTTP sent ONLY ONCE; failed Post-HTTP getPgClient was retried once on a fresh connection
    const webhookFetchCalls = fetchMock.mock.calls.filter(([input]) => new URL(String(input)).hostname !== 'cloudflare-dns.com')
    expect(webhookFetchCalls).toHaveLength(1)
    expect(state.deliveryRow?.status).toBe('failed')
    expect(state.deliveryRow?.completed_at).toEqual(expect.any(String))
    expect(state.queries.some(q => q.text.includes('SET enabled = false'))).toBe(true)
    // Pre-HTTP (conn 1) + failed Post-HTTP open (no conn created) + retry Post-HTTP (conn 2)
    expect(state.getPgClientCalls).toHaveLength(2)
    expect(state.closeClientNowCalls).toEqual([1])
    expect(state.closeClientCalls).toEqual([2])
    expect(state.events).toContain('pg:open:error')
    expect(state.openConns.size).toBe(0)
  })

  it('retries the guarded claim once on the same PG connection when a pending retry becomes due between claim and reconciliation', async () => {
    const fetchMock = stubOutboundFetch(200, 'ok')
    state.enforceStatefulAttemptClaim = true
    state.currentAttemptCount = 1
    state.deliveryRow = defaultContextRow({
      status: 'pending',
      attempt_count: 1,
      max_attempts: 5,
      completed_at: new Date(Date.now() - 5_000).toISOString(),
      // Claim runs just before next_retry_at (e.g. 89ms left on a legacy fallback)
      next_retry_at: new Date(Date.now() + 500).toISOString(),
    })
    // Before reconciliation runs, next_retry_at has elapsed so is_claimable_now is true
    state.onBeforeReconcile = () => {
      state.deliveryRow = {
        ...state.deliveryRow!,
        next_retry_at: new Date(Date.now() - 100).toISOString(),
      }
    }

    const res = await postDelivery()
    expect(res.status).toBe(200)
    expect(state.currentAttemptCount).toBe(2)
    expect(state.deliveryRow?.status).toBe('success')
    expect(state.deliveryRow?.next_retry_at).toBeNull()

    // Both claim attempts + reconcile ran on the single Pre-HTTP PG connection (conn 1)
    const preHttpClaims = state.queries.filter(q => q.connId === 1 && q.text.includes('SET attempt_count = attempt_count + 1'))
    expect(preHttpClaims).toHaveLength(2)
    const webhookCalls = fetchMock.mock.calls.filter(([input]) => new URL(String(input)).hostname !== 'cloudflare-dns.com')
    expect(webhookCalls).toHaveLength(1)
    expect(state.getPgClientCalls).toHaveLength(2)
    expect(state.closeClientNowCalls).toEqual([1])
    expect(state.closeClientCalls).toEqual([2])
    expect(state.openConnsDuringFetch).toBe(0)
    expect(state.openConns.size).toBe(0)
  })

  it.each([4, 5])('protects a competing just-due claim on queue read %i', async (read) => {
    const fetchMock = stubOutboundFetch(200, 'ok')
    state.enforceStatefulAttemptClaim = true
    state.currentAttemptCount = 1
    state.deliveryRow = defaultContextRow({
      status: 'pending',
      attempt_count: 1,
      max_attempts: 5,
      completed_at: new Date(Date.now() - 5_000).toISOString(),
      next_retry_at: new Date(Date.now() + 500).toISOString(),
    })
    state.onBeforeReconcile = () => {
      state.deliveryRow = {
        ...state.deliveryRow!,
        next_retry_at: new Date(Date.now() - 100).toISOString(),
      }
    }
    state.onBeforeRetryClaim = () => {
      state.claimOwner = '42'
      state.currentAttemptCount = 2
      state.deliveryRow = {
        ...state.deliveryRow!,
        attempt_count: 2,
        completed_at: null,
        next_retry_at: new Date(Date.now() + 30_000).toISOString(),
      }
    }

    const res = await postDelivery({}, {
      'x-capgo-queue-name': 'webhook_delivery',
      'x-capgo-queue-msg-id': '42',
      'x-capgo-queue-read-count': String(read),
      'x-capgo-queue-max-reads': '5',
    })
    const sends = state.queries.filter(q => q.text.includes('pgmq.send('))
    expect(sends).toHaveLength(read === 5 ? 1 : 0)
    if (read === 5) {
      expect(JSON.parse(String(sends[0].values?.[1])).payload).toMatchObject({
        expire_attempt: 2,
        lease_deadline: state.deliveryRow.next_retry_at,
      })
    }
    expect(res.status).toBe(500)
    expect(state.currentAttemptCount).toBe(2)
    expect(state.deliveryRow?.status).toBe('pending')
    expect(fetchMock).not.toHaveBeenCalled()

    const preHttpClaims = state.queries.filter(q => q.connId === 1 && q.text.includes('SET attempt_count = attempt_count + 1'))
    expect(preHttpClaims).toHaveLength(2)
    expect(state.getPgClientCalls).toHaveLength(1)
    expect(state.closeClientNowCalls).toEqual([1])
    expect(state.openConns.size).toBe(0)
    const loggedMessages = state.mockCloudlog.mock.calls.map(([entry]) => entry?.message)
    expect(loggedMessages).toContain('Webhook delivery claim is still in flight, deferring via queue retry')
  })

  it('reconciles a completed exhausted pending row even if next_retry_at is still in the future', async () => {
    const fetchMock = stubOutboundFetch(200, 'ok')
    state.enforceStatefulAttemptClaim = true
    state.currentAttemptCount = 5
    const originalCompletedAt = new Date(Date.now() - 1_000).toISOString()
    state.deliveryRow = defaultContextRow({
      status: 'pending',
      attempt_count: 5,
      max_attempts: 5,
      completed_at: originalCompletedAt,
      next_retry_at: new Date(Date.now() + 60_000).toISOString(),
    })

    const res = await postDelivery()
    expect(res.status).toBe(200)
    expect(state.deliveryRow?.status).toBe('failed')
    expect(state.deliveryRow?.completed_at).toBe(originalCompletedAt)
    expect(state.deliveryRow?.next_retry_at).toBeNull()
    expect(fetchMock).not.toHaveBeenCalled()
    expect(state.openConns.size).toBe(0)
  })

  it('rolls back the fifth claim without sending HTTP if expiry enqueue fails', async () => {
    const fetchMock = stubOutboundFetch(200, 'ok')
    state.enforceStatefulAttemptClaim = true
    state.failDelayedQueueSendAlways = true
    state.deliveryRow = defaultContextRow({ status: 'pending', attempt_count: 0, next_retry_at: null })
    const response = await postDelivery({}, {
      'x-capgo-queue-name': 'webhook_delivery',
      'x-capgo-queue-msg-id': '41',
      'x-capgo-queue-read-count': '5',
      'x-capgo-queue-max-reads': '5',
    })
    expect(response.status).toBe(500)
    expect(state.events).toContain('tx:rollback:1')
    expect(state.deliveryRow).toMatchObject({ status: 'pending', attempt_count: 0, next_retry_at: null })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('preserves a different message’s remaining reads after a duplicate exhausts its budget', async () => {
    const fetchMock = stubOutboundFetch(200, 'ok')
    state.enforceStatefulAttemptClaim = true
    state.deliveryRow = defaultContextRow({ status: 'pending', attempt_count: 0, next_retry_at: null })
    const send = (id: string, read: string) => postDelivery({}, {
      'x-capgo-queue-name': 'webhook_delivery',
      'x-capgo-queue-msg-id': id,
      'x-capgo-queue-read-count': read,
      'x-capgo-queue-max-reads': '5',
    })
    state.failFinalizeError = new Error('interrupted owner')
    expect((await send('41', '1')).status).toBe(500)
    expect((await send('42', '5')).status).toBe(500)
    expect(state.queries.some(q => q.text.includes('pgmq.send('))).toBe(false)
    expect(fetchMock.mock.calls.filter(([input]) => String(input) === WEBHOOK_URL)).toHaveLength(1)
    state.failFinalizeError = null
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 121_000)
    try {
      expect((await send('41', '2')).status).toBe(200)
      expect(state.deliveryRow.status).toBe('success')
      expect(fetchMock.mock.calls.filter(([input]) => String(input) === WEBHOOK_URL)).toHaveLength(2)
    }
    finally {
      clock.mockRestore()
    }
  })

  it('schedules expiry for a live lease observed on the final queue read', async () => {
    const fetchMock = stubOutboundFetch(200, 'ok')
    state.enforceStatefulAttemptClaim = true
    state.claimOwner = '42'
    state.currentAttemptCount = 3
    const deadline = new Date(Date.now() + 30_000).toISOString()
    state.deliveryRow = defaultContextRow({ status: 'pending', attempt_count: 3, completed_at: null, next_retry_at: deadline })
    const response = await postDelivery({}, {
      'x-capgo-queue-name': 'webhook_delivery',
      'x-capgo-queue-msg-id': '42',
      'x-capgo-queue-read-count': '5',
      'x-capgo-queue-max-reads': '5',
    })
    expect(response.status).toBe(500)
    const sends = state.queries.filter(q => q.text.includes('pgmq.send('))
    expect(sends).toHaveLength(1)
    expect(JSON.parse(String(sends[0].values?.[1])).payload).toMatchObject({ expire_attempt: 3, lease_deadline: deadline })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it.each([0, 4])('closes an interrupted claim after %i prior attempts on the last queue read without another HTTP call', async (prior) => {
    const fetchMock = stubOutboundFetch(200, 'ok')
    state.enforceStatefulAttemptClaim = true
    state.currentAttemptCount = prior
    state.deliveryRow = defaultContextRow({ status: 'pending', attempt_count: prior, next_retry_at: null, duration_ms: prior ? 83 : null })
    state.failFinalizeError = new Error('postgres write error')
    const response = await postDelivery({}, {
      'x-capgo-queue-name': 'webhook_delivery',
      'x-capgo-queue-msg-id': '41',
      'x-capgo-queue-read-count': '5',
      'x-capgo-queue-max-reads': '5',
    })
    expect(response.status).toBe(500)
    expect(state.claimOwner).toBe('41')
    const send = state.queries.find(q => q.text.includes('pgmq.send('))
    expect(send?.inTransaction).toBe(true)
    expect(send?.text).toContain('"webhook_expiry":true')
    expect(state.queries.find(q => q.text.includes('RETURNING attempt_count'))?.inTransaction).toBe(true)
    const recovery = JSON.parse(String(send?.values?.[1])).payload
    expect(recovery.expire_attempt).toBe(prior + 1)
    expect(recovery).not.toHaveProperty('url')
    const expire = () => app.request('http://local/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(recovery),
    })
    expect(Number(send?.values?.[2])).toBeGreaterThan(30)
    const calls = fetchMock.mock.calls.length
    expect(recovery.lease_deadline).toBe(state.deliveryRow.next_retry_at)
    const deadline = Date.parse(recovery.lease_deadline)
    const clock = vi.spyOn(Date, 'now').mockReturnValue(deadline + 2000)
    try {
      await postDelivery({ expire_attempt: prior + 2, lease_deadline: recovery.lease_deadline })
      expect(state.deliveryRow.status).toBe('pending')
      expect((await expire()).status).toBe(200)
      expect(state.deliveryRow.status).toBe('failed')
      await expire()
    }
    finally {
      clock.mockRestore()
    }
    // A delayed untagged duplicate must not look like a legacy retry.
    expect((await postDelivery()).status).toBe(200)
    expect(state.deliveryRow.status).toBe('failed')
    expect(state.deliveryRow.duration_ms).toBeNull()
    expect(state.mockSendNotifOrg).toHaveBeenCalledTimes(1)
    expect(state.mockSendNotifOrg.mock.calls[0]?.[2]).toMatchObject({
      attempts: prior + 1,
      last_error: 'Webhook delivery was interrupted. The delivery outcome is unknown.',
    })
    // A manual retry reused the attempt count and its own lease also elapsed.
    state.deliveryRow = { ...state.deliveryRow, status: 'pending', completed_at: null, next_retry_at: new Date(deadline + 1000).toISOString() }
    const later = vi.spyOn(Date, 'now').mockReturnValue(deadline + 3000)
    try {
      expect((await expire()).status).toBe(200)
      expect(state.deliveryRow.status).toBe('pending')
      expect(state.mockSendNotifOrg).toHaveBeenCalledTimes(1)
    }
    finally {
      later.mockRestore()
    }
    expect(fetchMock).toHaveBeenCalledTimes(calls)
    expect(state.currentAttemptCount).toBe(prior + 1)
    expect(state.openConns.size).toBe(0)
  })

  it('notifies org with unknown-outcome error without disabling endpoint when an interrupted final attempt is reconciled to failed', async () => {
    const fetchMock = stubOutboundFetch(200, 'ok')
    state.enforceStatefulAttemptClaim = true
    state.currentAttemptCount = 5
    state.deliveryRow = defaultContextRow({
      status: 'pending',
      attempt_count: 5,
      max_attempts: 5,
      completed_at: null,
      next_retry_at: new Date(Date.now() - 1_000).toISOString(),
    })

    const res = await postDelivery()
    expect(res.status).toBe(200)
    expect(state.deliveryRow?.status).toBe('failed')
    expect(state.deliveryRow?.next_retry_at).toBeNull()
    expect(fetchMock).not.toHaveBeenCalled()
    expect(state.queries.some(q => q.text.includes('SET enabled = false'))).toBe(false)
    expect(state.mockSendNotifOrg).toHaveBeenCalledTimes(1)
    const eventData = state.mockSendNotifOrg.mock.calls[0]?.[2] as Record<string, unknown>
    expect(eventData).toMatchObject({
      webhook_id: WEBHOOK_ID,
      delivery_id: DELIVERY_ID,
      attempts: 5,
    })
    expect(String(eventData.last_error)).toContain('outcome is unknown')
    expect(state.openConns.size).toBe(0)
  })

  it('preserves terminal failure notification without double-disabling when terminal finalization COMMIT ack is lost', async () => {
    const fetchMock = stubOutboundFetch(500, 'upstream down')
    state.enforceStatefulAttemptClaim = true
    state.currentAttemptCount = 4
    state.deliveryRow = defaultContextRow({ status: 'pending', max_attempts: 5 })
    state.failCommitAfterApplyingOnceError = new Error('Connection terminated unexpectedly')

    const res = await postDelivery()
    expect(res.status).toBe(200)

    const webhookCalls = fetchMock.mock.calls.filter(([input]) => new URL(String(input)).hostname !== 'cloudflare-dns.com')
    expect(webhookCalls).toHaveLength(1)
    expect(state.deliveryRow?.status).toBe('failed')
    expect(state.deliveryRow?.completed_at).toEqual(expect.any(String))
    // Endpoint disabled ONCE (inside the committed tx) and NOT repeated on DB-only retry
    const disableQueries = state.queries.filter(q => q.text.includes('SET enabled = false'))
    expect(disableQueries).toHaveLength(1)
    // Recovered commit preserves the terminal failure notification
    expect(state.mockSendNotifOrg).toHaveBeenCalledTimes(1)
    const loggedMessages = state.mockCloudlog.mock.calls.map(([entry]) => entry?.message)
    expect(loggedMessages).toContain('Webhook delivery permanently failed')
    expect(loggedMessages).not.toContain('Webhook delivery attempt superseded before terminal failure, skipping')
    expect(state.openConns.size).toBe(0)
  })

  it.each([200, 410, 500])('rejects a stale %i finalizer after manual retry reuses the attempt number', async (status) => {
    stubOutboundFetch(status, 'old response')
    state.enforceStatefulAttemptClaim = true
    state.deliveryRow = defaultContextRow({ status: 'pending', attempt_count: 0 })
    state.failFinalizeOnceError = new Error('Connection terminated unexpectedly')
    const newDeadline = new Date(Date.now() + 90_000).toISOString()
    state.onBeforeRetryFinalize = () => {
      state.deliveryRow = { ...state.deliveryRow!, next_retry_at: newDeadline }
    }

    expect((await postDelivery()).status).toBe(200)
    expect(state.finalizeCalls).toBe(2)
    expect(state.deliveryRow).toMatchObject({ status: 'pending', attempt_count: 1, next_retry_at: newDeadline, completed_at: null })
    expect(state.queries.some(q => q.text.includes('SET enabled = false') || q.text.includes('pgmq.send'))).toBe(false)
    expect(state.mockSendNotifOrg).not.toHaveBeenCalled()
  })

  it('still classifies a genuinely superseded terminal attempt as stale on DB-only retry without notifying or disabling', async () => {
    stubOutboundFetch(500, 'upstream down')
    state.enforceStatefulAttemptClaim = true
    state.currentAttemptCount = 4
    state.deliveryRow = defaultContextRow({ status: 'pending', max_attempts: 5 })
    // First Post-HTTP finalize fails BEFORE commit (rolls back), and before the DB-only retry runs,
    // another worker (e.g. stranded reconciler) closes the row with a different completed_at.
    state.failFinalizeOnceError = new Error('Connection terminated unexpectedly')
    const supersededCompletedAt = new Date(Date.now() - 5_000).toISOString()
    state.onBeforeRetryFinalize = () => {
      state.deliveryRow = {
        ...state.deliveryRow!,
        status: 'failed',
        completed_at: supersededCompletedAt,
        next_retry_at: null,
      }
    }

    const res = await postDelivery()
    expect(res.status).toBe(200)
    expect(state.deliveryRow?.completed_at).toBe(supersededCompletedAt)
    expect(state.queries.some(q => q.text.includes('SET enabled = false'))).toBe(false)
    expect(state.mockSendNotifOrg).not.toHaveBeenCalled()
    const loggedMessages = state.mockCloudlog.mock.calls.map(([entry]) => entry?.message)
    expect(loggedMessages).toContain('Webhook delivery attempt superseded before terminal failure, skipping')
    expect(loggedMessages).not.toContain('Webhook delivery permanently failed')
    expect(state.openConns.size).toBe(0)
  })

  it('claims an untagged failed-but-queued legacy retry during rollout when below cap and non-410, healing status to pending and delivering', async () => {
    const fetchMock = stubOutboundFetch(200, 'recovered')
    state.enforceStatefulAttemptClaim = true
    state.currentAttemptCount = 1
    state.deliveryRow = defaultContextRow({
      status: 'failed',
      duration_ms: 0,
      attempt_count: 1,
      max_attempts: 5,
      response_status: 500,
      completed_at: new Date(Date.now() - 5_000).toISOString(),
      next_retry_at: null,
    })

    const res = await postDelivery()
    expect(res.status).toBe(200)
    expect(state.currentAttemptCount).toBe(2)
    expect(state.deliveryRow?.status).toBe('success')
    const webhookCalls = fetchMock.mock.calls.filter(([input]) => new URL(String(input)).hostname !== 'cloudflare-dns.com')
    expect(webhookCalls).toHaveLength(1)
    expect(state.openConns.size).toBe(0)
  })

  it('does NOT reopen terminal failed deliveries (410 Gone, disabled webhook, attempt_count 0, test.ping, or tagged retry)', async () => {
    const fetchMock = stubOutboundFetch(200, 'should not send')
    state.enforceStatefulAttemptClaim = true

    const cases: Array<{ name: string, row: Record<string, unknown>, attemptCount: number, msg?: { for_attempt?: number, rescheduled?: boolean } }> = [
      {
        name: '410 Gone',
        attemptCount: 1,
        row: defaultContextRow({ status: 'failed', duration_ms: 20, attempt_count: 1, max_attempts: 5, response_status: 410, webhook_enabled: true }),
      },
      {
        name: 'disabled webhook',
        attemptCount: 1,
        row: defaultContextRow({ status: 'failed', duration_ms: 20, attempt_count: 1, max_attempts: 5, response_status: 500, webhook_enabled: false }),
      },
      {
        name: 'dispatcher URL validation failure (attempt_count = 0)',
        attemptCount: 0,
        row: defaultContextRow({ status: 'failed', duration_ms: 20, attempt_count: 0, max_attempts: 5, response_status: null, webhook_enabled: true }),
      },
      {
        name: 'test.ping failure',
        attemptCount: 1,
        row: defaultContextRow({ status: 'failed', duration_ms: 20, attempt_count: 1, max_attempts: 5, event_type: 'test.ping', response_status: 500, webhook_enabled: true }),
      },
      {
        name: 'tagged new-worker retry message',
        attemptCount: 1,
        row: defaultContextRow({ status: 'failed', duration_ms: 20, attempt_count: 1, max_attempts: 5, response_status: 500, webhook_enabled: true }),
        msg: { for_attempt: 2 },
      },
    ]

    for (const tc of cases) {
      state.currentAttemptCount = tc.attemptCount
      state.deliveryRow = tc.row
      const res = await postDelivery(tc.msg)
      expect(res.status, tc.name).toBe(200)
      expect(state.deliveryRow?.status, tc.name).toBe('failed')
    }
    expect(fetchMock).not.toHaveBeenCalled()
    expect(state.openConns.size).toBe(0)
  })
})

describe('webhook_delivery real pg.ts Hyperdrive DoRequestScope lease lifecycle', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.doUnmock('hono/adapter')
    vi.doUnmock('../backend/functions/_backend/plugin_runtime/utils/pg_driver.ts')
  })

  it('actually calls client.end() on the pre-HTTP Hyperdrive Client BEFORE deliverWebhook fetch starts, and does not double-end on scope.settle()', async () => {
    vi.resetModules()
    vi.doUnmock('../backend/functions/_backend/utils/pg.ts')

    const instances: Array<{
      id: number
      connect: ReturnType<typeof vi.fn>
      end: ReturnType<typeof vi.fn>
      query: ReturnType<typeof vi.fn>
      ended: boolean
    }> = []

    const FakeClient = vi.fn(function FakeClient(this: any) {
      const id = instances.length + 1
      this.id = id
      this.ended = false
      this.readyForQuery = true
      this.getTransactionStatus = () => 'I'
      this.on = vi.fn()
      this.connect = vi.fn(async () => undefined)
      this.end = vi.fn(async () => {
        this.ended = true
      })
      const reyloClient = mockPgClient((text) => {
        if (text.includes('FROM public.webhook_deliveries AS d') && text.includes('LEFT JOIN'))
          return Promise.resolve({ rows: [defaultContextRow()] })
        if (text.includes('SET attempt_count = attempt_count + 1') && text.includes('RETURNING attempt_count'))
          return Promise.resolve({ rows: [{ attempt_count: 1, lease_deadline: new Date(Date.now() + 30_000).toISOString() }] })
        if (text.includes('UPDATE public.webhook_deliveries') && text.includes('make_interval(secs => $6::int4)'))
          return Promise.resolve({ rows: [{ applied: true, already_committed: false, next_retry_at: null }] })
        return Promise.reject(new Error(`Unexpected SQL in real pg lifecycle test: ${text}`))
      })
      Object.assign(this, reyloClient)
      this.query = vi.fn((text: string, values?: readonly unknown[], options?: Parameters<typeof reyloClient.query>[2]) =>
        reyloClient.query(text, values, options))
      instances.push(this)
      return this
    })

    vi.doMock('hono/adapter', () => ({
      getRuntimeKey: () => 'workerd',
    }))
    vi.doMock('../backend/functions/_backend/plugin_runtime/utils/pg_driver.ts', () => ({
      Client: FakeClient,
      Pool: vi.fn(),
    }))

    const { DoRequestScope } = await import('../backend/functions/_backend/utils/do_request_scope.ts')
    const { app: realApp } = await import('../backend/functions/_backend/triggers/webhook_delivery.ts')

    let clientsCreatedAtFetch = -1
    let preHttpEndCallsAtFetch = -1
    let openClientsAtFetch = -1

    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request) => {
      const url = new URL(String(input))
      if (url.hostname === 'cloudflare-dns.com')
        return new Response(JSON.stringify({ Answer: [{ data: '93.184.216.34' }] }), { status: 200 })
      clientsCreatedAtFetch = instances.length
      preHttpEndCallsAtFetch = instances[0]?.end.mock.calls.length ?? -1
      openClientsAtFetch = instances.filter(client => !client.ended).length
      return new Response('ok', { status: 200 })
    }))

    const scope = new DoRequestScope()
    const env = {
      HYPERDRIVE_CAPGO_DIRECT_EU: { connectionString: 'postgres://hyperdrive-do-real-lease' },
    }
    const res = await realApp.fetch(
      new Request('https://do.capgo.internal/', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          delivery_id: DELIVERY_ID,
          webhook_id: WEBHOOK_ID,
          url: WEBHOOK_URL,
          payload,
        }),
      }),
      env as any,
      scope,
    )

    expect(res.status).toBe(200)
    // Pre-HTTP Hyperdrive Client was actually ended BEFORE outbound HTTP fetch ran
    expect(clientsCreatedAtFetch).toBe(1)
    expect(preHttpEndCallsAtFetch).toBe(1)
    expect(openClientsAtFetch).toBe(0)

    // Post-HTTP opened a fresh 2nd Client (did not reuse the ended pre-HTTP Client)
    expect(instances).toHaveLength(2)
    expect(instances[0]!.end).toHaveBeenCalledTimes(1)
    expect(instances[1]!.end).toHaveBeenCalledTimes(0)

    // scope.settle() ends only the post-HTTP Client and does NOT double-end the pre-HTTP Client
    await scope.settle()
    expect(instances[0]!.end).toHaveBeenCalledTimes(1)
    expect(instances[1]!.end).toHaveBeenCalledTimes(1)
  })

  it('real withPgTransaction invokes onRollback only after a confirmed ROLLBACK on a healthy connection', async () => {
    vi.resetModules()
    vi.doUnmock('../backend/functions/_backend/utils/pg.ts')

    const { withPgTransaction } = await import('../backend/functions/_backend/utils/pg.ts')

    const makeFakePool = (opts: { failRollback?: boolean } = {}) => {
      const queries: string[] = []
      const client = {
        query: vi.fn(async (sql: string) => {
          queries.push(sql)
          if (sql === 'ROLLBACK' && opts.failRollback)
            throw new Error('rollback failed')
          return { rows: [] }
        }),
        release: vi.fn(),
      }
      return {
        pool: { connect: vi.fn(async () => client) } as any,
        client,
        queries,
      }
    }

    // 1) Healthy SQL error -> ROLLBACK succeeds -> onRollback IS called
    const healthy = makeFakePool()
    const onRollbackHealthy = vi.fn()
    await expect(withPgTransaction(healthy.pool, async () => {
      throw new Error('delayed pgmq.send failed')
    }, { onRollback: onRollbackHealthy })).rejects.toThrow('delayed pgmq.send failed')
    expect(healthy.queries).toContain('ROLLBACK')
    expect(onRollbackHealthy).toHaveBeenCalledTimes(1)

    // 2) Failed ROLLBACK -> onRollback is NOT called
    const failedRb = makeFakePool({ failRollback: true })
    const onRollbackFailed = vi.fn()
    await expect(withPgTransaction(failedRb.pool, async () => {
      throw new Error('delayed pgmq.send failed')
    }, { onRollback: onRollbackFailed })).rejects.toThrow('delayed pgmq.send failed')
    expect(onRollbackFailed).not.toHaveBeenCalled()

    // 3) Broken connection error -> onRollback is NOT called
    const broken = makeFakePool()
    const onRollbackBroken = vi.fn()
    await expect(withPgTransaction(broken.pool, async () => {
      throw new Error('Connection terminated unexpectedly')
    }, { onRollback: onRollbackBroken })).rejects.toThrow('Connection terminated unexpectedly')
    expect(onRollbackBroken).not.toHaveBeenCalled()
  })
})
