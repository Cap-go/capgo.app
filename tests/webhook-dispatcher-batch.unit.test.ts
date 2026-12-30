import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  insertFailedWebhookDeliveriesBatch,
  insertWebhookDeliveriesBatch,
} from '../backend/functions/_backend/utils/queries.generated.ts'
import { mockPgClient } from './support/reylo-mock-client.ts'

const ORG_ID = '00000000-0000-4000-8000-000000000010'
const W1 = '00000000-0000-4000-8000-000000000001'
const W2 = '00000000-0000-4000-8000-000000000002'
const W3 = '00000000-0000-4000-8000-000000000003'
const W4 = '00000000-0000-4000-8000-000000000004'
const W5 = '00000000-0000-4000-8000-000000000005'
const W6 = '00000000-0000-4000-8000-000000000006'

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  getPgClient: vi.fn(),
  closeClient: vi.fn(),
  cloudlog: vi.fn(),
  cloudlogErr: vi.fn(),
  dispatchMcpEventsFromAudit: vi.fn(async () => undefined),
}))

vi.mock('../backend/functions/_backend/utils/logging.ts', () => ({
  cloudlog: mocks.cloudlog,
  cloudlogErr: mocks.cloudlogErr,
  serializeError: (error: unknown) => ({ message: error instanceof Error ? error.message : String(error) }),
}))

vi.mock('../backend/functions/_backend/utils/mcp_events.ts', () => ({
  dispatchMcpEventsFromAudit: mocks.dispatchMcpEventsFromAudit,
}))

vi.mock('../backend/functions/_backend/utils/pg.ts', async original => ({
  ...await original<typeof import('../backend/functions/_backend/utils/pg.ts')>(),
  getPgClient: mocks.getPgClient,
  closeClient: mocks.closeClient,
  withPgTransaction: async (pg: { query: (text: string) => Promise<unknown> }, run: (client: unknown) => Promise<unknown>) => {
    await pg.query('BEGIN READ WRITE')
    try {
      const result = await run(pg)
      await pg.query('COMMIT')
      return result
    }
    catch (error) {
      await pg.query('ROLLBACK')
      throw error
    }
  },
}))

const { app } = await import('../backend/functions/_backend/triggers/webhook_dispatcher.ts')

function makeWebhook(id: string, url: string, deliveryVersion: 'legacy' | 'standard' = 'legacy', name = `Hook ${id.slice(-1)}`) {
  return {
    id,
    org_id: ORG_ID,
    name,
    url,
    secret: 'whsec_test',
    enabled: true,
    events: ['apps'],
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
    created_by: null,
    delivery_version: deliveryVersion,
    source: 'console',
    expires_at: null,
    mcp_event: null,
    mcp_arguments: null,
    mcp_verified_at: null,
  }
}

function parsePgTextArray(value: unknown): string[] {
  if (Array.isArray(value))
    return value.map(String)
  if (typeof value === 'string' && value.startsWith('{') && value.endsWith('}')) {
    const inner = value.slice(1, -1)
    return inner ? JSON.parse(`[${inner}]`) as string[] : []
  }
  return []
}

function setupDb(webhooks: ReturnType<typeof makeWebhook>[], overrides?: (text: string, values: unknown[]) => Promise<{ rows: unknown[] }> | null) {
  mocks.query.mockImplementation(async (text: string, values: unknown[] = []) => {
    if (overrides) {
      const custom = overrides(text, values)
      if (custom)
        return custom
    }
    if (text.includes('FROM public.webhooks'))
      return { rows: webhooks }
    if (text.includes('INSERT INTO public.webhook_deliveries')) {
      const isFailed = text.includes(`'failed'`)
      const ids = parsePgTextArray(isFailed ? values[4] : values[3])
      return { rows: ids.map(webhookId => ({ id: `delivery-${webhookId}`, webhook_id: webhookId })) }
    }
    if (text.includes('pgmq.send_batch') || /^(?:BEGIN|COMMIT|ROLLBACK)/.test(text))
      return { rows: [] }
    throw new Error(`unexpected query: ${text}`)
  })
}

