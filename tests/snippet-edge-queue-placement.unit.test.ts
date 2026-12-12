import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import pluginWorker from '../cloudflare_workers/plugin/index.ts'
import {
  MAX_REPLAY_ATTEMPTS,
  packSnippetEdgeChunk,
  relaySnippetEdgeStatsMessage,
  SNIPPET_EDGE_FILES_QUEUE,
  SNIPPET_EDGE_FILES_QUEUE_MAX_ATTEMPTS,
  SNIPPET_EDGE_REPLAY_QUEUE,
  SNIPPET_EDGE_REPLAY_QUEUE_MAX_ATTEMPTS,
  SNIPPET_EDGE_STATS_CONSUME_PATH,
  snippetEdgeQueueMaxAttempts,
} from '../supabase/functions/_backend/plugin_runtime/utils/snippetEdgeReplay.ts'

const ctx = { waitUntil: vi.fn(), passThroughOnException: vi.fn() } as any
const notification = (key: string) => ({ action: 'PutObject', object: { key } })

function batchOf(bodies: unknown[], options: { queue?: string, attempts?: number } = {}) {
  const messages = bodies.map((body, index) => ({
    id: `m${index}`,
    body,
    ...(options.attempts !== undefined ? { attempts: options.attempts } : {}),
    ack: vi.fn(),
    retry: vi.fn(),
  }))
  return { batch: { queue: options.queue ?? SNIPPET_EDGE_FILES_QUEUE, messages } as any, messages }
}

/** R2 and queue bindings for a files notification whose log object is already gone. */
function statsBindings(get = vi.fn(async (_key: string) => null)) {
  return { SNIPPET_EDGE_STATS_LOGS: { get }, SNIPPET_EDGE_STATS_REPLAY: { sendBatch: vi.fn(), send: vi.fn() } }
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe('snippet edge stats queue placement', () => {
  it('relays each message to the placed fetch handler, with the API secret and queue retry headers', async () => {
    const fetch = vi.fn(async (_url: string, _init: RequestInit) => Response.json({ status: 'ok' }))
    const { batch, messages } = batchOf([{ a: 1 }, notification('20261127/b.log')], { attempts: 2 })
    await pluginWorker.queue(batch, { PLACED_SELF: { fetch }, API_SECRET: 'relay-secret' } as any, ctx)

    expect(fetch).toHaveBeenCalledTimes(2)
    const [url, init] = fetch.mock.calls[1]!
    expect(url).toBe(`https://plugin.capgo.app${SNIPPET_EDGE_STATS_CONSUME_PATH}`)
    expect(init.method).toBe('POST')
    const headers = new Headers(init.headers)
    expect(headers.get('apisecret')).toBe('relay-secret')
    expect(headers.get('x-capgo-queue-name')).toBe(SNIPPET_EDGE_FILES_QUEUE)
    expect(headers.get('x-capgo-queue-msg-id')).toBe('m1')
    expect(headers.get('x-capgo-queue-read-count')).toBe('2')
    expect(headers.get('x-capgo-queue-max-reads')).toBe(String(SNIPPET_EDGE_FILES_QUEUE_MAX_ATTEMPTS))
    expect(JSON.parse(String(init.body))).toEqual({ id: 'm1', body: notification('20261127/b.log') })
    for (const message of messages) {
      expect(message.ack).toHaveBeenCalledOnce()
      expect(message.retry).not.toHaveBeenCalled()
    }
  })

  it('relays each chunk of a packed message with its per-chunk attempt budget', async () => {
    const fetch = vi.fn(async (_url: string, _init: RequestInit) => Response.json({ status: 'ok' }))
    const chunks = [[{ e: 'stats', b: '{}' }], [{ e: 'stats', b: '[]' }]]
    const { batch, messages } = batchOf([{
      snippetEdgeStatsPacked: await Promise.all(chunks.map(chunk => packSnippetEdgeChunk(chunk as any))),
      attempts: [2, 0],
    }], { queue: SNIPPET_EDGE_REPLAY_QUEUE, attempts: 1 })
    await pluginWorker.queue(batch, { PLACED_SELF: { fetch }, API_SECRET: 'relay-secret' } as any, ctx)

    expect(fetch.mock.calls.map(([, init]) => JSON.parse(String(init.body)))).toEqual([
      { id: 'm0:0', body: { snippetEdgeStats: chunks[0] } },
      { id: 'm0:1', body: { snippetEdgeStats: chunks[1] } },
    ])
    const firstHeaders = new Headers(fetch.mock.calls[0]![1].headers)
    expect(firstHeaders.get('x-capgo-queue-name')).toBe(SNIPPET_EDGE_REPLAY_QUEUE)
    expect(firstHeaders.get('x-capgo-queue-msg-id')).toBe('m0:0')
    expect(firstHeaders.get('x-capgo-queue-read-count')).toBe('3')
    expect(firstHeaders.get('x-capgo-queue-max-reads')).toBe(String(MAX_REPLAY_ATTEMPTS))

    const secondHeaders = new Headers(fetch.mock.calls[1]![1].headers)
    expect(secondHeaders.get('x-capgo-queue-msg-id')).toBe('m0:1')
    expect(secondHeaders.get('x-capgo-queue-read-count')).toBe('1')
    expect(secondHeaders.get('x-capgo-queue-max-reads')).toBe(String(MAX_REPLAY_ATTEMPTS))
    expect(messages[0]!.ack).toHaveBeenCalledOnce()
  })

  it('keeps chunk attempts separate from whole-message attempts and alerts only when packed remainder requeue exhausts whole-message retries', async () => {
    vi.stubEnv('DISCORD_ALERT', 'https://discord.test/webhook')
    vi.stubEnv('ENV_NAME', 'capgo_plugin-eu-prod')
    vi.spyOn(console, 'log').mockImplementation(() => undefined)
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const alertFetch = vi.fn(async () => new Response(null, { status: 204 }))
    vi.stubGlobal('fetch', alertFetch)

    const chunks = [[{ e: 'stats', b: '{}' }], [{ e: 'stats', b: '[]' }]]
    const packedBody = {
      snippetEdgeStatsPacked: await Promise.all(chunks.map(chunk => packSnippetEdgeChunk(chunk as any))),
      attempts: [0, 0],
    }

    // Even when message.attempts === 3, chunk 0 is still on chunk attempt 1/3 and requeues cleanly without alerting.
    const relayFetchRequeued = vi.fn(async (_url: string, _init: RequestInit) => new Response('{"error":"boom"}', { status: 500 }))
    const sendOk = vi.fn(async () => undefined)
    const pending: Promise<unknown>[] = []
    const localCtx = { waitUntil: (promise: Promise<unknown>) => pending.push(promise), passThroughOnException: vi.fn() } as any
    const first = batchOf([packedBody], { queue: SNIPPET_EDGE_REPLAY_QUEUE, attempts: SNIPPET_EDGE_REPLAY_QUEUE_MAX_ATTEMPTS })
    await pluginWorker.queue(first.batch, {
      PLACED_SELF: { fetch: relayFetchRequeued },
      SNIPPET_EDGE_STATS_REPLAY: { send: sendOk },
      API_SECRET: 'relay-secret',
      DISCORD_ALERT: 'https://discord.test/webhook',
      ENV_NAME: 'capgo_plugin-eu-prod',
    } as any, localCtx)
    await Promise.all(pending.splice(0))

    const relayedHeaders = new Headers(relayFetchRequeued.mock.calls[0]![1].headers)
    expect(relayedHeaders.get('x-capgo-queue-read-count')).toBe('1')
    expect(relayedHeaders.get('x-capgo-queue-max-reads')).toBe(String(MAX_REPLAY_ATTEMPTS))
    expect(sendOk).toHaveBeenCalledOnce()
    expect(first.messages[0]!.ack).toHaveBeenCalledOnce()
    expect(alertFetch).not.toHaveBeenCalled()

    // When requeuing the remainder also fails on the final whole-message attempt, alert once and retry (DLQ).
    const relayFetchFailed = vi.fn(async (_url: string, _init: RequestInit) => new Response('{"error":"boom"}', { status: 500 }))
    const sendFail = vi.fn(async () => {
      throw new Error('Queue unavailable')
    })
    const second = batchOf([packedBody], { queue: SNIPPET_EDGE_REPLAY_QUEUE, attempts: SNIPPET_EDGE_REPLAY_QUEUE_MAX_ATTEMPTS })
    await pluginWorker.queue(second.batch, {
      PLACED_SELF: { fetch: relayFetchFailed },
      SNIPPET_EDGE_STATS_REPLAY: { send: sendFail },
      API_SECRET: 'relay-secret',
      DISCORD_ALERT: 'https://discord.test/webhook',
      ENV_NAME: 'capgo_plugin-eu-prod',
    } as any, localCtx)
    await Promise.all(pending.splice(0))

    expect(second.messages[0]!.retry).toHaveBeenCalledOnce()
    expect(second.messages[0]!.ack).not.toHaveBeenCalled()
    expect(alertFetch).toHaveBeenCalledOnce()
  })

  it('matches queue max attempts with plugin wrangler.jsonc consumer max_retries', () => {
    const wranglerText = readFileSync(resolve(process.cwd(), 'cloudflare_workers/plugin/wrangler.jsonc'), 'utf8')
    const consumersSection = wranglerText.split('"consumers":')[1] ?? ''
    const filesRetries = consumersSection.match(/\{[^{}]*"queue":\s*"capgo-snippet-edge-stats-files"[^{}]*"max_retries":\s*(\d+)/)?.[1]
    const replayRetries = consumersSection.match(/\{[^{}]*"queue":\s*"capgo-snippet-edge-stats-replay"[^{}]*"max_retries":\s*(\d+)/)?.[1]
    expect(Number(filesRetries) + 1).toBe(SNIPPET_EDGE_FILES_QUEUE_MAX_ATTEMPTS)
    expect(Number(replayRetries) + 1).toBe(SNIPPET_EDGE_REPLAY_QUEUE_MAX_ATTEMPTS)
    expect(snippetEdgeQueueMaxAttempts(SNIPPET_EDGE_FILES_QUEUE)).toBe(SNIPPET_EDGE_FILES_QUEUE_MAX_ATTEMPTS)
    expect(snippetEdgeQueueMaxAttempts(SNIPPET_EDGE_REPLAY_QUEUE)).toBe(SNIPPET_EDGE_REPLAY_QUEUE_MAX_ATTEMPTS)
    expect(snippetEdgeQueueMaxAttempts('unknown-queue')).toBe(1)
  })

  it('retries only the messages the placed handler failed', async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(new Response('{"error":"boom"}', { status: 500 }))
      .mockResolvedValueOnce(Response.json({ status: 'ok' }))
    const { batch, messages } = batchOf([{ a: 1 }, { b: 2 }])
    vi.spyOn(console, 'log').mockImplementation(() => undefined)
    await pluginWorker.queue(batch, { PLACED_SELF: { fetch }, API_SECRET: 'relay-secret' } as any, ctx)

    expect(messages[0]!.retry).toHaveBeenCalledOnce()
    expect(messages[0]!.ack).not.toHaveBeenCalled()
    expect(messages[1]!.ack).toHaveBeenCalledOnce()
  })

  it('handles messages in process without the binding (local)', async () => {
    const env = statsBindings()
    const { batch, messages } = batchOf([notification('20261127/a.log')])
    vi.spyOn(console, 'log').mockImplementation(() => undefined)
    await pluginWorker.queue(batch, env as any, ctx)

    expect(env.SNIPPET_EDGE_STATS_LOGS.get).toHaveBeenCalledWith('20261127/a.log')
    expect(messages[0]!.ack).toHaveBeenCalledOnce()
  })

  it('refuses to relay without the API secret', async () => {
    const fetch = vi.fn()
    await expect(relaySnippetEdgeStatsMessage({ PLACED_SELF: { fetch } } as any, 'm0', {})).rejects.toThrow('API_SECRET')
    expect(fetch).not.toHaveBeenCalled()
  })
})

describe('snippet edge stats consume route', () => {
  function consume(body: unknown, env: Record<string, unknown>, secret?: string, extraHeaders: Record<string, string> = {}, executionCtx = ctx) {
    return pluginWorker.fetch(new Request(`https://plugin.capgo.app${SNIPPET_EDGE_STATS_CONSUME_PATH}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(secret ? { apisecret: secret } : {}),
        ...extraHeaders,
      },
      body: JSON.stringify(body),
    }), env as any, executionCtx)
  }

  it('requires the API secret', async () => {
    vi.stubEnv('API_SECRET', 'relay-secret')
    const env = statsBindings()
    expect((await consume({ id: 'm0', body: notification('20261127/a.log') }, env)).status).toBe(401)
    expect((await consume({ id: 'm0', body: notification('20261127/a.log') }, env, 'wrong')).status).toBe(401)
    expect(env.SNIPPET_EDGE_STATS_LOGS.get).not.toHaveBeenCalled()
  })

  it('rejects a body that is not a relayed message', async () => {
    vi.stubEnv('API_SECRET', 'relay-secret')
    const env = statsBindings()
    expect((await consume({ body: {} }, env, 'relay-secret')).status).toBe(400)
    expect((await consume(null, env, 'relay-secret')).status).toBe(400)
    expect(env.SNIPPET_EDGE_STATS_LOGS.get).not.toHaveBeenCalled()
  })

  it('runs the message in process', async () => {
    vi.stubEnv('API_SECRET', 'relay-secret')
    vi.spyOn(console, 'log').mockImplementation(() => undefined)
    const env = statsBindings()
    const response = await consume({ id: 'm0', body: notification('20261127/a.log') }, env, 'relay-secret')
    expect(response.status).toBe(200)
    expect(env.SNIPPET_EDGE_STATS_LOGS.get).toHaveBeenCalledWith('20261127/a.log')
  })

  it('answers 5xx when the message must be retried', async () => {
    vi.stubEnv('API_SECRET', 'relay-secret')
    vi.spyOn(console, 'log').mockImplementation(() => undefined)
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const env = statsBindings(vi.fn(async () => {
      throw new Error('R2 unavailable')
    }))
    const response = await consume({ id: 'm0', body: notification('20261127/a.log') }, env, 'relay-secret')
    expect(response.status).toBeGreaterThanOrEqual(500)
  })

  it('suppresses Discord alerts on intermediate relayed queue retries and alerts on the final attempt', async () => {
    vi.stubEnv('API_SECRET', 'relay-secret')
    vi.stubEnv('DISCORD_ALERT', 'https://discord.test/webhook')
    vi.stubEnv('ENV_NAME', 'capgo_plugin-eu-prod')
    vi.spyOn(console, 'log').mockImplementation(() => undefined)
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const alertFetch = vi.fn(async () => new Response(null, { status: 204 }))
    vi.stubGlobal('fetch', alertFetch)

    const env = statsBindings(vi.fn(async () => {
      throw new Error('Network connection lost.')
    }))
    const pending: Promise<unknown>[] = []
    const localCtx = { waitUntil: (promise: Promise<unknown>) => pending.push(promise), passThroughOnException: vi.fn() } as any

    const firstAttempt = await consume(
      { id: 'm0', body: notification('20261127/a.log') },
      env,
      'relay-secret',
      {
        'x-capgo-queue-name': SNIPPET_EDGE_FILES_QUEUE,
        'x-capgo-queue-msg-id': 'm0',
        'x-capgo-queue-read-count': '1',
        'x-capgo-queue-max-reads': String(SNIPPET_EDGE_FILES_QUEUE_MAX_ATTEMPTS),
      },
      localCtx,
    )
    await Promise.all(pending.splice(0))
    expect(firstAttempt.status).toBe(500)
    expect(alertFetch).not.toHaveBeenCalled()

    const finalAttempt = await consume(
      { id: 'm0', body: notification('20261127/a.log') },
      env,
      'relay-secret',
      {
        'x-capgo-queue-name': SNIPPET_EDGE_FILES_QUEUE,
        'x-capgo-queue-msg-id': 'm0',
        'x-capgo-queue-read-count': String(SNIPPET_EDGE_FILES_QUEUE_MAX_ATTEMPTS),
        'x-capgo-queue-max-reads': String(SNIPPET_EDGE_FILES_QUEUE_MAX_ATTEMPTS),
      },
      localCtx,
    )
    await Promise.all(pending.splice(0))
    expect(finalAttempt.status).toBe(500)
    expect(alertFetch).toHaveBeenCalledOnce()
  })
})