async function postDispatch(auditLogId = 12345) {
  return await app.request('http://localhost/', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'apisecret': 'test-secret',
    },
    body: JSON.stringify({
      audit_log_id: auditLogId,
      table_name: 'apps',
      operation: 'UPDATE',
      org_id: ORG_ID,
      record_id: 'com.example.demo',
      old_record: { name: 'Old' },
      new_record: { name: 'New' },
      changed_fields: ['name'],
      user_id: null,
      created_at: '2026-01-01T00:00:00.000Z',
    }),
  })
}

const queriesMatching = (fragment: string) => mocks.query.mock.calls.filter(([text]) => String(text).includes(fragment))

describe('webhook_dispatcher batching and per-dispatch DoH deduplication', () => {
  const prevSecret = process.env.API_SECRET
  const prevAllowLocal = process.env.CAPGO_ALLOW_LOCAL_WEBHOOK_URLS

  beforeEach(() => {
    vi.clearAllMocks()
    process.env.API_SECRET = 'test-secret'
    process.env.CAPGO_ALLOW_LOCAL_WEBHOOK_URLS = 'false'
    mocks.getPgClient.mockImplementation(async () => mockPgClient(mocks.query))
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    if (prevSecret === undefined)
      delete process.env.API_SECRET
    else
      process.env.API_SECRET = prevSecret
    if (prevAllowLocal === undefined)
      delete process.env.CAPGO_ALLOW_LOCAL_WEBHOOK_URLS
    else
      process.env.CAPGO_ALLOW_LOCAL_WEBHOOK_URLS = prevAllowLocal
  })

  it('batches valid delivery inserts and pgmq.send_batch in one transaction with per-target delivery versions and audit_log_id', async () => {
    setupDb([
      makeWebhook(W1, 'https://a.example.com/hook1', 'legacy', 'Legacy A'),
      makeWebhook(W2, 'https://b.example.com/hook2', 'standard', 'Standard B'),
      makeWebhook(W3, 'https://a.example.com/hook3', 'legacy', 'Legacy A2'),
    ])

    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = new URL(String(input))
      const type = url.searchParams.get('type')
      return new Response(JSON.stringify({
        Answer: type === 'A' ? [{ data: '93.184.216.34' }] : [],
      }), { status: 200 })
    })
    vi.stubGlobal('fetch', fetchMock)

    const res = await postDispatch(777)
    expect(res.status).toBe(200)

    // 1 client for findWebhooksForEvent + 1 client for createAndQueueWebhookDeliveries
    expect(mocks.getPgClient).toHaveBeenCalledTimes(2)
    expect(mocks.closeClient).toHaveBeenCalledTimes(2)

    const inserts = queriesMatching('INSERT INTO public.webhook_deliveries')
    expect(inserts).toHaveLength(1)
    expect(inserts[0][1][0]).toBe('apps.UPDATE')
    expect(inserts[0][1][2]).toBe(777)
    expect(parsePgTextArray(inserts[0][1][3])).toEqual([W1, W2, W3])
    expect(parsePgTextArray(inserts[0][1][4])).toEqual([ORG_ID, ORG_ID, ORG_ID])
    expect(parsePgTextArray(inserts[0][1][5])).toEqual(['legacy', 'standard', 'legacy'])

    const sends = queriesMatching('pgmq.send_batch')
    expect(sends).toHaveLength(1)
    expect(sends[0][1][0]).toBe('webhook_delivery')
    const messages = JSON.parse(sends[0][1][1] as string) as Array<{
      function_name: string
      payload: {
        delivery_id: string
        webhook_id: string
        url: string
        payload: { type?: string, event: string }
      }
    }>
    expect(messages).toHaveLength(3)
    // Legacy webhook payload must omit `type`, standard webhook payload must include `type`
    expect(messages[0].payload.webhook_id).toBe(W1)
    expect(messages[0].payload.payload.type).toBeUndefined()
    expect(messages[0].payload.payload.event).toBe('apps.UPDATE')
    expect(messages[1].payload.webhook_id).toBe(W2)
    expect(messages[1].payload.payload.type).toBe('apps.UPDATE')
    expect(messages[2].payload.webhook_id).toBe(W3)
    expect(messages[2].payload.payload.type).toBeUndefined()

    expect(queriesMatching('BEGIN READ WRITE')).toHaveLength(1)
    expect(queriesMatching('COMMIT')).toHaveLength(1)
    expect(queriesMatching('ROLLBACK')).toHaveLength(0)

    // 2 unique hostnames (a.example.com, b.example.com) => 4 DoH calls (A + AAAA each), not 6
    expect(fetchMock).toHaveBeenCalledTimes(4)
  })

  it('deduplicates DoH by normalized hostname within one dispatch while enforcing per-URL syntax/scheme/port/IP checks and never caching across dispatches', async () => {
    setupDb([
      makeWebhook(W1, 'https://hooks.example.com/a', 'standard'),
      makeWebhook(W2, 'https://HOOKS.EXAMPLE.COM./b', 'standard'),
      makeWebhook(W3, 'http://hooks.example.com/insecure', 'standard'),
      makeWebhook(W4, 'https://hooks.example.com:99999/bad-port', 'standard'),
      makeWebhook(W5, 'https://127.0.0.1/ip-literal', 'legacy'),
      makeWebhook(W6, 'https://localhost/local', 'legacy'),
    ])

    let resolvedIp = '93.184.216.34'
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = new URL(String(input))
      const type = url.searchParams.get('type')
      return new Response(JSON.stringify({
        Answer: type === 'A' ? [{ data: resolvedIp }] : [],
      }), { status: 200 })
    })
    vi.stubGlobal('fetch', fetchMock)

    // Dispatch 1: hooks.example.com resolves to public IP.
    // Only W1 and W2 are valid HTTPS public URLs; W3..W6 must fail per-URL syntax checks!
    const res1 = await postDispatch(1001)
    expect(res1.status).toBe(200)

    // Only 1 hostname hit DoH (A + AAAA = 2 requests) despite 6 webhooks
    expect(fetchMock).toHaveBeenCalledTimes(2)

    const pendingInserts1 = queriesMatching(`'pending'`)
    const failedInserts1 = queriesMatching(`'failed'`)
    expect(pendingInserts1).toHaveLength(1)
    expect(failedInserts1).toHaveLength(1)
    expect(parsePgTextArray(pendingInserts1[0][1][3])).toEqual([W1, W2])
    expect(parsePgTextArray(failedInserts1[0][1][4])).toEqual([W3, W4, W5, W6])
    expect(parsePgTextArray(failedInserts1[0][1][7])).toEqual([
      'Error: Webhook URL must use HTTPS',
      'Error: Webhook URL is invalid',
      'Error: Webhook URL must use a hostname, not an IP address',
      'Error: Webhook URL must point to a public host',
    ])

    const messages1 = JSON.parse(queriesMatching('pgmq.send_batch')[0][1][1] as string) as Array<{ payload: { webhook_id: string } }>
    expect(messages1.map(m => m.payload.webhook_id)).toEqual([W1, W2])

    // Dispatch 2: simulate DNS rebinding to 127.0.0.1 — MUST re-query DoH and block W1 & W2!
    vi.clearAllMocks()
    mocks.getPgClient.mockImplementation(async () => mockPgClient(mocks.query))
    setupDb([
      makeWebhook(W1, 'https://hooks.example.com/a', 'standard'),
      makeWebhook(W2, 'https://hooks.example.com/b', 'legacy'),
    ])
    resolvedIp = '127.0.0.1'

    const res2 = await postDispatch(1002)
    expect(res2.status).toBe(200)

    // Fresh DoH lookup occurred for the new dispatch (deduped to 2 requests for W1+W2)
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(queriesMatching(`'pending'`)).toHaveLength(0)
    expect(queriesMatching('pgmq.send_batch')).toHaveLength(0)

    const failedInserts2 = queriesMatching(`'failed'`)
    expect(failedInserts2).toHaveLength(1)
    expect(parsePgTextArray(failedInserts2[0][1][4])).toEqual([W1, W2])
    expect(parsePgTextArray(failedInserts2[0][1][6])).toEqual(['standard', 'legacy'])
    expect(parsePgTextArray(failedInserts2[0][1][7])).toEqual([
      'Error: Webhook URL must point to a public host',
      'Error: Webhook URL must point to a public host',
    ])
  })

  it('handles mixed valid and DNS-SSRF URLs without letting blocked webhooks block valid deliveries', async () => {
    setupDb([
      makeWebhook(W1, 'https://public.example.com/1', 'legacy'),
      makeWebhook(W2, 'https://ssrf.example.com/1', 'standard'),
      makeWebhook(W3, 'https://public.example.com/2', 'standard'),
      makeWebhook(W4, 'https://ssrf.example.com/2', 'legacy'),
    ])

    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = new URL(String(input))
      const name = url.searchParams.get('name')
      const type = url.searchParams.get('type')
      if (name === 'ssrf.example.com') {
        return new Response(JSON.stringify({
          Answer: type === 'A' ? [{ data: '169.254.169.254' }] : [],
        }), { status: 200 })
      }
      return new Response(JSON.stringify({
        Answer: type === 'A' ? [{ data: '93.184.216.34' }] : [],
      }), { status: 200 })
    })
    vi.stubGlobal('fetch', fetchMock)

    const res = await postDispatch(2001)
    expect(res.status).toBe(200)

    // 2 unique hostnames => 4 DoH requests total
    expect(fetchMock).toHaveBeenCalledTimes(4)

    const pendingInserts = queriesMatching(`'pending'`)
    const failedInserts = queriesMatching(`'failed'`)
    expect(pendingInserts).toHaveLength(1)
    expect(failedInserts).toHaveLength(1)
    expect(parsePgTextArray(pendingInserts[0][1][3])).toEqual([W1, W3])
    expect(parsePgTextArray(failedInserts[0][1][4])).toEqual([W2, W4])

    const messages = JSON.parse(queriesMatching('pgmq.send_batch')[0][1][1] as string) as Array<{ payload: { webhook_id: string } }>
    expect(messages.map(m => m.payload.webhook_id)).toEqual([W1, W3])
  })

  it('locks matched webhooks with FOR KEY SHARE in both batch insert queries so concurrent deletes cannot fail the batch FK check', () => {
    expect(insertWebhookDeliveriesBatch.sql).toContain('FOR KEY SHARE OF webhook')
    expect(insertFailedWebhookDeliveriesBatch.sql).toContain('FOR KEY SHARE OF webhook')
  })

  it('isolates secondary failed-delivery DB errors after valid deliveries commit, and returns 500 on valid batch DB/queue failure so pgmq retries without duplicating side effects', async () => {
    setupDb(
      [
        makeWebhook(W1, 'https://public.example.com/ok', 'standard'),
        makeWebhook(W2, 'http://public.example.com/insecure', 'legacy'),
      ],
      (text) => {
        if (text.includes(`'failed'`))
          return Promise.reject(new Error('failed-insert transient error'))
        return null
      },
    )

    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ Answer: [{ data: '93.184.216.34' }] }), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)

    const res = await postDispatch(3001)
    expect(res.status).toBe(200)

    // Valid webhook still inserted and queued cleanly despite secondary failed-record write error
    const sends = queriesMatching('pgmq.send_batch')
    expect(sends).toHaveLength(1)
    const messages = JSON.parse(sends[0][1][1] as string) as Array<{ payload: { webhook_id: string } }>
    expect(messages.map(m => m.payload.webhook_id)).toEqual([W1])
    expect(mocks.dispatchMcpEventsFromAudit).toHaveBeenCalledTimes(1)

    // Simulate pgmq.send_batch failing even when a background waitUntil runtime is present:
    // pending insert rolls back, response is 500 for pgmq retry (not 200 via backgroundTask),
    // and neither failed-delivery inserts nor MCP event dispatches run before retry.
    vi.clearAllMocks()
    mocks.getPgClient.mockImplementation(async () => mockPgClient(mocks.query))
    const waitUntil = vi.fn()
    vi.stubGlobal('EdgeRuntime', { waitUntil })
    setupDb(
      [
        makeWebhook(W1, 'https://public.example.com/ok', 'standard'),
        makeWebhook(W2, 'http://public.example.com/insecure', 'legacy'),
      ],
      (text) => {
        if (text.includes('pgmq.send_batch'))
          return Promise.reject(new Error('queue unavailable'))
        return null
      },
    )

    const res2 = await postDispatch(3002)
    expect(res2.status).toBe(500)
    expect(queriesMatching('ROLLBACK')).toHaveLength(1)
    expect(queriesMatching(`'failed'`)).toHaveLength(0)
    expect(mocks.dispatchMcpEventsFromAudit).not.toHaveBeenCalled()
    expect(waitUntil).not.toHaveBeenCalled()

    // Simulate failed-delivery insert failing when there are NO valid targets: returns 500 for pgmq retry
    // and does not dispatch MCP events before retry.
    vi.clearAllMocks()
    mocks.getPgClient.mockImplementation(async () => mockPgClient(mocks.query))
    setupDb(
      [
        makeWebhook(W2, 'http://public.example.com/insecure', 'legacy'),
      ],
      (text) => {
        if (text.includes(`'failed'`))
          return Promise.reject(new Error('failed-insert transient error'))
        return null
      },
    )

    const res3 = await postDispatch(3003)
    expect(res3.status).toBe(500)
    expect(queriesMatching(`'failed'`)).toHaveLength(1)
    expect(mocks.dispatchMcpEventsFromAudit).not.toHaveBeenCalled()

    // Malformed JSON body still returns 200 so poison payloads are not retried
    vi.clearAllMocks()
    const res4 = await app.request('http://localhost/', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'apisecret': 'test-secret',
      },
      body: '{not-valid-json',
    })
    expect(res4.status).toBe(200)
    expect(mocks.getPgClient).not.toHaveBeenCalled()
  })

  it('deduplicates DoH requests and preserves fail-open behavior when DoH returns HTTP 503', async () => {
    setupDb([
      makeWebhook(W1, 'https://flaky.example.com/1', 'legacy'),
      makeWebhook(W2, 'https://flaky.example.com/2', 'standard'),
      makeWebhook(W3, 'https://flaky.example.com/3', 'legacy'),
    ])

    const fetchMock = vi.fn(async () => new Response('Service Unavailable', { status: 503 }))
    vi.stubGlobal('fetch', fetchMock)

    const res = await postDispatch(4001)
    expect(res.status).toBe(200)

    // Only 1 A + 1 AAAA call to DoH for all 3 webhooks on flaky.example.com
    expect(fetchMock).toHaveBeenCalledTimes(2)
    const sends = queriesMatching('pgmq.send_batch')
    expect(sends).toHaveLength(1)
    const messages = JSON.parse(sends[0][1][1] as string) as Array<{ payload: { webhook_id: string } }>
    expect(messages.map(m => m.payload.webhook_id)).toEqual([W1, W2, W3])
  })
})
